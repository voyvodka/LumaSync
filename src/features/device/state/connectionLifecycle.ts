import { DEVICE_OPERATION, DEVICE_STATUS, SERIAL_CONNECT_STATUS, SERIAL_OUTPUT_STATUS } from "@/shared/contracts/device";
import type { ConnectionEventBus } from "../connectionEvents";
import type { SerialConnectionStatus } from "../deviceConnectionApi";
import { applySuccessfulConnection } from "./connectionOutcomes";
import type { ConnectionStore } from "./connectionStore";
import { nextStatusForReadyState, toConnectionCard } from "./connectionStateHelpers";
import type { DeviceConnectionControllerDeps } from "./connectionTypes";
import { parseCommandError } from "@/shared/contracts/status";

export interface ConnectionLifecycle {
  selectPort(portName: string | null): void;
  /** Resolves `true` only when this call left the port connected. */
  connectSelectedPort(): Promise<boolean>;
}

export function createConnectionLifecycle(
  store: ConnectionStore,
  deps: DeviceConnectionControllerDeps,
  connectionEventsBus: ConnectionEventBus | null,
  sync: () => Promise<void>,
): ConnectionLifecycle {
  const selectPort = (portName: string | null) => {
    store.setState((prev) => ({
      ...prev,
      selectedPort: portName,
      status:
        prev.status === DEVICE_STATUS.CONNECTED && prev.connectedPort === portName
          ? DEVICE_STATUS.CONNECTED
          : nextStatusForReadyState(prev.ports),
    }));
  };

  const connectSelectedPort = async (): Promise<boolean> => {
    const state = store.getState();
    if (!state.selectedPort || state.isScanning || state.isConnecting || state.isHealthChecking) {
      return false;
    }

    const token = store.beginOperation(DEVICE_OPERATION.MANUAL_CONNECT);
    if (!token) {
      return false;
    }

    const targetPort = state.selectedPort;
    store.setState((prev) => ({ ...prev, statusCard: null }));

    // Opening the port asserts DTR, which resets an AVR bootloader for
    // ~BOOTLOADER_SETTLE_DELAY_MS (device_connection.rs). This await must
    // stay unbounded on the client side — Rust owns that settle window.
    let connection: SerialConnectionStatus;
    try {
      connection = await deps.connectSerialPort(targetPort);
    } catch (error) {
      if (!store.isCurrentToken(token)) {
        return false;
      }

      const parsed = parseCommandError(error);
      store.finishOperation(token);
      store.setState((prev) => ({
        ...prev,
        status: DEVICE_STATUS.ERROR,
        statusCard: {
          variant: "error",
          // A coded rejection keeps its code so the banner can name it in the
          // user's language; uncoded text is the catch-all's detail.
          code: parsed.code ?? SERIAL_CONNECT_STATUS.FAILED,
          message: "Could not connect to the selected port.",
          details: parsed.details ?? parsed.message,
        },
      }));
      return false;
    }

    if (!store.isCurrentToken(token)) {
      return false;
    }

    if (connection.connected && connection.portName) {
      const connectedPortName = connection.portName;
      store.finishOperation(token);
      const held = await applySuccessfulConnection(store, deps, connectionEventsBus, sync, {
        connectedPortName,
        firmware: connection.firmware,
        statusCard: toConnectionCard(connection),
      });
      if (held && deps.releaseOtherOutputs) {
        await deps.releaseOtherOutputs({ kind: "serial", portName: connectedPortName });
        // The strip let go of was the driven one until now; the registry names this one after it.
        await sync();
      }
      return held;
    }

    // A failed attempt leaves a strip that was lighting connected; the registry says whether one is.
    store.finishOperation(token);
    // Its strip was forgotten, or moved to another port, while this one opened: the user's own doing.
    const letGo = connection.status.code === SERIAL_OUTPUT_STATUS.DISCONNECTED;
    store.setState((prev) => ({
      ...prev,
      status: letGo ? nextStatusForReadyState(prev.ports) : DEVICE_STATUS.ERROR,
      statusCard: letGo ? null : toConnectionCard(connection),
    }));
    return false;
  };

  return { selectPort, connectSelectedPort };
}

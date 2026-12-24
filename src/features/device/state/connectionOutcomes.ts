import { DEVICE_STATUS, type SerialFirmwareInfo } from "@/shared/contracts/device";
import type { ConnectionEventBus } from "../connectionEvents";
import type { ConnectionStore } from "./connectionStore";
import { nextStatusForReadyState } from "./connectionStateHelpers";
import { serialEntry } from "../model/localOutputs";
import type { DeviceConnectionControllerDeps, DeviceStatusCard } from "./connectionTypes";

export async function persistSuccessfulPort(
  deps: DeviceConnectionControllerDeps,
  portName: string,
  firmware: SerialFirmwareInfo | undefined,
): Promise<void> {
  try {
    await deps.persistLastSuccessfulPort(portName, firmware);
  } catch (err) {
    // A failed save must not break a live connection; it is still logged
    // (docs/architecture/contracts-and-state.md, "Failures are never swallowed").
    console.error("[LumaSync] persistLastSuccessfulPort failed:", err);
  }
}

// The success arm of the user's connect. The connection itself is the registry's:
// `sync` reads it, and a port Rust does not hold connected by then (let go of
// meanwhile) is not a success. Another strip still connected beside it is: the
// user's switch lets that one go next.
// A disposed store does not stop it: the user can leave the page before the port answers, and only
// this saves the strip and its firmware. Nobody listens to the state it sets then.
export async function applySuccessfulConnection(
  store: ConnectionStore,
  deps: DeviceConnectionControllerDeps,
  connectionEventsBus: ConnectionEventBus | null,
  sync: () => Promise<void>,
  params: { connectedPortName: string; firmware: SerialFirmwareInfo | undefined; statusCard: DeviceStatusCard },
): Promise<boolean> {
  const { connectedPortName, firmware, statusCard } = params;

  await sync();
  if (!serialEntry(deps.localOutputs.store.get().snapshot, connectedPortName)?.connected) {
    // The operation's status would otherwise stay "connecting": the registry already set the rest.
    store.setState((prev) => ({
      ...prev,
      status: prev.connectedPort !== null ? DEVICE_STATUS.CONNECTED : nextStatusForReadyState(prev.ports),
    }));
    return false;
  }

  store.setState((prev) => ({
    ...prev,
    status: DEVICE_STATUS.CONNECTED,
    selectedPort: connectedPortName,
    lastSuccessfulPort: connectedPortName,
    statusCard,
  }));

  await persistSuccessfulPort(deps, connectedPortName, firmware);

  if (connectionEventsBus) {
    connectionEventsBus.emit({ portName: connectedPortName });
  }
  return true;
}

import { DEVICE_STATUS, SERIAL_PORT_LIST_STATUS } from "@/shared/contracts/device";
import { resolveInitialSelection } from "../portSelection";
import type { ConnectionStore } from "./connectionStore";
import { nextStatusForReadyState, toDevicePort } from "./connectionStateHelpers";
import type { DeviceConnectionControllerDeps } from "./connectionTypes";
import { parseCommandError } from "@/shared/contracts/status";

// The port list from `listSerialPorts()` is already VID/PID-allowlisted and
// macOS `cu.*`/`tty.*` deduplicated by Rust — never re-filter or branch on
// raw `vid`/`pid` here.

/** The controller's one listing; every later change arrives from the serial port watcher. */
export async function runInitialScan(store: ConnectionStore, deps: DeviceConnectionControllerDeps): Promise<void> {
  store.setState((prev) => ({
    ...prev,
    status: prev.isHealthChecking ? prev.status : DEVICE_STATUS.SCANNING,
    isScanning: true,
    statusCard: null,
  }));

  try {
    const response = await deps.listSerialPorts();
    const mappedPorts = response.ports.map(toDevicePort);

    store.setState((prev) => ({
      ...prev,
      status: nextStatusForReadyState(mappedPorts),
      ports: mappedPorts,
      selectedPort: resolveInitialSelection(mappedPorts, prev.lastSuccessfulPort),
      isScanning: false,
    }));
  } catch (error) {
    store.setState((prev) => ({
      ...prev,
      status: DEVICE_STATUS.ERROR,
      isScanning: false,
      statusCard: {
        variant: "error",
        code: SERIAL_PORT_LIST_STATUS.FAILED,
        message: "Could not scan serial ports.",
        details: parseCommandError(error).message,
      },
    }));
  }
}

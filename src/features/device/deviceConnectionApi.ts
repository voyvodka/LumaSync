import {
  DEVICE_COMMANDS,
  type HealthCheckResult,
  type SerialBaud,
  type SerialPortListResponse,
} from "@/shared/contracts/device";
import { invokeCommand } from "@/shared/ipcApi";

export type {
  HealthCheckResult,
  HealthStepResult,
  SerialCommandStatus,
  SerialPortDescriptor,
  SerialPortListResponse,
  UsbPortMetadata,
} from "@/shared/contracts/device";

/** Enumerate serial ports, filtering out the macOS `tty.*` siblings of each `cu.*` USB device. */
export async function listSerialPorts(): Promise<SerialPortListResponse> {
  return invokeCommand(DEVICE_COMMANDS.LIST_PORTS);
}

/**
 * Run the health check on the named port, at `baudRate` when one is given: it then listens for the
 * board at that speed instead of asking for a handshake. Never throws; check `steps`/`pass`.
 */
export async function runSerialHealthCheck(portName: string, baudRate?: SerialBaud): Promise<HealthCheckResult> {
  return invokeCommand(DEVICE_COMMANDS.RUN_HEALTH_CHECK, baudRate === undefined ? { portName } : { portName, baudRate });
}

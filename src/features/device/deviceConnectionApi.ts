import {
  DEVICE_COMMANDS,
  type HealthCheckResult,
  type LedChipType,
  type SerialBaud,
  type SerialConnectionStatus,
  type SerialDisconnectResult,
  type SerialPortListResponse,
} from "@/shared/contracts/device";
import { invokeCommand } from "@/shared/ipcApi";

export type {
  HealthCheckResult,
  HealthStepResult,
  SerialCommandStatus,
  SerialConnectionStatus,
  SerialPortDescriptor,
  SerialPortListResponse,
  UsbPortMetadata,
} from "@/shared/contracts/device";

/** Enumerate serial ports, filtering out the macOS `tty.*` siblings of each `cu.*` USB device. */
export async function listSerialPorts(): Promise<SerialPortListResponse> {
  return invokeCommand(DEVICE_COMMANDS.LIST_PORTS);
}

/** Open the named serial port and hand it to the active LED sink. Never throws; check `status.code`. */
export async function connectSerialPort(
  portName: string,
  chipType?: LedChipType,
): Promise<SerialConnectionStatus> {
  return invokeCommand(DEVICE_COMMANDS.CONNECT_PORT, {
    portName,
    chipType: chipType ?? null,
  });
}

/** Let go of a connected strip: a mode lighting it paints it black first. Never throws; check `status.code`. */
export async function disconnectSerialPort(portName: string): Promise<SerialDisconnectResult> {
  return invokeCommand(DEVICE_COMMANDS.DISCONNECT_SERIAL_PORT, { portName });
}

/**
 * Run the health check on the named port, at `baudRate` when one is given: it then listens for the
 * board at that speed instead of asking for a handshake. Never throws; check `steps`/`pass`.
 */
export async function runSerialHealthCheck(portName: string, baudRate?: SerialBaud): Promise<HealthCheckResult> {
  return invokeCommand(DEVICE_COMMANDS.RUN_HEALTH_CHECK, baudRate === undefined ? { portName } : { portName, baudRate });
}

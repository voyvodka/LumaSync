import type {
  DeviceOperation,
  DeviceStatus,
  DrivenOutputRef,
  HealthCheckView,
  SerialBaud,
  SerialFirmwareInfo,
  SerialPortsChangedEvent,
} from "@/shared/contracts/device";
import type {
  HealthCheckResult,
  SerialConnectionStatus,
  SerialPortListResponse,
} from "../deviceConnectionApi";
import type { ConnectionEventBus } from "../connectionEvents";
import type { FirmwareProfileEventBus } from "../firmwareProfileEvents";
import type { LocalOutputs } from "./localOutputsStore";
import type { DevicePort } from "../types";

export type Listener = (state: DeviceConnectionControllerState) => void;

export interface DeviceStatusCard {
  variant: "success" | "error" | "info";
  code: string;
  message: string;
  /** Backend text (an OS error, a port name): shown verbatim, never translated. */
  details?: string;
}

/** Kept here and not in the page, which is gone as soon as another device's opens. */
export interface PortHealthCheck extends HealthCheckView {
  /** `checkSetupOf` the strip as it was checked. */
  madeWith: string;
}

export interface DeviceConnectionControllerState {
  status: DeviceStatus;
  ports: DevicePort[];
  selectedPort: string | null;
  connectedPort: string | null;
  lastSuccessfulPort?: string;
  statusCard: DeviceStatusCard | null;
  isScanning: boolean;
  isConnecting: boolean;
  isHealthChecking: boolean;
  activeOperation: DeviceOperation;
  /** The port being checked, while one is. */
  healthCheckingPort: string | null;
  /** The last check of each port. */
  healthChecks: Readonly<Partial<Record<string, PortHealthCheck>>>;
}

export interface DeviceConnectionControllerDeps {
  listSerialPorts: () => Promise<SerialPortListResponse>;
  connectSerialPort: (portName: string) => Promise<SerialConnectionStatus>;
  /** Rust's local-output registry: the only source of what is connected. */
  localOutputs: LocalOutputs;
  /**
   * After the user's own connect: let go of every other local output, so one is used at a time
   * while Rust could drive several.
   */
  releaseOtherOutputs?: (kept: DrivenOutputRef) => Promise<void>;
  runSerialHealthCheck?: (portName: string, baudRate?: SerialBaud) => Promise<HealthCheckResult>;
  /** `firmware` is the controller's answer to the connect, `undefined` when it gave none. */
  persistLastSuccessfulPort: (portName: string, firmware: SerialFirmwareInfo | undefined) => Promise<void>;
  initialLastSuccessfulPort?: string;
  now?: () => number;
  /**
   * Tells the rest of the app that the user connected a strip (the LED Setup nudge, the `usb`
   * output). Siblings do not need it to stay in step: they follow the registry. Tests provide a
   * scoped bus to keep cross-test state clean.
   */
  connectionEvents?: ConnectionEventBus;
  /**
   * Broadcasts what a health check found the firmware to be, so the profile and chip-type pickers
   * can read it without mounting their own controller. A connect's answer is in the registry.
   */
  firmwareProfileEvents?: FirmwareProfileEventBus;
  /** The Rust serial port watcher's event; absent in tests that do not exercise it. */
  listenSerialPortsChanged?: (handler: (event: SerialPortsChangedEvent) => void) => Promise<() => void>;
}

export interface DeviceConnectionController {
  getState: () => DeviceConnectionControllerState;
  subscribe: (listener: Listener) => () => void;
  initialize: () => Promise<void>;
  selectPort: (portName: string | null) => void;
  /** `true` only when this call left the port connected. */
  connectSelectedPort: () => Promise<boolean>;
  /** At `baudRate` when one is given, else at the default speed. `madeWith` is kept with the result. */
  runHealthCheck: (madeWith: string, baudRate?: SerialBaud) => Promise<void>;
  /**
   * Stop following the registry and the port watcher. Called by the React hook cleanup so a
   * dismounted controller no longer applies what Rust announces. Tests may call it for tear-down.
   */
  dispose: () => void;
}

/**
 * Device connection contracts for frontend <-> backend command bridge.
 */

import type { CommandStatusOf } from "./status";

export const DEVICE_COMMANDS = {
  LIST_PORTS: "list_serial_ports",
  CONNECT_PORT: "connect_serial_port",
  RUN_HEALTH_CHECK: "run_serial_health_check",
  GET_RUNTIME_TELEMETRY: "get_runtime_telemetry",
  GET_RUNTIME_TELEMETRY_HISTORY: "get_runtime_telemetry_history",
  /**
   * Probe a single user-supplied IP's `/json/info` endpoint.
   * Manual-IP only; not a LAN scan. Returns `WledDeviceInfo[]` (0 or 1).
   */
  DISCOVER_WLED_DEVICES: "discover_wled_devices",
  /** Look for WLED devices over mDNS (about 2.5 s) and probe each `/json/info`. Only local-network
   * addresses are probed. Returns every device that answered as WLED. */
  BROWSE_WLED_DEVICES: "browse_wled_devices",
  /**
   * Promote a discovered WLED instance to the active sink.
   * Mirrors `connect_serial_port` semantics: idempotent, replaces the
   * current sink, no implicit stream start.
   */
  CONNECT_WLED_SINK: "connect_wled_sink",
  /** Probe `/json/info`, cross-check LED count + realtime port, send one test
   * frame, then re-read `info.live` to decide confirmed vs unconfirmed.
   * "Round trip" is historical — UDP has no ACK. See {@link WledTestResponse}. */
  TEST_WLED_BRIDGE: "test_wled_bridge",
  /** Stop sending to the device and unbind it, as `disconnect_serial_port` does with a strip. What is saved
   * stays; `forget_light` takes a strip out of the list. */
  DISCONNECT_WLED_DEVICE: "disconnect_wled_device",
  /** Every local output this session knows of: the serial ports with a status, the bound WLED
   * device, and which one the "usb" channel drives. Never rejects. The main window's store of it is
   * `features/device/state/localOutputsStore.ts`. */
  GET_LOCAL_OUTPUTS: "get_local_outputs",
  /** Let go of the connected strip: a running mode stops sending to it as after an unplug (session
   * only), then its writer closes the port. Granted to no window yet. */
  DISCONNECT_SERIAL_PORT: "disconnect_serial_port",
} as const;

export const DEVICE_STATUS = {
  IDLE: "idle",
  SCANNING: "scanning",
  READY: "ready",
  CONNECTING: "connecting",
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
  HEALTH_CHECKING: "health_checking",
  ERROR: "error",
} as const;

export type DeviceStatus = (typeof DEVICE_STATUS)[keyof typeof DEVICE_STATUS];

/** VID:PID pairs of the supported USB-serial controller chips (allowlist). */
export const SUPPORTED_CONTROLLER_IDS = [
  "1A86:7523", // CH340
  "0403:6001", // FTDI FT232
  "10C4:EA60", // CP2102 (Silicon Labs)
  "2341:0043", // Arduino Uno R3
  "2341:0001", // Arduino Uno (original USB ID)
  "067B:2303", // PL2303 (Prolific)
  "1A86:5523", // CH341 (WinChipHead)
  "10C4:EA70", // CP2105 (Silicon Labs)
  "0403:6014", // FT232H (FTDI Hi-Speed)
] as const;

export type SupportedControllerId = (typeof SUPPORTED_CONTROLLER_IDS)[number];

export const DEVICE_ERROR_CODES = {
  PORT_NOT_FOUND: "PORT_NOT_FOUND",
  /** Port is outside `SUPPORTED_USB_DEVICE_ALLOWLIST`. Was long declared here
   * transposed as `UNSUPPORTED_PORT`, a spelling no producer ever emitted. */
  PORT_UNSUPPORTED: "PORT_UNSUPPORTED",
  /** Frontend fallback minted by `mapModeApiError` — the one member with a TS producer. */
  UNKNOWN: "UNKNOWN",
} as const;

export type DeviceErrorCode = (typeof DEVICE_ERROR_CODES)[keyof typeof DEVICE_ERROR_CODES];

/** `list_serial_ports` outcome. Separate from {@link DEVICE_ERROR_CODES} because
 * the success arm is not an error and the pair must stay complete. */
export const SERIAL_PORT_LIST_STATUS = {
  OK: "LIST_PORTS_OK",
  FAILED: "LIST_PORTS_FAILED",
} as const;

export type SerialPortListStatusCode =
  (typeof SERIAL_PORT_LIST_STATUS)[keyof typeof SERIAL_PORT_LIST_STATUS];

/** Serial port open outcome, shared by `connect_serial_port` and the
 * `CONNECT_AND_VERIFY` health step. `FAILED` is the catch-all — Rust's
 * `connect_error_code` narrows to the others first, plus `PORT_NOT_FOUND`
 * from {@link DEVICE_ERROR_CODES}. All land on one `status.code`. */
export const SERIAL_CONNECT_STATUS = {
  OK: "CONNECT_OK",
  FAILED: "CONNECT_FAILED",
  INVALID_INPUT: "CONNECT_INVALID_INPUT",
  /** Typically a udev/dialout permission gap on Linux, not a user denial. */
  PERMISSION_DENIED: "CONNECT_PERMISSION_DENIED",
  TIMEOUT: "CONNECT_TIMEOUT",
  /** The port is listed and did not open, most often because another program holds it. */
  IO_ERROR: "CONNECT_IO_ERROR",
  /** The OS refuses the port's setup until the cable is re-plugged (macOS CH340 driver, after a
   * force-quit mid-stream or rapid open/close). Never retried: that re-triggers it. */
  REPLUG_REQUIRED: "CONNECT_REPLUG_REQUIRED",
} as const;

export type SerialConnectStatusCode =
  (typeof SERIAL_CONNECT_STATUS)[keyof typeof SERIAL_CONNECT_STATUS];

/** What a serial port's registry entry says once it stops being connected without failing: the
 * user let go of it (or connected another output, which lets it go), or the app is shutting down.
 * Not a connect outcome, so it is kept out of {@link SERIAL_CONNECT_STATUS}, which the health steps
 * share. */
export const SERIAL_OUTPUT_STATUS = {
  DISCONNECTED: "DISCONNECTED",
} as const;

/** `disconnect_serial_port`'s `status.code`. `FAILED`: the running mode would not let go, and
 * nothing was changed. */
export const SERIAL_DISCONNECT_STATUS = {
  OK: "SERIAL_DISCONNECT_OK",
  NOT_CONNECTED: "SERIAL_DISCONNECT_NOT_CONNECTED",
  FAILED: "SERIAL_DISCONNECT_FAILED",
} as const;

export type SerialDisconnectStatusCode =
  (typeof SERIAL_DISCONNECT_STATUS)[keyof typeof SERIAL_DISCONNECT_STATUS];

/** Exactly what `device_connection.rs` puts on `SerialPortListResponse.status`
 * and `SerialConnectionStatus.status`. `UNKNOWN` is out — it is minted by
 * `mapModeApiError` and never crosses this wire. */
export type SerialCommandStatusCode =
  | SerialPortListStatusCode
  | SerialConnectStatusCode
  | typeof SERIAL_OUTPUT_STATUS.DISCONNECTED
  | typeof DEVICE_ERROR_CODES.PORT_NOT_FOUND
  | typeof DEVICE_ERROR_CODES.PORT_UNSUPPORTED;

export type SerialCommandStatus = CommandStatusOf<SerialCommandStatusCode>;

/** In-flight device operation kind, used to gate concurrent UI actions. */
export const DEVICE_OPERATION = {
  IDLE: "idle",
  MANUAL_CONNECT: "manual_connect",
  HEALTH_CHECK: "health_check",
} as const;

export type DeviceOperation = (typeof DEVICE_OPERATION)[keyof typeof DEVICE_OPERATION];

/** Ordered stages of the serial health-check flow. `HANDSHAKE` has no
 * underscore, so the verifier's code harvest cannot see it — the pinned
 * `step:` harvest is the only thing keeping it declared. */
export const DEVICE_HEALTH_STEPS = {
  PORT_VISIBLE: "PORT_VISIBLE",
  PORT_SUPPORTED: "PORT_SUPPORTED",
  CONNECT_AND_VERIFY: "CONNECT_AND_VERIFY",
  HANDSHAKE: "HANDSHAKE",
  /** Listens for the board at a speed the user picked, in place of `HANDSHAKE`: an Adalight board
   * never answers a PING, so running both would always fail the check. Its code is one of
   * {@link SERIAL_SPEED_STATUS}, and both pass. */
  SPEED: "SPEED",
  /** Not a stage: the sole step reported when the blocking worker panics. */
  HEALTH_CHECK_WORKER: "HEALTH_CHECK_WORKER",
} as const;

export type DeviceHealthStep = (typeof DEVICE_HEALTH_STEPS)[keyof typeof DEVICE_HEALTH_STEPS];

// ---------------------------------------------------------------------------
// Firmware profile (Adalight encoder toggle)
// ---------------------------------------------------------------------------

/**
 * Firmware profile selector for the USB `LedSink`.
 *
 * - `adalight`: widely used "Ada" magic-byte stream, compatible with Prismatik,
 *   Hyperion, Boblight, and most DIY Arduino firmware sketches. This is the
 *   interoperability fallback for users who cannot flash our own firmware.
 * - `lumasync-v1`: LumaSync's native protocol (handshake + framed payload)
 *   that unlocks health-check round-trip metrics and per-frame telemetry.
 *
 * Stored as the strip's `hardware.firmwareProfile`. Absent ⇒ `LUMASYNC_V1`, in Rust and here. A new
 * strip whose controller does not answer the handshake is saved with `ADALIGHT`
 * (`outputChannelPersistence.ts`); a strip that is set up is never switched.
 */
export const FIRMWARE_PROFILE = {
  ADALIGHT: "adalight",
  LUMASYNC_V1: "lumasync-v1",
} as const;

export type FirmwareProfile = (typeof FIRMWARE_PROFILE)[keyof typeof FIRMWARE_PROFILE];

// ---------------------------------------------------------------------------
// LED chip type (SK6812 RGBW host-side encoder)
// ---------------------------------------------------------------------------

/**
 * LED chip type — controls the per-pixel byte layout in the encoded payload.
 *
 * This is an orthogonal axis to `FirmwareProfile`: the profile selects the
 * wire framing family (LumaSync v1 vs Adalight); the chip type selects the
 * per-pixel byte width within the payload.
 *
 * - `ws2812b-grb`: 3-byte RGB pixels (default). Backward-compatible with all
 *   v1.x firmware.
 * - `sk6812-rgbw`: 4-byte RGBW pixels. The host takes white out after all
 *   colour corrections: `W = min(R, G, B)`, or for a warm or a cool white LED
 *   (`LED_WHITE_TONE`) as much of its own colour as the light holds.
 *
 * APA102 is deferred to v2.0 (firmware companion repo decision pending).
 *
 * Stored under `ShellState.selectedChipType`. Absent ⇒ `WS2812B_GRB`.
 */
export const LED_CHIP_TYPE = {
  WS2812B_GRB: "ws2812b-grb",
  SK6812_RGBW: "sk6812-rgbw",
} as const;

export type LedChipType = (typeof LED_CHIP_TYPE)[keyof typeof LED_CHIP_TYPE];

/** The colour of an SK6812's white LED. Read only for a four-colour chip; absent ⇒ neutral. Mirrors
 * Rust `LedWhiteTone`. */
export const LED_WHITE_TONE = {
  NEUTRAL: "neutral",
  WARM: "warm",
  COOL: "cool",
} as const;

export type LedWhiteTone = (typeof LED_WHITE_TONE)[keyof typeof LED_WHITE_TONE];

// ---------------------------------------------------------------------------
// Serial speed
// ---------------------------------------------------------------------------

/** Speeds a serial strip can be sent at, with the Adalight profile alone: a LumaSync v1 firmware
 * listens at the first one. Mirrored by `SERIAL_BAUD_RATES` in Rust. */
export const SERIAL_BAUD_RATES = [115200, 230400, 460800, 500000, 921600, 1000000, 2000000] as const;

export type SerialBaud = (typeof SERIAL_BAUD_RATES)[number];

export const DEFAULT_SERIAL_BAUD: SerialBaud = 115200;

// ---------------------------------------------------------------------------
// Firmware advertisement — what a LumaSync firmware says about itself in PONG
// ---------------------------------------------------------------------------

/**
 * Pixel layout a LumaSync firmware expects, from the high nibble of PONG
 * byte 5 (`docs/architecture/serial-protocol.md` §1.5). Firmware that predates
 * the nibble sends `0`, which reads as `rgb`. Mirrors Rust `WirePixelLayout`.
 */
export const FIRMWARE_PIXEL_LAYOUT = {
  RGB: "rgb",
  RGBW: "rgbw",
} as const;

export type FirmwarePixelLayout = (typeof FIRMWARE_PIXEL_LAYOUT)[keyof typeof FIRMWARE_PIXEL_LAYOUT];

/** The layout a chip type puts in each pixel — what the firmware must expect. */
export function pixelLayoutForChipType(chipType: LedChipType): FirmwarePixelLayout {
  return chipType === LED_CHIP_TYPE.SK6812_RGBW ? FIRMWARE_PIXEL_LAYOUT.RGBW : FIRMWARE_PIXEL_LAYOUT.RGB;
}

/**
 * A PONG the host accepted. Carried by `SerialConnectionStatus.firmware` and
 * `HealthCheckResult.firmware`; absent there means the device did not answer
 * (Adalight or pre-handshake firmware) or answered garbage — unknown, never
 * "wrong". Advisory only: the host never switches profile or chip type from it.
 */
export interface SerialFirmwareInfo {
  /** `"major.minor"`, e.g. `"1.4"`. */
  version: string;
  /** Raw `(major << 8) | minor` from the PONG. */
  versionRaw: number;
  /** Framing the firmware expects (low nibble of PONG byte 5). */
  profile: FirmwareProfile;
  /** Pixel layout the firmware expects (high nibble of PONG byte 5). */
  pixelLayout: FirmwarePixelLayout;
}

// ---------------------------------------------------------------------------
// LED colour order — host-side correction for the serial sink
// ---------------------------------------------------------------------------

/**
 * Host-side colour-order correction for the USB serial sink.
 *
 * RELATIVE, not absolute: the value corrects whatever order the firmware
 * already reorders into, it does not name the strip's datasheet order. Wire
 * slot `i` carries logical channel `order[i]` after colour correction, so
 * `"grb"` sends G, R, B. `"rgb"` is the identity and is byte-identical to the
 * output before this setting existed. On `sk6812-rgbw` only R'G'B' are
 * permuted; W stays in the fourth slot. WLED ignores it — WLED sets its colour
 * order on the device.
 *
 * Mirrors Rust `LedColorOrder` (`led_output.rs`); `verify:shell-contracts`
 * checks the values. Stored under `ShellState.ledColorOrder`; absent ⇒ `"rgb"`.
 */
export const LED_COLOR_ORDER = {
  RGB: "rgb",
  RBG: "rbg",
  GRB: "grb",
  GBR: "gbr",
  BRG: "brg",
  BGR: "bgr",
} as const;

export type LedColorOrder = (typeof LED_COLOR_ORDER)[keyof typeof LED_COLOR_ORDER];

/** The identity order — what the output was before the setting existed. */
export const DEFAULT_LED_COLOR_ORDER: LedColorOrder = LED_COLOR_ORDER.RGB;

// ---------------------------------------------------------------------------
// Color correction (per-channel gamma, Kelvin, saturation)
// ---------------------------------------------------------------------------

/**
 * Per-channel color correction applied to the LED pixel buffer before
 * hand-off to a `LedSink`. Identical shape is used for both USB and Hue
 * surfaces so a single UI surface edits one persisted struct.
 *
 * Fields live under `ShellState.colorCorrection`. Absent ⇒
 * `DEFAULT_COLOR_CORRECTION` (identity-ish correction for a 6500K white
 * point and no saturation bump).
 */
export interface ColorCorrectionConfig {
  /** Gamma curve exponent for the red channel. */
  gammaR: number;
  /** Gamma curve exponent for the green channel. */
  gammaG: number;
  /** Gamma curve exponent for the blue channel. */
  gammaB: number;
  /**
   * White-point temperature in Kelvin. Lower = warmer, higher = cooler.
   * Applied as a per-channel multiplier on top of gamma.
   */
  kelvin: number;
  /**
   * Saturation multiplier. `1.0` leaves colors untouched, `0.0` produces
   * grayscale, `>1.0` boosts chroma up to the edge of what the light can show, at its hue and lightness.
   */
  saturation: number;
  /** White point across the Kelvin line: −1 green, 1 magenta. Absent: {@link DEFAULT_TINT}. */
  tint?: number;
  /** Light fades to off below this share of the signal, in percent. Absent: {@link DEFAULT_DARK_THRESHOLD},
   *  which may change, so read it through `resolveColorCorrection` and never save what that filled in. */
  darkThreshold?: number;
}

/** A correction with every field filled in. For drawing and comparing, never for saving. */
export type ResolvedColorCorrection = Required<ColorCorrectionConfig>;

/** Inclusive min/max for each gamma channel. Outside this range firmware clipping is unpredictable. */
export const GAMMA_RANGE = { min: 1.0, max: 3.0 } as const;

/**
 * Inclusive min/max for the Kelvin white-point slider. 2000K ≈ candlelight,
 * 8000K ≈ overcast daylight; the bridge + most panels behave well in this band.
 */
export const KELVIN_RANGE_K = { min: 2000, max: 8000 } as const;

/** Inclusive min/max for saturation. */
export const SATURATION_RANGE = { min: 0.0, max: 2.0 } as const;

/** Inclusive min/max for the tint. */
export const TINT_RANGE = { min: -1, max: 1 } as const;

/** Inclusive min/max for the dark threshold, in percent of the signal. */
export const DARK_THRESHOLD_RANGE = { min: 0, max: 20 } as const;

export const DEFAULT_TINT = 0;

/** What a correction that never chose one reads as; 0 turns nothing off. `DEFAULT_DARK_THRESHOLD` in
 *  `correction.rs`. */
export const DEFAULT_DARK_THRESHOLD = 4;

/** Identity-ish baseline used when the user has never opened the correction panel. */
export const DEFAULT_COLOR_CORRECTION: ColorCorrectionConfig = {
  gammaR: 2.2,
  gammaG: 2.2,
  gammaB: 2.2,
  kelvin: 6500,
  saturation: 1.0,
};

// ---------------------------------------------------------------------------
// Serial health check report (real handshake round-trip)
// ---------------------------------------------------------------------------

/**
 * Machine-readable status code returned by `run_serial_health_check`.
 *
 * These codes discriminate handshake outcomes so the UI can surface a
 * localized explanation + action hint without parsing a human string:
 *
 * - `SERIAL_HEALTH_OK` — handshake completed; `firmwareVersion` +
 *   `roundTripMs` are populated.
 * - `SERIAL_HEALTH_HANDSHAKE_TIMEOUT` — no reply within the handshake
 *   window; usually a wrong baud rate or a port that is not a LumaSync
 *   controller at all.
 * - `SERIAL_HEALTH_IO_ERROR` — the port failed during the handshake, as when the
 *   strip is pulled out; `details` carries the port's own error.
 * - `SERIAL_HEALTH_VERSION_MISMATCH` — a warning, not a failure: the
 *   HANDSHAKE step passes with this code when the PONG's version is outside
 *   the host's window (`MIN_FW_VERSION`..`MAX_FW_MAJOR`, `device_handshake.rs`).
 *   The host keeps streaming v1 frames.
 * - `SERIAL_HEALTH_FIRMWARE_MISMATCH` — handshake replied, but the
 *   firmware profile advertised by the device does not match the
 *   user-selected `FirmwareProfile` (distinct from `UNSUPPORTED_PORT`).
 *   No producer: Rust never sees the selected profile, so the pickers compare
 *   `SerialFirmwareInfo` against the setting themselves.
 * - `SERIAL_HEALTH_PROTOCOL_ERROR` — handshake parser failed mid-frame
 *   (checksum, malformed length, unexpected byte). Usually a cable or
 *   interference issue.
 */
export const SERIAL_HEALTH_CODES = {
  OK: "SERIAL_HEALTH_OK",
  HANDSHAKE_TIMEOUT: "SERIAL_HEALTH_HANDSHAKE_TIMEOUT",
  IO_ERROR: "SERIAL_HEALTH_IO_ERROR",
  VERSION_MISMATCH: "SERIAL_HEALTH_VERSION_MISMATCH",
  FIRMWARE_MISMATCH: "SERIAL_HEALTH_FIRMWARE_MISMATCH",
  PROTOCOL_ERROR: "SERIAL_HEALTH_PROTOCOL_ERROR",
  /** `spawn_blocking` join failure — reported on the `HEALTH_CHECK_WORKER`
   * step, which replaces the whole step list rather than joining it. */
  WORKER_PANIC: "SERIAL_HEALTH_WORKER_PANIC",
} as const;

export type SerialHealthCode = (typeof SERIAL_HEALTH_CODES)[keyof typeof SERIAL_HEALTH_CODES];

/** What the `SPEED` step heard. */
export const SERIAL_SPEED_STATUS = {
  /** The board said its name at this speed. */
  CONFIRMED: "SERIAL_SPEED_CONFIRMED",
  /** Nothing was heard. Not a fault, since many sketches stay silent, so the step passes — but the
   * strip may be dark at this speed, so nobody may read the check as "passed". */
  UNCONFIRMED: "SERIAL_SPEED_UNCONFIRMED",
} as const;

export type SerialSpeedStatusCode = (typeof SERIAL_SPEED_STATUS)[keyof typeof SERIAL_SPEED_STATUS];

/** Exactly what `run_serial_health_check` puts on `HealthStepResult.code`.
 * `DeviceHealthStep` is in it because a passing step reports its own name as
 * its code — `PORT_VISIBLE` passes with code `PORT_VISIBLE`. */
export type SerialHealthStepWireCode =
  | SerialHealthCode
  | SerialConnectStatusCode
  | SerialPortListStatusCode
  | SerialSpeedStatusCode
  | DeviceErrorCode
  | DeviceHealthStep;

/** Frontend-synthesised: the health-check bridge was never injected, so no
 * command ran. Out of the wire union for the {@link OVERLAY_NO_DISPLAY} reason. */
export const HEALTH_CHECK_NOT_AVAILABLE = "HEALTH_CHECK_NOT_AVAILABLE" as const;

export type SerialHealthStepCode =
  | SerialHealthStepWireCode
  | typeof HEALTH_CHECK_NOT_AVAILABLE;

// ---------------------------------------------------------------------------
// Serial command wire shapes — mirrors of `device_connection.rs`
// ---------------------------------------------------------------------------

/** USB identity of a serial port, when the OS reports one. */
export interface UsbPortMetadata {
  vid: number;
  pid: number;
  manufacturer: string | null;
  product: string | null;
  serialNumber: string | null;
}

/** One enumerated serial port, with the VID/PID allowlist verdict already applied. */
export interface SerialPortDescriptor {
  name: string;
  kind: string;
  isSupported: boolean;
  supportReason: string;
  usb: UsbPortMetadata | null;
}

/** `list_serial_ports`. */
export interface SerialPortListResponse {
  status: SerialCommandStatus;
  ports: SerialPortDescriptor[];
}

/**
 * `connect_serial_port`'s answer. `portName` is the port that was opened and
 * is `null` whenever `connected` is false; a refused or failed attempt's name
 * appears only in `status.details`, as `port="..."`. What stays connected is
 * the registry's to say ({@link LocalOutputsSnapshot}).
 */
export interface SerialConnectionStatus {
  portName: string | null;
  connected: boolean;
  status: SerialCommandStatus;
  updatedAtUnixMs: number;
  /** The PONG answered to the connect-time PING. Absent when the device did
   *  not answer or answered garbage — unknown firmware, and connect still
   *  succeeds. */
  firmware?: SerialFirmwareInfo;
}

/** A serial port's entry in the local-output registry (`local_outputs.rs`). */
export interface SerialOutputStatus {
  portName: string;
  connected: boolean;
  status: SerialCommandStatus;
  firmware: SerialFirmwareInfo | null;
  updatedAtUnixMs: number;
}

/** The bound WLED device's entry; present only while bound. */
export interface WledOutputStatus {
  ip: string;
  ledCount: number;
  connected: true;
  /** It answers its `/json/info` probe (every ~10 s; two misses in a row read as `false`). For
   *  showing only: the output it drives never changes on it. */
  reachable: boolean;
}

export type LocalOutputStatus =
  | ({ kind: "serial" } & SerialOutputStatus)
  | ({ kind: "wled" } & WledOutputStatus);

/** `get_local_outputs`, and the payload of {@link DEVICE_EVENTS}`.LOCAL_OUTPUTS_CHANGED`. Serial
 * entries by port name, then WLED. `revision` grows with every change; events are sent outside the
 * registry's lock and can arrive out of order, so a reader drops one that is not newer than what it
 * has. */
export interface LocalOutputsSnapshot {
  revision: number;
  outputs: LocalOutputStatus[];
  /** The output the "usb" channel drives, `null` when none. Rust's rule, named here so no reader
   * repeats it. */
  driven: DrivenOutputRef | null;
  /** The saved WLED device the launch is binding, or could not. `null` once a device is bound, and
   *  with none saved. */
  wledRestore: WledRestoreStatus | null;
}

/** Rust binds the saved WLED device at launch (`local_reconnect.rs`), and keeps asking a silent one
 * for half a minute. */
export interface WledRestoreStatus {
  ip: string;
  /** `null` while it is still trying; then what the last try was refused with. */
  status: WledCommandStatus | null;
}

/** Which output {@link LocalOutputsSnapshot.driven} names. */
export type DrivenOutputRef = { kind: "serial"; portName: string } | { kind: "wled"; ip: string };

/** `disconnect_serial_port`. */
export interface SerialDisconnectResult {
  portName: string;
  status: CommandStatusOf<SerialDisconnectStatusCode>;
}

export const DEVICE_EVENTS = {
  /** The serial port watcher (`device_connection.rs`, `spawn_serial_watch`). */
  SERIAL_PORTS_CHANGED: "device://serial-ports-changed",
  /** The local-output registry changed; the payload is its {@link LocalOutputsSnapshot}. */
  LOCAL_OUTPUTS_CHANGED: "device://local-outputs-changed",
} as const;

/** A supported port appeared or went (gone for two polls in a row). */
export interface SerialPortsChangedEvent {
  ports: SerialPortDescriptor[];
  appeared: string[];
  lost: string[];
}

/** One step of `run_serial_health_check`. */
export interface HealthStepResult {
  step: DeviceHealthStep;
  pass: boolean;
  code: SerialHealthStepWireCode;
  message: string;
  details: string | null;
}

/**
 * `run_serial_health_check`. `pass` says no step failed; a check that listened at a speed can pass with
 * `SERIAL_SPEED_UNCONFIRMED`, which is not a strip that works. The three handshake fields are `null` unless the
 * HANDSHAKE step completed with `SERIAL_HEALTH_OK` — not run yet,
 * `SERIAL_HEALTH_HANDSHAKE_TIMEOUT`, `SERIAL_HEALTH_IO_ERROR`,
 * `SERIAL_HEALTH_PROTOCOL_ERROR`, or legacy
 * firmware with no profile byte all leave them `null`.
 */
export interface HealthCheckResult {
  pass: boolean;
  steps: HealthStepResult[];
  checkedAtUnixMs: number;
  /** Wall-clock latency of the handshake round trip in milliseconds. */
  roundTripMs: number | null;
  /** Firmware self-reported version, e.g. `"1.4"`. */
  firmwareVersion: string | null;
  /**
   * Firmware profile **advertised by the device** in the PONG profile byte.
   * Distinct from `ShellState.firmwareProfile`, the user-selected encoder: the
   * Settings UI compares the two so the dropdown can disable the incompatible
   * option (Bug H4 — Adalight silently no-ops on USB while Hue keeps
   * streaming). `null` means "unknown — do not gate the profile dropdown";
   * only a concrete value carries authority for disabling the mismatched one.
   */
  advertisedFirmwareProfile: FirmwareProfile | null;
  /** The whole accepted PONG, pixel layout included. Absent on the same terms. */
  firmware?: SerialFirmwareInfo;
}

/** A health step as the UI holds it: a wire step, or the one the frontend mints
 * when no health-check bridge was injected ({@link HEALTH_CHECK_NOT_AVAILABLE}). */
export type HealthStepView = Omit<HealthStepResult, "code"> & { code: SerialHealthStepCode };

/** A health check as the UI holds it — see {@link HealthStepView}. */
export type HealthCheckView = Omit<HealthCheckResult, "steps"> & { steps: HealthStepView[] };

// ---------------------------------------------------------------------------
// Sink reference (TS mirror of the Rust `LedSink` trait)
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// WLED UDP sink
// ---------------------------------------------------------------------------

/** `ddp` (default) or realtime UDP with byte 0 = 2. Past DRGB's 490-LED
 * ceiling the encoder switches byte 0 to 4 (DNRGB) and chunks — transport
 * detail, deliberately not a third enum member. */
export const WLED_PROTOCOL = {
  DDP: "ddp",
  DRGB: "drgb",
} as const;

export type WledProtocol = (typeof WLED_PROTOCOL)[keyof typeof WLED_PROTOCOL];

/**
 * Persisted configuration for a WLED UDP sink.
 *
 * `ledCount` mirrors the bridge-reported value at connect time and is checked
 * at every reconnect — a mismatch surfaces `WLED_LED_COUNT_MISMATCH` so the
 * user can re-trim their virtual strip before frames go out.
 */
export interface WledUdpSinkConfig {
  /** WLED instance IPv4 address. */
  ip: string;
  /** UDP port. Default {@link WLED_DEFAULT_DDP_PORT} for `ddp`,
   * {@link WLED_DEFAULT_REALTIME_PORT} for `drgb`. */
  port: number;
  /** Number of LEDs reported by the WLED instance. */
  ledCount: number;
  protocol: WledProtocol;
}

/** Default UDP port for the DDP wire protocol used by WLED. */
export const WLED_DEFAULT_DDP_PORT = 4048 as const;

/** Default UDP port for WLED's realtime UDP family (`drgb` and its DNRGB
 * promotion). Shared with the notifier, and user-remappable on the device —
 * `/json/info.udpport` is the authority, not this default. */
export const WLED_DEFAULT_REALTIME_PORT = 21324 as const;

/**
 * Snapshot of a WLED instance returned by `discover_wled_devices`.
 *
 * Mirrors the shape of the bridge's `/json/info` HTTP endpoint so the
 * frontend can render a meaningful card in the device picker without a
 * second round-trip. `mac` / `name` / `version` are best-effort — older
 * WLED builds may omit them.
 */
export interface WledDeviceInfo {
  ip: string;
  mac?: string | null;
  ledCount: number;
  name?: string | null;
  version?: string | null;
}

/** Response from `test_wled_bridge`. The numeric fields carry what the status
 * code alone cannot, so the UI never parses `status.details`. */
export interface WledTestResponse {
  status: WledCommandStatus;
  /** Host-side duration of the `send_to` call. Not a round trip: UDP has no
   * ACK, and this excludes network flight and WLED's own processing. */
  sendLatencyMs?: number | null;
  /** LED count the user configured. Populated on `WLED_LED_COUNT_MISMATCH`. */
  requestedLedCount?: number | null;
  /** `/json/info.leds.count`. Populated on `WLED_LED_COUNT_MISMATCH` so the UI
   * can offer a one-click "trust the bridge" resync. */
  deviceLedCount?: number | null;
  /** `/json/info.udpport`. Populated on `WLED_REALTIME_PORT_MISMATCH`. */
  deviceRealtimePort?: number | null;
}

/** Non-fatal notice from a mode apply: the stream started, but the frame
 * length does not match the sink, so part of the strip will not track. Rides
 * the result instead of replacing its success code — half a strip beats none. */
export interface WledLiveFrameAdvisory {
  code: typeof WLED_STATUS.LIVE_LED_COUNT_MISMATCH;
  message: string;
  /** LEDs per frame, derived from `ledCalibration.totalLeds` (1 when absent). */
  frameLedCount: number;
  /** `WledUdpSinkConfig.ledCount` held by the active sink registry. */
  sinkLedCount: number;
}

/**
 * Status codes returned by the WLED command surface. Same coded-status
 * pattern as the rest of the device contract: never throw, always a
 * `status.code` discriminator.
 */
export const WLED_STATUS = {
  /** `discover_wled_devices` succeeded; payload contains the one probed `WledDeviceInfo`. */
  DISCOVERY_OK: "WLED_DISCOVERY_OK",
  /** The probed IP did not respond to `/json/info` within the 2s HTTP timeout. */
  DISCOVERY_TIMEOUT: "WLED_DISCOVERY_TIMEOUT",
  /** `connect_wled_sink` / `test_wled_bridge` could not reach the configured IP. */
  BRIDGE_UNREACHABLE: "WLED_BRIDGE_UNREACHABLE",
  /**
   * The address answered `/json/info`, but not as WLED: a non-2xx status, a
   * redirect (never followed), a body that is not WLED JSON or is oversized,
   * or no `leds.count`. There is no protocol to switch to — the fix is the IP.
   */
  PROTOCOL_MISMATCH: "WLED_PROTOCOL_MISMATCH",
  /**
   * The bridge advertised a `ledCount` different from the persisted
   * `WledUdpSinkConfig.ledCount`. Surfaces both numbers so the UI can
   * offer a one-click "trust the bridge" re-sync.
   */
  LED_COUNT_MISMATCH: "WLED_LED_COUNT_MISMATCH",
  /**
   * The supplied IP address failed SSRF hardening (PR #31, since widened).
   * Triggered for non-parseable strings AND for parseable-but-rejected
   * ranges: loopback (127.x), unspecified (0.0.0.0), multicast (224.x/4),
   * broadcast (255.255.255.255). Distinct from `BRIDGE_UNREACHABLE` which
   * means the address parsed fine but no WLED device responded.
   */
  INVALID_IP: "WLED_INVALID_IP",
  /**
   * `connect_wled_sink` received a `led_count` of 0, which is not a
   * valid strip configuration. The user must enter a positive LED count
   * before connecting.
   */
  INVALID_LED_COUNT: "WLED_INVALID_LED_COUNT",
  /** `connect_wled_sink` promoted the instance to the active sink. */
  CONNECT_OK: "WLED_CONNECT_OK",
  /** Frame sent and `/json/info.live` read back `true`. The only test outcome
   * that claims delivery. */
  TEST_LIVE_CONFIRMED: "WLED_TEST_LIVE_CONFIRMED",
  /** Reachable over HTTP, count matched, frame written to the socket — but the
   * `live` read-back did not confirm. Does NOT claim the LEDs changed. */
  TEST_SENT_UNCONFIRMED: "WLED_TEST_SENT_UNCONFIRMED",
  /** Configured port is not the device's `/json/info.udpport` (or not 4048 for
   * `ddp`). Fails closed — the frame would go where nothing listens. */
  REALTIME_PORT_MISMATCH: "WLED_REALTIME_PORT_MISMATCH",
  /** Live counterpart of {@link WLED_STATUS.LED_COUNT_MISMATCH}, which refuses
   * at connect. Off-wire for commands — see {@link WledLiveFrameAdvisory}. */
  LIVE_LED_COUNT_MISMATCH: "WLED_LIVE_LED_COUNT_MISMATCH",
  /** The test packet could not be written to the socket. */
  TEST_SEND_FAILED: "WLED_TEST_SEND_FAILED",
  /** Connection refused / network-level error probing the configured IP. */
  DISCOVERY_UNREACHABLE: "WLED_DISCOVERY_UNREACHABLE",
  /** The HTTP client could not be constructed — a local fault, not a bridge one. */
  CLIENT_BUILD_FAILED: "WLED_CLIENT_BUILD_FAILED",
  /** A send was attempted before `connect_wled_sink` established the sink. */
  SINK_NOT_STARTED: "WLED_SINK_NOT_STARTED",
  /** The `spawn_blocking` worker behind the probe died. A local fault: the
   * device was never reached, so it says nothing about the bridge. */
  DISCOVERY_WORKER_FAILED: "WLED_DISCOVERY_WORKER_FAILED",
  /** Same, for the test worker. */
  TEST_WORKER_FAILED: "WLED_TEST_WORKER_FAILED",
  /** Same, for `connect_wled_sink`'s worker: no sink was registered. */
  CONNECT_WORKER_FAILED: "WLED_CONNECT_WORKER_FAILED",
  /** `browse_wled_devices` ran; `devices` holds what answered, and may be empty. */
  BROWSE_OK: "WLED_BROWSE_OK",
  /** No mDNS on this machine: devices are added by address. */
  BROWSE_UNSUPPORTED: "WLED_BROWSE_UNSUPPORTED",
  /** The mDNS browse could not start. */
  BROWSE_FAILED: "WLED_BROWSE_FAILED",
  /** Same as the other worker codes, for the browse. */
  BROWSE_WORKER_FAILED: "WLED_BROWSE_WORKER_FAILED",
  /** `disconnect_wled_device`: not driven and not bound any more. Its strip stays saved. */
  DISCONNECT_OK: "WLED_DISCONNECT_OK",
  /** The lighting could not let go of the device. It is still bound. */
  DISCONNECT_FAILED: "WLED_DISCONNECT_FAILED",
} as const;

export type WledStatusCode = (typeof WLED_STATUS)[keyof typeof WLED_STATUS];

/** Exactly what `wled_discovery.rs` puts on a WLED command `status`.
 * `SINK_NOT_STARTED` is an `Err(String)` prefix from `wled_sink.rs` and
 * `LIVE_LED_COUNT_MISMATCH` rides the mode-apply result, so neither can ever
 * reach a `switch (status.code)` here. */
export type WledWireStatusCode = Exclude<
  WledStatusCode,
  typeof WLED_STATUS.SINK_NOT_STARTED | typeof WLED_STATUS.LIVE_LED_COUNT_MISMATCH
>;

export type WledCommandStatus = CommandStatusOf<WledWireStatusCode>;

/** `discover_wled_devices` (the one device at the address) and `browse_wled_devices` (every one found). */
export interface WledDiscoveryResponse {
  status: WledCommandStatus;
  devices: WledDeviceInfo[];
}

/** `connect_wled_sink`. */
export interface WledConnectResponse {
  status: WledCommandStatus;
}

/** `disconnect_wled_device`. */
export interface WledDisconnectResponse {
  status: WledCommandStatus;
}

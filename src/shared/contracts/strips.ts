// A strip: one run of LEDs behind one local controller, with the hardware, layout and tuning that
// belong to it. Stored as `ShellState.ledStrips` from schema 8. Rust handoff:
// `src-tauri/src/models/led_strips.rs`, which reads the same shape by the same rules.

import type { LedCalibrationConfig } from "./calibration";
import type {
  ColorCorrectionConfig,
  FirmwareProfile,
  LedChipType,
  LedColorOrder,
  LedWhiteTone,
  SerialBaud,
  UsbBoard,
  WledUdpSinkConfig,
} from "./device";

/** Opaque and stable. A first strip borrows the id of the room-map placement on its port, but the
 *  borrowed id is a name, not a link: a connect can move the strip to another port while the
 *  placement stays on its own. Which placement draws which strip is matched by port. */
export type StripId = string;

/** The id a strip gets when no room-map placement names one. */
export const FIRST_STRIP_ID: StripId = "strip-1";

export type StripTransport =
  /** `allowedBoard`: a board nobody knows, which the user said is this strip's. Rust writes it, with the
   *  socket it is in where the system says, and it goes with the transport: a strip that is forgotten or given another
   *  device takes the yes back. */
  | { kind: "serial"; portName: string; allowedBoard?: UsbBoard & { location?: string | null } }
  | { kind: "wled"; sink: WledUdpSinkConfig };

/** What the controller needs to be told. WLED keeps its chip and colour order on the device. */
export interface StripHardware {
  firmwareProfile?: FirmwareProfile;
  chipType?: LedChipType;
  colorOrder?: LedColorOrder;
  /** Absent: `DEFAULT_SERIAL_BAUD`. Kept whatever the profile is and used with Adalight alone:
   *  read it through `serialBaudOf`, never as it stands. */
  serialBaud?: SerialBaud;
  /** Absent: neutral. */
  whiteTone?: LedWhiteTone;
}

/**
 * What the strip itself is, beside how its LEDs are laid out: `layout` says which of them get light, this
 * says how many there are. What is left over goes dark. Every field is a whole number; one out of its range
 * is ignored alone and stays in the file.
 */
export interface StripTape {
  /** On the whole strip, lit or not. 1 to 4096. Fewer than the layout uses counts for nothing. */
  leds?: number;
  /** 1 to 300. */
  ledsPerMeter?: number;
  /** What the layout leaves over goes round the screen again, just inside the first time. Absent: it stays dark. */
  laps?: 2;
  /** The whole strip lies to and fro across the back of the screen instead, in so many rows, all of it lit; `laps`
   *  then says nothing. The layout is kept for its first LED and way, and for a build that does not know this. 2 to 40. */
  rows?: number;
}

export interface LedStrip {
  id: StripId;
  /** The user's name for it. Absent until renamed: the UI names a strip after its device, so the
   *  name follows a controller swap until the user chooses one. Never blank when present. */
  name?: string;
  enabled: boolean;
  /** `null`: a layout with no controller bound yet. */
  transport: StripTransport | null;
  hardware: StripHardware;
  layout?: LedCalibrationConfig;
  /** Absent: the strip is as long as its layout, or as its WLED device says. */
  tape?: StripTape;
  /** Not read yet: the top-level `colorCorrection` still drives the strip and Hue alike. */
  colorCorrection?: ColorCorrectionConfig;
}

/**
 * The keys one local output was stored in up to schema 7. Frozen in schema 8 — still on disk so a
 * v7 build boots, never written — and read only to derive strips from a file that has no
 * `ledStrips` yet. Only `features/strips/model/legacyStrips.ts` and `persistence/migrations.ts`
 * may import this; `verify:shell-contracts` checks it.
 */
export interface LegacyV7StripKeys {
  /** The port a launch reconnects. */
  lastSuccessfulPort?: string;
  /** The WLED device a launch binds again; the app never wrote it beside a port. */
  lastWledSink?: WledUdpSinkConfig;
  ledCalibration?: LedCalibrationConfig;
  firmwareProfile?: FirmwareProfile;
  selectedChipType?: LedChipType;
  ledColorOrder?: LedColorOrder;
}

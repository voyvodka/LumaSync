/**
 * LED tests: Rust makes procedural frames and pushes them through the ambilight worker, for LED Setup and Devices.
 *
 * Rust handoff: `src-tauri/src/commands/lighting_mode/led_test_pattern.rs`.
 */

import type { LedCalibrationConfig } from "./calibration";
import type { HueRuntimeTarget } from "./hue";
import type { LightId } from "./lights";
import type { CommandStatusOf } from "./status";
import type { StripTape } from "./strips";

export const LED_TEST_COMMANDS = {
  /** Start a synthetic test pattern; frames flow through the ambilight worker. */
  START: "start_led_test_pattern",
  /** Stop the active synthetic test pattern and return the worker to idle/live. */
  STOP: "stop_led_test_pattern",
} as const;

/**
 * Discriminated union of test patterns (discriminator `kind`).
 *
 * - `solid` carries an explicit RGB triple (0..255 per channel).
 * - `channelProbe` paints the whole strip pure red / green / blue for wire
 *   slot 0 / 1 / 2, under the identity colour order whatever the saved
 *   `ledColorOrder` is, so the user can report which colour each slot shows.
 *   Chip type, firmware profile and colour correction still apply. A slot
 *   above 2 is refused with `LED_TEST_PATTERN_INVALID_PARAMS`.
 * - `stretch` is the LEDs `from` to before `to` on the wire in white and no other: Rust has it lit while a strip is
 *   set up on the screen.
 * - `guide` is LED Setup's: LED #1 green, each edge's end LEDs blue, the two
 *   beside the stand gap red, and a white light running in strip order.
 */
export type LedTestPattern =
  | { kind: "solid"; r: number; g: number; b: number }
  | { kind: "channelProbe"; slot: 0 | 1 | 2 }
  | { kind: "stretch"; from: number; to: number }
  | { kind: "guide" };

/** How fast the guide's light runs. */
export type TestPatternSpeed = "slow" | "med" | "fast";

/** Payload for `start_led_test_pattern`. */
export interface StartLedTestPatternPayload {
  /** The pattern to inject (carries its own per-kind payload). */
  pattern: LedTestPattern;
  /** Master brightness scalar applied to the synthetic frame. Range 0..1. */
  brightness: number;
  /** Cadence for animated patterns. Ignored by static patterns (solid/gamut). */
  speed?: TestPatternSpeed;
  /**
   * Output targets the synthetic frame is streamed to. Absent ⇒ backend
   * default (USB-first).
   */
  targets?: HueRuntimeTarget[];
  /**
   * The lights it borrows, by id, in place of `targets`. These are lit, switched on or not, and the
   * other strips are held dark. One that is not connected is left out; with none left the pattern lights
   * nothing. An id no light has is `LED_TEST_PATTERN_INVALID_PARAMS`.
   */
  lights?: LightId[];
  /** Strip layout to size the pattern with, the first strip's when `lights` names any; absent ⇒ backend hydrates the
   * persisted one. LED Setup passes its *unsaved* editor layout so a test
   * verifies the counts being edited. */
  ledCalibration?: LedCalibrationConfig;
  /** The tape of that same strip as the draft has it: the frames go to its end. Absent ⇒ the saved one;
   * `{}` for a draft that says nothing of it. */
  tape?: StripTape;
}

/**
 * Result of `start_led_test_pattern` / `stop_led_test_pattern`.
 *
 * `previewOnly` is `true` when no physical sink took the frames (no connected
 * device), so nothing shows them — surfaced together with
 * `LED_TEST_PATTERN_PREVIEW_ONLY`.
 */
export interface LedTestPatternResult {
  active: boolean;
  previewOnly: boolean;
  /** The run this start belongs to. A start over a running test keeps that test's run, so another
   * one here means the test had ended. `null` when nothing started, and on every stop. The run is
   * over once `LightingRuntimeSnapshot.endedTestRun` reaches it. */
  runId: number | null;
  status: CommandStatusOf<LedTestStatusCode>;
}

export const LED_TEST_STATUS = {
  /** Pattern accepted and now streaming to the configured sink(s). */
  PATTERN_STARTED: "LED_TEST_PATTERN_STARTED",
  /**
   * Pattern accepted but no physical sink received frames (e.g. no device
   * connected).
   * Pair with `LedTestPatternResult.previewOnly === true`.
   */
  PATTERN_PREVIEW_ONLY: "LED_TEST_PATTERN_PREVIEW_ONLY",
  /** Active pattern stopped; the worker returned to idle/live. */
  PATTERN_STOPPED: "LED_TEST_PATTERN_STOPPED",
  /** Payload failed validation (bad RGB range, brightness out of 0..1, unknown kind). */
  PATTERN_INVALID_PARAMS: "LED_TEST_PATTERN_INVALID_PARAMS",
  /**
   * No LED calibration exists, so the generator cannot size a frame for the
   * strip. The UI should route the user to the calibration flow.
   */
  PATTERN_NO_CALIBRATION: "LED_TEST_PATTERN_NO_CALIBRATION",
  /** The synthetic generator / worker hand-off failed at runtime. */
  PATTERN_RUNTIME_ERROR: "LED_TEST_PATTERN_RUNTIME_ERROR",
} as const;

export type LedTestStatusCode = (typeof LED_TEST_STATUS)[keyof typeof LED_TEST_STATUS];

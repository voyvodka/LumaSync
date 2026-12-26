/**
 * LED preview contracts.
 *
 * - **Preview session** — the switch "Show on screen": one Rust-owned session
 *   opens the bar and the click-through twin over the captured display and
 *   takes them away on any way out (the switch, the bar's ×, the tray). Opening
 *   it changes no light and leaves the main window as it is.
 * - **Synthetic-injection test patterns** — Rust generates procedural frames
 *   and pushes them through the ambilight worker. LED Setup and Devices use
 *   them; the preview does not.
 * - **Twin feed** — the twin subscribes with a `Channel` and receives raw
 *   frames (`TWIN_FRAME`), each cut for one `TwinLayout` revision; the layout
 *   follows on `preview://twin-layout` when the running mode's changes.
 * - **Scenes** — the "pictures" of the bar: a full-screen window under the twin
 *   and the bar plays a test scene that Ambilight captures. The scene owns the lights while it
 *   plays; stopping it brings back the mode it interrupted, and a mode change
 *   from anywhere ends it.
 */

import type { LedCalibrationConfig } from "./calibration";
import type { DisplayId } from "./display";
import type { HueRuntimeTarget } from "./hue";
import type { LightId } from "./lights";
import type { CommandStatusOf } from "./status";
import type { StripTape } from "./strips";

// ---------------------------------------------------------------------------
// Commands (Tauri invoke targets) — Rust #[tauri::command] names must match
// each value EXACTLY (snake_case).
// ---------------------------------------------------------------------------

export const PREVIEW_COMMANDS = {
  /** Start a synthetic test pattern; frames flow through the ambilight worker. */
  START_TEST_PATTERN: "start_led_test_pattern",
  /** Stop the active synthetic test pattern and return the worker to idle/live. */
  STOP_TEST_PATTERN: "stop_led_test_pattern",
  /** Open the preview session: bar + twin. Changes no light, and takes no focus unless asked. */
  OPEN_PREVIEW: "open_preview",
  /** End the session from any state; every window it opened goes. */
  CLOSE_PREVIEW: "close_preview",
  /** The session as it is; a window reads it on mount, then follows `preview://session`. */
  GET_SESSION: "get_preview_session",
  /** LED Setup is open and draws LEDs of its own: the session's windows are off the screen
   * meanwhile, and a playing scene ends. Holds a session that opens later too. */
  HOLD_PREVIEW: "hold_preview",
  /** The bar's page says how large it drew the bar; Rust sizes and places the window. */
  FIT_BAR: "fit_preview_bar",
  /** The small bar was pressed. */
  EXPAND_BAR: "expand_preview_bar",
  /** The session's twin takes its frames on a channel; answers the current layout. */
  SUBSCRIBE_TWIN_FRAMES: "subscribe_twin_frames",
  /** Play a scene, Ambilight on the user's settings for it; switches a playing one in place. */
  START_SCENE: "start_preview_scene",
  /** Stop the scene: its window goes at once, and the mode it interrupted comes back. */
  STOP_SCENE: "stop_preview_scene",
  /** The playing scene's brightness, live and never saved. */
  SET_SCENE_BRIGHTNESS: "set_preview_scene_brightness",
  /** The playing scene's black-bar crop, live and never saved; the latency scene keeps it off. */
  SET_SCENE_BLACK_BORDERS: "set_preview_scene_black_borders",
} as const;

export type PreviewCommandId = (typeof PREVIEW_COMMANDS)[keyof typeof PREVIEW_COMMANDS];

// ---------------------------------------------------------------------------
// Test pattern kinds
// ---------------------------------------------------------------------------

/**
 * Ordered list of synthetic test pattern kinds. `LedTestPattern` carries the
 * per-kind payload; this list + `LedTestPatternKind` are its discriminator.
 */
export const LED_TEST_PATTERN_KIND = ["solid", "channelProbe", "guide"] as const;

export type LedTestPatternKind = (typeof LED_TEST_PATTERN_KIND)[number];

/**
 * Discriminated union of test patterns (discriminator `kind`).
 *
 * - `solid` carries an explicit RGB triple (0..255 per channel).
 * - `channelProbe` paints the whole strip pure red / green / blue for wire
 *   slot 0 / 1 / 2, under the identity colour order whatever the saved
 *   `ledColorOrder` is, so the user can report which colour each slot shows.
 *   Chip type, firmware profile and colour correction still apply. A slot
 *   above 2 is refused with `LED_TEST_PATTERN_INVALID_PARAMS`.
 * - `guide` is LED Setup's: LED #1 green, each edge's end LEDs blue, the two
 *   beside the stand gap red, and a white light running in strip order.
 */
export type LedTestPattern =
  | { kind: "solid"; r: number; g: number; b: number }
  | { kind: "channelProbe"; slot: 0 | 1 | 2 }
  | { kind: "guide" };

/** How fast the guide's light runs. */
export type TestPatternSpeed = "slow" | "med" | "fast";

// ---------------------------------------------------------------------------
// Command payloads + results
// ---------------------------------------------------------------------------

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
   * other strips are held dark. One that is not connected is left out; with none left the pattern runs
   * on the preview only. An id no light has is `LED_TEST_PATTERN_INVALID_PARAMS`.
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
 * device) — only an open preview twin shows them — surfaced together with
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

// ---------------------------------------------------------------------------
// Scenes
// ---------------------------------------------------------------------------

/** The test scenes, in the order the bar offers them. */
export const SCENE_KINDS = ["edgeTour", "spiral", "sunset", "colorFields", "letterbox", "latency"] as const;

export type SceneKind = (typeof SCENE_KINDS)[number];

// ---------------------------------------------------------------------------
// Preview session
// ---------------------------------------------------------------------------

/** How the bar stands on the lit screen; Rust places it. */
export interface PreviewBar {
  /** Open while the main window is in front or a scene plays, and from a press on the small one;
   * small once another program is in front. */
  open: boolean;
  /** It stands in the lower half of the screen: its rows open upwards, and the tiles stay put. */
  opensUp: boolean;
  /** Where its small form sits in the open one's place. */
  side: "left" | "center" | "right";
  /** The screen has no room for the seven tiles in one row. */
  narrow: boolean;
}

/** One of the user's lights, and why it gets nothing. */
export type PreviewLight =
  | "notSetUp"
  | "lit"
  /** Among the outputs, with nothing running. */
  | "ready"
  /** The user does not light it. */
  | "off"
  | "notConnected"
  /** The strip has no layout, whether or not it is lit in one colour. */
  | "noLeds"
  /** A mode or a picture runs, and not on it. */
  | "leftOut";

export interface PreviewLights {
  strip: PreviewLight;
  hue: PreviewLight;
}

interface LiveSessionFields {
  /** Display the twin covers — the one Ambilight captures. */
  displayId: DisplayId;
  bar: PreviewBar;
  /** The twin is off screen while Ambilight captures, where nothing can keep it out of the
   * capture (Linux, Windows before 2004). */
  ledsHeldForCapture: boolean;
  lights: PreviewLights;
}

/** The session as Rust holds it. Never persisted: nothing starts on its own. */
export type PreviewSession =
  | { state: "closed" }
  | ({
      state: "live";
      /** A scene was pressed and its lights are still on their way: a press on the running mode ends
       * it already. */
      sceneStarting: boolean;
    } & LiveSessionFields)
  | ({
      state: "scene";
      scene: SceneKind;
      /** The scene's own brightness, 0..1; never saved. */
      sceneBrightness: number;
      /** Whether the scene crops black bars: the Ambilight setting at its start, then the
       * bar's switch; never saved. */
      sceneBlackBorders: boolean;
    } & LiveSessionFields);

/** The layout the twin draws: the one the running mode uses, which during a
 *  LED Setup test is the layout being edited, not the saved one. */
export interface TwinLayout {
  displayId: DisplayId;
  /** Grows with every new layout and never resets; a frame names the one current when it was sent. */
  layoutRevision: number;
  /** `null` with no strip set up: the twin draws no LEDs. */
  leds: LedCalibrationConfig | null;
  /** The Hue lamps in frame order; empty when the running mode drives no Hue. */
  lamps: TwinLamp[];
}

/** Where the twin draws one Hue lamp, `(0, 0)` top-left: where it samples the
 *  screen, or in a row along the bottom in a mode that shows no picture. */
export interface TwinLamp {
  /** Entertainment channel. */
  id: number;
  x: number;
  y: number;
  /** Its name in the Hue app, drawn under it. Only with no strip set up, and once it is read. */
  name: string | null;
}

/** What the twin passes to `subscribe_twin_frames`: a Tauri `Channel` of raw
 *  frames, named by shape so the contracts stay free of the Tauri API. */
export interface TwinFrameChannel {
  onmessage: (frame: ArrayBuffer) => void;
  /** How a channel crosses `invoke` (`__CHANNEL__:<id>`); a plain object without it fails in Rust. */
  toJSON(): string;
}

/** Result of `subscribe_twin_frames`. */
export interface TwinSubscribeResult {
  /** `null` when the caller is not the open session's twin. */
  layout: TwinLayout | null;
  status: CommandStatusOf<TwinSubscribeStatusCode>;
}

/**
 * One twin frame on the channel: a little-endian header of four u32 — seq,
 * the layout revision current when it was sent, LED count, lamp count — then
 * packed RGB for every strip LED
 * and every Hue lamp, as the light looks on a screen. Pinned by
 * `features/preview/__tests__/twinFrame.golden.json`, which Rust reads too.
 */
export const TWIN_FRAME = {
  HEADER_BYTES: 16,
  SEQ_OFFSET: 0,
  REVISION_OFFSET: 4,
  LED_COUNT_OFFSET: 8,
  LAMP_COUNT_OFFSET: 12,
} as const;

/** Payload for `open_preview`; absent reads as all `false`. */
export interface OpenPreviewPayload {
  /** The switch was pressed from the keyboard, so the bar takes the focus. */
  focusBar: boolean;
}

/** Payload for `hold_preview`. */
export interface HoldPreviewPayload {
  held: boolean;
}

/** Payload for `fit_preview_bar`, in the page's own pixels. */
export interface FitPreviewBarPayload {
  width: number;
  height: number;
}

/** Payload for `start_preview_scene`. */
export interface StartPreviewScenePayload {
  kind: SceneKind;
}

/**
 * The latency scene's measurement, after each sample: from the moment the system
 * composed or showed the frame to the last byte out, a USB strip's cable included.
 * The strip's and the display's own delays are not in it.
 */
export interface LatencyResult {
  /** The newest samples, oldest first, in milliseconds. */
  samplesMs: number[];
  medianMs: number;
  /** Flips that reached no output in time, or were overtaken by the next. */
  dropped: number;
}

/** Payload for `set_preview_scene_brightness`; outside 0..1 it is clamped. */
export interface SetPreviewSceneBrightnessPayload {
  brightness: number;
}

/** Payload for `set_preview_scene_black_borders`. */
export interface SetPreviewSceneBlackBordersPayload {
  enabled: boolean;
}

/** Result of every session command. */
export interface PreviewSessionResult {
  session: PreviewSession;
  status: CommandStatusOf<PreviewSessionStatusCode>;
}

// ---------------------------------------------------------------------------
// Status codes — typed constants, never raw strings.
// ---------------------------------------------------------------------------

export const LED_TEST_STATUS = {
  /** Pattern accepted and now streaming to the configured sink(s). */
  PATTERN_STARTED: "LED_TEST_PATTERN_STARTED",
  /**
   * Pattern accepted but no physical sink received frames (e.g. no device
   * connected); only an open preview twin shows it.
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

export const PREVIEW_STATUS = {
  /** Bar and twin up. */
  OPENED: "PREVIEW_OPENED",
  /** A session was already open, or on its way; nothing was built. */
  ALREADY_OPEN: "PREVIEW_ALREADY_OPEN",
  /** Session ended; every preview window is gone, a stray from an earlier failure too. */
  CLOSED: "PREVIEW_CLOSED",
  /** Nothing to close or change: no session is open and no preview window is left. */
  NOT_OPEN: "PREVIEW_NOT_OPEN",
  /** The session's windows stepped aside for LED Setup, or came back. */
  HOLD_UPDATED: "PREVIEW_HOLD_UPDATED",
  /** The twin's channel is registered; the layout comes with the answer. */
  TWIN_SUBSCRIBED: "PREVIEW_TWIN_SUBSCRIBED",
  /** The displays could not be read, or a window could not be built; whatever
   * was built is destroyed again. A saved display that is gone is not a failure:
   * the twin goes where the light comes from. With no display at all the answer is
   * `DISPLAY_NOT_FOUND`. */
  OPEN_FAILED: "PREVIEW_OPEN_FAILED",
  /** A window survived its destroy; `details` names it. The twin is click-through
   * and undecorated, so a survivor would sit over the display undismissable. */
  CLOSE_FAILED: "PREVIEW_CLOSE_FAILED",
  /** The scene plays and Ambilight runs for it. */
  SCENE_STARTED: "PREVIEW_SCENE_STARTED",
  /** The scene stopped and the mode it interrupted is back. */
  SCENE_STOPPED: "PREVIEW_SCENE_STOPPED",
  /** The playing scene's brightness or black-bar switch changed (the latency scene answers it
   * with its switch still off). */
  SCENE_UPDATED: "PREVIEW_SCENE_UPDATED",
  /** The session is open and no scene plays, or another press came before a start was through. */
  SCENE_NOT_RUNNING: "PREVIEW_SCENE_NOT_RUNNING",
  /** Nothing to light: no strip or WLED panel, and Hue not chosen or its stream did not start. */
  SCENE_NO_OUTPUT: "PREVIEW_SCENE_NO_OUTPUT",
  /** Screen recording is not allowed, so Ambilight cannot see the scene. */
  SCENE_CAPTURE_DENIED: "PREVIEW_SCENE_CAPTURE_DENIED",
  /** The scene window or Ambilight did not start; `details` says which. The lights are as before. */
  SCENE_START_FAILED: "PREVIEW_SCENE_START_FAILED",
  /** The display the session is on is gone, or an open found no display connected. */
  DISPLAY_NOT_FOUND: "PREVIEW_DISPLAY_NOT_FOUND",
  /** The lights did not go back to the mode the scene interrupted: its output went away and they
   * are off, or the stop itself was rejected and the scene may still be playing. */
  RESTORE_FAILED: "PREVIEW_RESTORE_FAILED",
} as const;

export type PreviewStatusCode = (typeof PREVIEW_STATUS)[keyof typeof PREVIEW_STATUS];

/** What the session commands answer: every preview code but the twin's own. */
export type PreviewSessionStatusCode = Exclude<PreviewStatusCode, typeof PREVIEW_STATUS.TWIN_SUBSCRIBED>;

/** What `subscribe_twin_frames` answers. */
export type TwinSubscribeStatusCode = typeof PREVIEW_STATUS.TWIN_SUBSCRIBED | typeof PREVIEW_STATUS.NOT_OPEN;

/** Thrown as `Err("CODE: detail")` before any status object is built, so a
 * `switch` on {@link PREVIEW_STATUS} will never see them. */
export const PREVIEW_COMMAND_ERRORS = {
  SESSION_LOCK_FAILED: "PREVIEW_SESSION_LOCK_FAILED",
  /** The bar's page measured a size no bar has; the window keeps the one it had. */
  BAR_SIZE_INVALID: "PREVIEW_BAR_SIZE_INVALID",
} as const;

export type PreviewCommandErrorCode =
  (typeof PREVIEW_COMMAND_ERRORS)[keyof typeof PREVIEW_COMMAND_ERRORS];

// ---------------------------------------------------------------------------
// Window labels + event names
// ---------------------------------------------------------------------------

/** Label prefix for the twin window. The suffix is a counter, not the display
 * id: a label is reserved until its destroy completes, so a reopen right after
 * a close would collide on a fixed one. */
export const LED_TWIN_OVERLAY_LABEL_PREFIX = "led-twin-overlay-" as const;

/** Label prefix for the session's bar, from the days it was a popup; a counter follows, as for the twin. */
export const LED_CONTROL_POPUP_LABEL_PREFIX = "led-control-popup-" as const;

/** Label prefix for the scene window; a counter follows, as for the twin. */
export const LED_PREVIEW_SCENE_LABEL_PREFIX = "led-preview-scene-" as const;

/** `TwinLayout`, to the twin, when the running mode's layout changes. */
export const PREVIEW_TWIN_LAYOUT_EVENT = "preview://twin-layout" as const;

/** `PreviewSession`, to the main window, the bar and the scene window, when it changes. */
export const PREVIEW_SESSION_EVENT = "preview://session" as const;

/** `PreviewSessionResult`, to the main window: the tray's press opened nothing. */
export const PREVIEW_OPEN_FAILED_EVENT = "preview://open-failed" as const;

/** `LatencyResult`, to the bar, after each sample of the latency scene. */
export const PREVIEW_LATENCY_EVENT = "preview://latency" as const;

export const PREVIEW_EVENTS = {
  TWIN_LAYOUT: PREVIEW_TWIN_LAYOUT_EVENT,
  SESSION: PREVIEW_SESSION_EVENT,
  OPEN_FAILED: PREVIEW_OPEN_FAILED_EVENT,
  LATENCY: PREVIEW_LATENCY_EVENT,
} as const;

export type PreviewEventName = (typeof PREVIEW_EVENTS)[keyof typeof PREVIEW_EVENTS];

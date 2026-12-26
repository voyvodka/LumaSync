/**
 * The Rust lighting transaction: one command reconciles the running mode and
 * its outputs toward what the user asked for, and one snapshot says what is
 * running. See docs/architecture/lighting-transaction.md.
 *
 * Rust handoff: `src-tauri/src/commands/lighting_mode/outputs/`,
 * `snapshot.rs` and `tuning.rs`.
 */

import type { ColorCorrectionConfig, WledLiveFrameAdvisory } from "./device";
import type { HueRuntimeTarget } from "./hue";
import type { HueLeftOutReason, LightingModeStatusCode } from "./lighting";
import type { LightId } from "./lights";
import type { AmbilightPayload, EffectPayload, LightingModeConfig, LightingModeKind, SolidColorPayload } from "./mode";
import type { CommandStatusOf } from "./status";

export const LIGHTING_RUNTIME_COMMANDS = {
  APPLY_OUTPUTS: "apply_outputs",
  /** What a program outside the app asks for. It gives way to whoever has the lights. */
  SET_FROM_OUTSIDE: "set_lights_from_outside",
  RETUNE_LIGHTING: "retune_lighting",
  GET_LIGHTING_RUNTIME: "get_lighting_runtime",
} as const;

/** Broadcast to every window whenever the snapshot's revision moves. */
export const LIGHTING_RUNTIME_CHANGED_EVENT = "lighting://runtime-changed";

export const LIGHTING_EVENTS = {
  RUNTIME_CHANGED: LIGHTING_RUNTIME_CHANGED_EVENT,
} as const;

export type LightingEventName = (typeof LIGHTING_EVENTS)[keyof typeof LIGHTING_EVENTS];

/**
 * Who asked. Decides what the transaction may persist and a few boot-only
 * rules; it never changes how the outputs are reconciled. A strip unplugged and
 * the user away are Rust's own and never a request.
 *
 * - `user`, `tray`, `popup` — a choice: the targets are saved on arrival, the
 *   mode once it runs.
 * - `boot` — the launch restore. Nothing is saved; a `usb` target is kept only
 *   if a strip or a WLED sink is there; a busy Hue area is waited out once.
 * - `leaseHue` — a test pattern borrowing the Hue stream. `targets` naming
 *   `hue` acquires, anything else releases; the mode is never touched.
 */
export const LIGHTING_ORIGIN = {
  USER: "user",
  TRAY: "tray",
  POPUP: "popup",
  BOOT: "boot",
  LEASE_HUE: "leaseHue",
} as const;

export type LightingOrigin = (typeof LIGHTING_ORIGIN)[keyof typeof LIGHTING_ORIGIN];

/** `ApplyOutputsResult.status.code`, from `outputs_status` in `outputs/mod.rs`. */
export const LIGHTING_OUTPUTS_STATUS = {
  /** Everything asked for is running. */
  OUTPUTS_APPLIED: "OUTPUTS_APPLIED",
  /** The mode runs, but not on every target asked for — `outcome` says which and why. */
  OUTPUTS_APPLIED_PARTIAL: "OUTPUTS_APPLIED_PARTIAL",
  /** A gate refused before anything was torn down; the previous mode still runs. */
  OUTPUTS_REFUSED: "OUTPUTS_REFUSED",
  /** Lighting is off, so a Hue restart had no mode to join; nothing was touched. */
  OUTPUTS_NOTHING_RUNNING: "OUTPUTS_NOTHING_RUNNING",
  /** The previous mode was torn down and the new one did not start: nothing runs. */
  OUTPUTS_START_FAILED: "OUTPUTS_START_FAILED",
  /** A newer request took over; this one touched no hardware after that point. */
  OUTPUTS_SUPERSEDED: "OUTPUTS_SUPERSEDED",
  /** A `usb` target has no LED calibration; nothing was touched. */
  OUTPUTS_CALIBRATION_REQUIRED: "OUTPUTS_CALIBRATION_REQUIRED",
  /** The app is quitting; nothing new is started. */
  OUTPUTS_SHUTTING_DOWN: "OUTPUTS_SHUTTING_DOWN",
  /** A mode was chosen and no light is switched on, so there is nothing to run it on. */
  OUTPUTS_NO_LIGHTS: "OUTPUTS_NO_LIGHTS",
  /** `targets` named an output that does not exist or `lights` a light, or both came in one request;
   *  nothing was recorded, saved or touched. */
  OUTPUTS_INVALID_REQUEST: "OUTPUTS_INVALID_REQUEST",
  /** Asked from outside while somebody else has the lights; nothing was recorded, saved or touched. `details` says who:
   *  `away` (a lock, a sleep, a dark display), `app`, `hand` (the user tries them out: a test, a picture, LED Setup, an
   *  edit of a scene), or `starting`, a change that is under way. */
  OUTPUTS_HELD: "OUTPUTS_HELD",
} as const;

export type LightingOutputsStatusCode =
  (typeof LIGHTING_OUTPUTS_STATUS)[keyof typeof LIGHTING_OUTPUTS_STATUS];

/** `RetuneLightingResult.status.code`, from `retune_status` in `tuning.rs`. */
export const LIGHTING_RETUNE_STATUS = {
  /** Reached the running outputs. */
  RETUNE_APPLIED: "RETUNE_APPLIED",
  /** Stored; the transaction in flight applies it when it commits. */
  RETUNE_DEFERRED: "RETUNE_DEFERRED",
  /** Stored for the next start; nothing of that kind is running. */
  RETUNE_NOT_RUNNING: "RETUNE_NOT_RUNNING",
} as const;

export type LightingRetuneStatusCode =
  (typeof LIGHTING_RETUNE_STATUS)[keyof typeof LIGHTING_RETUNE_STATUS];

export const LIGHTING_RUNTIME_PHASE = {
  IDLE: "idle",
  STARTING_HUE: "startingHue",
  APPLYING: "applying",
  STOPPING: "stopping",
} as const;

export type LightingRuntimePhase =
  (typeof LIGHTING_RUNTIME_PHASE)[keyof typeof LIGHTING_RUNTIME_PHASE];

/** The launch restore's wait for a held Hue area. */
export const BOOT_HUE_RETRY_STATE = {
  WAITING: "waiting",
  GAVE_UP: "gaveUp",
} as const;

/**
 * Why the `usb` output is out of the lights though the user has it on. Rust alone knows how the
 * strip went and what the running mode did about it. Cleared when an output connects, and by a new
 * choice.
 */
export const USB_HELD_OUT_REASON = {
  /** Unplugged while a mode ran, which goes on with the other outputs. */
  UNPLUGGED: "unplugged",
  /** Unplugged with nothing else to run on, so the mode ended. */
  UNPLUGGED_LIGHTS_OFF: "unpluggedLightsOff",
  /** At launch the saved port was there and refused, and no other strip or WLED device connected.
   *  `selectedTargets` says whether Hue stands in for it. */
  PORT_REFUSED: "portRefused",
  /** The port of a strip that is switched off is there, at launch or on a replug, and `usb` is not among
   *  the outputs. LumaSync does not open it. It holds until `usb` is chosen or the port is gone. */
  DESELECTED: "deselected",
} as const;

export type UsbHeldOutReason = (typeof USB_HELD_OUT_REASON)[keyof typeof USB_HELD_OUT_REASON];

export type BootHueRetryState = (typeof BOOT_HUE_RETRY_STATE)[keyof typeof BOOT_HUE_RETRY_STATE];

/**
 * The payload beside it is a scene's: the brightness in it is nobody's choice, so the user's stays as
 * it is. A level is this run's alone: a dim while it plays moves it and not the user's brightness, and
 * the next mode or scene ends it. Off and an unplugged strip do not: that mode turned on again by its kind
 * alone is the scene at its level. Rust handoff: `ScenePlay` in `tuning.rs`.
 */
export interface ScenePlay {
  /** What the scene plays at, `[0, 1]`; `null` plays it at the user's brightness. */
  level: number | null;
  /** `true` changes the look that runs and picks no light: a step of an edit, or the running kind alone to
   *  start one that died again, which keeps its level. An app's light goes on with it, for that run alone and
   *  unsaved, and no listed app is quiet for it. Absent, a scene was picked. */
  adjusts?: boolean;
}

export interface ApplyOutputsRequest {
  /** Absent keeps the requested mode; `solid`, `ambilight` and `effect` absent keep the last ones. */
  mode?: LightingModeConfig | null;
  /** Absent keeps the selection. Built from `selectedTargets`: a choice saves only what it changes
   *  against that, so an output missing from the session is not taken for one turned off. The one
   *  exception: `selectedTargets` sent as it is while Hue's area is waited for turns Hue off. */
  targets?: HueRuntimeTarget[] | null;
  /** The lights this choice switches, by `LightRow.id`; the ones it does not name keep their switch. Saved
   *  before anything else happens, all of it or nothing, and never together with `targets`. A light that
   *  goes off is dark and its port free; one that comes on is connected. Cables and a WLED device do not
   *  run together yet, so the one that comes on switches the other kind off. Only a choice may send it:
   *  `user`, `tray`, `popup`. */
  lights?: Record<LightId, boolean> | null;
  origin: LightingOrigin;
  /** `mode` is a scene. Absent, a payload of the mode's own kind chooses the user's brightness. */
  scene?: ScenePlay | null;
}

/**
 * What a program outside the app asks for, as one change. A mode comes up as its button brings it, a scene as the tray
 * plays it, and what runs already is only retuned. One that names nothing asks whether somebody has the lights. The
 * answer is an {@link ApplyOutputsResult}; a choice of the user's made after it wins, `OUTPUTS_SUPERSEDED`.
 */
export interface OutsideRequest {
  /** The kind alone brings that mode's last look. The brightness in a payload is not read. */
  mode?: LightingModeConfig | null;
  /** `mode` is a scene. The response in its Ambilight payload, or the default one, is saved as the user's, as for one
   *  that is pressed. */
  scene?: ScenePlay | null;
  /** `[0, 1]`: what `mode` comes up at, or what runs is dimmed to. While Off it is passed over. */
  brightness?: number | null;
  /** As in {@link ApplyOutputsRequest}. */
  lights?: Record<LightId, boolean> | null;
}

/** What `lighting://runtime-changed` carries and `get_lighting_runtime` returns. */
export interface LightingRuntimeSnapshot {
  /** Strictly increasing; a listener drops anything older than what it holds. */
  revision: number;
  /** The mode the backend runs — never the one asked for. */
  mode: LightingModeConfig;
  /** The user's one brightness, Off included, where `mode` carries no payload to read it from. What runs
   *  is at it, except a scene with a level of its own (`mode.level`). */
  brightness: number;
  active: boolean;
  /** What runs is the light of an app (`appLight.ts`). Brightness, look and response changed under it are
   *  that run's alone; a mode or a scene chosen by hand ends it. */
  forApp: boolean;
  /** The outputs being driven, plus a Hue stream whose stop did not confirm. */
  activeTargets: HueRuntimeTarget[];
  /** The selection for this session; a left-out target drops from it, not from what is saved. */
  selectedTargets: HueRuntimeTarget[];
  /** The outputs the user has on that this session went on without: a strip unplugged, a Hue left out of a
   *  start. `usb` comes back with the next strip to connect; Hue waits to be turned on. */
  missingTargets: HueRuntimeTarget[];
  /** How many lights are switched on, and how many of those are lit: the list of lights
   *  (`get_lights`) in two numbers, for a window without the list. */
  lightsOn: number;
  lightsLit: number;
  phase: LightingRuntimePhase;
  /** The transaction in flight, or the last one to finish. */
  requestId: number | null;
  /** Why Hue is out of the running mode. Held until Hue joins or a new choice is made. */
  hueHeldOutReason: HueLeftOutReason | null;
  /** Why the strip or WLED device is out of the lights; `null` when it is not, or nobody need know. */
  usbHeldOutReason: UsbHeldOutReason | null;
  bootHueRetry: BootHueRetryState | null;
  /** The answer to the newest choice that ran to an end, from any window or the tray. With origin
   *  `boot` and `OUTPUTS_START_FAILED` it is an end nobody waited for: a launch that never saw a
   *  picture, or a return whose strip is connected and never started (`LED_OUTPUT_*` in the
   *  `applyStatus` details). */
  lastOutcome: LightingOutcome | null;
  /** Every test pattern run up to and including this one has ended, whatever ended it. `mode` never
   * shows a test; compare with `LedTestPatternResult.runId`. */
  endedTestRun: number;
}

export interface ApplyOutputsOutcome {
  /** What the Hue start or restart answered, when this transaction asked. */
  hueStartCode: string | null;
  /** Hue was left out of a mode that runs on USB. */
  hueLeftOut: HueLeftOutReason | null;
  /** A user choice named Hue alone and Hue did not start, so nothing new runs. */
  hueNotStarted: HueLeftOutReason | null;
  /** The last mode apply's status, when one ran — the start-failure reason is in its `details`. */
  applyStatus: CommandStatusOf<LightingModeStatusCode> | null;
  /** Targets whose stop did not confirm; they stay in `activeTargets`. */
  stopFailed: HueRuntimeTarget[];
  /** A target the mode could not start on, dropped from the selection for this session. */
  droppedTargets: HueRuntimeTarget[];
  /** The running mode ended rather than a target: nothing was left to run on. */
  modeEnded: boolean;
  /** The bound WLED device and the strip layout disagree on the LED count; only an apply that
   *  found it says so. */
  wledAdvisory: WledLiveFrameAdvisory | null;
}

/**
 * A choice's answer, published with the snapshot so a surface that did not
 * make the choice can still say what happened: the main window raises the
 * notice for a popup or tray choice, and an OS notification when a tray choice
 * fails while it is hidden. Only `user`, `popup` and `tray` requests publish
 * one, beside the two `boot` ends that `lastOutcome` names; a superseded request publishes none, since the newer one answers.
 * `requestId` only grows, so a surface that handled one never raises it again.
 * A tray choice made before the page was there is answered by the launch restore, under the restore's
 * `requestId`: when the restore carried it on and nothing waits for it, or when it had been refused by then.
 * One that was left to the launch's waits is answered, under a `requestId` of its own, when the last of them
 * ends without light, as a choice refused at once is.
 */
export interface LightingOutcome {
  requestId: number;
  origin: LightingOrigin;
  /** The mode that was asked for, which `mode` in the snapshot is not when it did not start. */
  kind: LightingModeKind;
  status: CommandStatusOf<LightingOutputsStatusCode>;
  outcome: ApplyOutputsOutcome;
}

export interface ApplyOutputsResult {
  status: CommandStatusOf<LightingOutputsStatusCode>;
  requestId: number;
  snapshot: LightingRuntimeSnapshot;
  outcome: ApplyOutputsOutcome;
}

/** A settings nudge within the running kind. One of the first three is read; the correction may come
 * alone or beside it. */
export interface LightingTuning {
  solid?: SolidColorPayload | null;
  ambilight?: AmbilightPayload | null;
  effect?: EffectPayload | null;
  /** The one correction every light shares. Clamped, never refused, and not saved by a retune: save it
   * once the drag rests. Alone it reaches whatever mode runs; beside a payload, only that kind. */
  colorCorrection?: ColorCorrectionConfig | null;
  /** The payload is a scene played over the same kind. */
  scene?: ScenePlay | null;
}

export interface RetuneLightingResult {
  status: CommandStatusOf<LightingRetuneStatusCode>;
}

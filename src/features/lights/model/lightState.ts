import type { LocalSink } from "@/features/device/localSink";
import type { TranslationKey } from "@/features/i18n/catalogue";
import type { HueProbeVerdict } from "@/features/hue/state/useHueBridgeReachability";
import { HUE_LEFT_OUT_REASON, type HueLeftOutReason } from "@/shared/contracts/lighting";

/**
 * How one light is, whatever drives it. Every surface that says it — the lights bar, Outputs, the
 * status bar and the light's own page — takes its word from `LIGHT_STATE_VIEW`; the reasoning is in
 * docs/architecture/ui-and-shell.md, "One word for how a light is".
 */
export const LIGHT_STATE = {
  LIT: "lit",
  READY: "ready",
  OFF: "off",
  CHECKING: "checking",
  CONNECTING: "connecting",
  WAITING: "waiting",
  NOT_CONNECTED: "notConnected",
  OPEN_FAILED: "openFailed",
  NO_LEDS: "noLeds",
  UNREACHABLE: "unreachable",
  REPAIR: "repair",
  NO_AREA: "noArea",
  NO_LIGHTS: "noLights",
  USED_ELSEWHERE: "usedElsewhere",
  STREAM_STOPPED: "streamStopped",
  /** Never added: nothing is wrong, there is nothing there yet. */
  NOT_SET_UP: "notSetUp",
} as const;

export type LightState = (typeof LIGHT_STATE)[keyof typeof LIGHT_STATE];

/** `lit` gets light, `rest` could or was switched off, `wait` settles by itself, `fault` needs the user. */
export type LightTone = "lit" | "rest" | "wait" | "fault";

export interface LightStateView {
  word: TranslationKey;
  tone: LightTone;
}

/** One row per state: a new one fails to compile until it has a word. */
export const LIGHT_STATE_VIEW = {
  lit: { word: "lights:state.lit", tone: "lit" },
  ready: { word: "lights:state.ready", tone: "rest" },
  off: { word: "lights:state.off", tone: "rest" },
  checking: { word: "lights:state.checking", tone: "wait" },
  connecting: { word: "lights:state.connecting", tone: "wait" },
  waiting: { word: "lights:state.waiting", tone: "wait" },
  notConnected: { word: "lights:state.notConnected", tone: "fault" },
  openFailed: { word: "lights:state.openFailed", tone: "fault" },
  noLeds: { word: "lights:state.noLeds", tone: "fault" },
  unreachable: { word: "lights:state.unreachable", tone: "fault" },
  repair: { word: "lights:state.repair", tone: "fault" },
  noArea: { word: "lights:state.noArea", tone: "fault" },
  noLights: { word: "lights:state.noLights", tone: "fault" },
  usedElsewhere: { word: "lights:state.usedElsewhere", tone: "fault" },
  streamStopped: { word: "lights:state.streamStopped", tone: "fault" },
  notSetUp: { word: "lights:state.notSetUp", tone: "rest" },
} as const satisfies Record<LightState, LightStateView>;

/** What is known of one strip, on USB or WLED. */
export interface StripFacts {
  /** The saved state and the connected outputs have been read; before that nothing is known. */
  settled: boolean;
  /** A strip or WLED device was ever added. */
  known: boolean;
  /** The output it is connected on, or `null`. */
  sink: LocalSink | null;
  /** What the launch makes of a saved WLED device it has not bound: still trying, or refused. */
  restoring: "trying" | "failed" | null;
  /** Its port is there and would not open. */
  refused: boolean;
  /** What is sent to it now does not arrive. */
  failing: boolean;
  /** It has a layout to light. */
  laidOut: boolean;
  /** Among the chosen outputs. */
  on: boolean;
  /** On to the user, and out of the session through no choice of theirs. */
  missing: boolean;
  /** The running mode drives it. */
  driven: boolean;
}

export function stripLightState(facts: StripFacts): LightState {
  if (!facts.settled) return LIGHT_STATE.CHECKING;
  if (facts.sink === null) {
    if (facts.refused) return LIGHT_STATE.OPEN_FAILED;
    if (facts.restoring === "trying") return LIGHT_STATE.CONNECTING;
    if (facts.restoring === "failed") return LIGHT_STATE.UNREACHABLE;
    return facts.known ? LIGHT_STATE.NOT_CONNECTED : LIGHT_STATE.NOT_SET_UP;
  }
  if (facts.failing || (facts.sink.transport === "wled" && facts.sink.reachable === false)) return LIGHT_STATE.UNREACHABLE;
  if (!facts.laidOut) return LIGHT_STATE.NO_LEDS;
  if (facts.driven) return LIGHT_STATE.LIT;
  return facts.on || facts.missing ? LIGHT_STATE.READY : LIGHT_STATE.OFF;
}

/** Why a mode goes on without Hue, as the state that leaves it in. */
export const HUE_LEFT_OUT_STATE = {
  [HUE_LEFT_OUT_REASON.UNREACHABLE]: LIGHT_STATE.UNREACHABLE,
  [HUE_LEFT_OUT_REASON.AUTH]: LIGHT_STATE.REPAIR,
  [HUE_LEFT_OUT_REASON.CONFIG]: LIGHT_STATE.NO_AREA,
  [HUE_LEFT_OUT_REASON.BUSY]: LIGHT_STATE.WAITING,
  [HUE_LEFT_OUT_REASON.BUSY_GAVE_UP]: LIGHT_STATE.USED_ELSEWHERE,
  [HUE_LEFT_OUT_REASON.IN_USE]: LIGHT_STATE.USED_ELSEWHERE,
  [HUE_LEFT_OUT_REASON.NO_LIGHTS]: LIGHT_STATE.NO_LIGHTS,
} as const satisfies Record<HueLeftOutReason, LightState>;

/** What is known of one Hue area on a paired bridge. */
export interface HueFacts {
  settled: boolean;
  /** A bridge and its key are saved. */
  paired: boolean;
  /** An area is saved too, so a stream can be asked for. */
  configured: boolean;
  /** The last probe found the bridge, or a stream proves it. */
  reachable: boolean;
  /** `null` until a probe has completed. */
  verdict: HueProbeVerdict | null;
  on: boolean;
  /** On to the user, and out of the session through no choice of theirs. */
  missing: boolean;
  streaming: boolean;
  /** The app owns the session and Rust is trying to get it back. */
  reconnecting: boolean;
  streamFailed: boolean;
  /** The stream ended because another app took the area. */
  takenOver: boolean;
  /** The launch waits for the bridge to let go of an earlier session. */
  waiting: boolean;
  /** Why the running mode goes on without it. */
  leftOut: HueLeftOutReason | null;
}

export function hueLightState(facts: HueFacts): LightState {
  if (!facts.settled) return LIGHT_STATE.CHECKING;
  // What runs says more than what is saved.
  if (facts.reconnecting) return LIGHT_STATE.CONNECTING;
  if (facts.streaming) return LIGHT_STATE.LIT;
  if (facts.waiting) return LIGHT_STATE.WAITING;
  if (!facts.paired) return LIGHT_STATE.NOT_SET_UP;
  if (!facts.configured) return LIGHT_STATE.NO_AREA;
  if (facts.verdict === "credentialRejected") return LIGHT_STATE.REPAIR;
  // The reason holds until the next choice. A bridge that answers again has outlived that one: Hue
  // can be switched on, and is not until the user does.
  if (facts.leftOut !== null && !(facts.leftOut === HUE_LEFT_OUT_REASON.UNREACHABLE && facts.reachable)) {
    return HUE_LEFT_OUT_STATE[facts.leftOut];
  }
  if (!facts.reachable) return facts.verdict === null ? LIGHT_STATE.CHECKING : LIGHT_STATE.UNREACHABLE;
  if (facts.streamFailed) return facts.takenOver ? LIGHT_STATE.USED_ELSEWHERE : LIGHT_STATE.STREAM_STOPPED;
  return facts.on || facts.missing ? LIGHT_STATE.READY : LIGHT_STATE.OFF;
}

import type { TranslationKey } from "@/features/i18n/catalogue";
import {
  LIGHT_BRAND,
  LIGHT_REASON,
  LIGHT_STATE,
  type LightBrand,
  type LightReason,
  type LightRow,
  type LightState,
} from "@/shared/contracts/lights";

/** `lit` gets light, `rest` could or was switched off, `wait` settles by itself, `fault` needs the user. */
export type LightTone = "lit" | "rest" | "wait" | "fault";

export interface LightView {
  word: TranslationKey;
  tone: LightTone;
}

/**
 * The words for how a light is. Rust works the state out (docs/architecture/contracts-and-state.md,
 * "The list of lights"); every surface that says it takes its word from here, the light's own page
 * too. The reasoning is in docs/architecture/ui-and-shell.md, "One word for how a light is".
 */
export const LIGHT_VIEW = {
  lit: { word: "lights:state.lit", tone: "lit" },
  ready: { word: "lights:state.ready", tone: "rest" },
  off: { word: "lights:state.off", tone: "rest" },
  connecting: { word: "lights:state.connecting", tone: "wait" },
  waiting: { word: "lights:state.waiting", tone: "wait" },
  notConnected: { word: "lights:state.notConnected", tone: "fault" },
  openFailed: { word: "lights:state.openFailed", tone: "fault" },
  noController: { word: "lights:state.noController", tone: "fault" },
  noLeds: { word: "lights:state.noLeds", tone: "fault" },
  oneColour: { word: "lights:state.oneColour", tone: "lit" },
  unreachable: { word: "lights:state.unreachable", tone: "fault" },
  repair: { word: "lights:state.repair", tone: "fault" },
  noLights: { word: "lights:state.noLights", tone: "fault" },
  usedElsewhere: { word: "lights:state.usedElsewhere", tone: "fault" },
  /** Something else has to let us in: its maker's app, or this computer. */
  needsPermission: { word: "lights:state.needsPermission", tone: "fault" },
  needsUpdate: { word: "lights:state.needsUpdate", tone: "fault" },
  notSupported: { word: "lights:state.notSupported", tone: "fault" },
  stopped: { word: "lights:state.stopped", tone: "fault" },
  streamStopped: { word: "lights:state.streamStopped", tone: "fault" },
} as const satisfies Record<string, LightView>;

/** Of a Hue that is off and has no key, where it is the light to put right (`lightToFix`): its own row says
 *  "Off". */
export const NOT_SET_UP: LightView = { word: "lights:state.notSetUp", tone: "fault" };

/** It takes one colour with the next mode. */
const ONE_COLOUR_READY: LightView = { ...LIGHT_VIEW.oneColour, tone: "rest" };

/** One row per state: a new one fails to compile until it has a word. A blocked light has its reason's. */
const STATE_VIEW = {
  [LIGHT_STATE.OFF]: LIGHT_VIEW.off,
  [LIGHT_STATE.READY]: LIGHT_VIEW.ready,
  [LIGHT_STATE.OPENING]: LIGHT_VIEW.connecting,
  [LIGHT_STATE.LIT]: LIGHT_VIEW.lit,
  [LIGHT_STATE.SILENT]: LIGHT_VIEW.unreachable,
  [LIGHT_STATE.UNPLUGGED]: LIGHT_VIEW.notConnected,
  [LIGHT_STATE.TAKEN]: LIGHT_VIEW.usedElsewhere,
} as const satisfies Record<Exclude<LightState, "blocked">, LightView>;

const REASON_VIEW = {
  [LIGHT_REASON.NO_ANSWER]: LIGHT_VIEW.unreachable,
  [LIGHT_REASON.PORT_IN_USE]: LIGHT_VIEW.openFailed,
  [LIGHT_REASON.PORT_REFUSED]: LIGHT_VIEW.openFailed,
  [LIGHT_REASON.PERMISSION_DENIED]: LIGHT_VIEW.needsPermission,
  [LIGHT_REASON.REPLUG]: LIGHT_VIEW.openFailed,
  [LIGHT_REASON.NO_DEVICE]: LIGHT_VIEW.noController,
  [LIGHT_REASON.SET_ZONE_COUNT]: LIGHT_VIEW.noLeds,
  [LIGHT_REASON.NEEDS_PAIRING]: LIGHT_VIEW.repair,
  [LIGHT_REASON.NO_LIGHTS]: LIGHT_VIEW.noLights,
  [LIGHT_REASON.HELD]: LIGHT_VIEW.usedElsewhere,
  [LIGHT_REASON.OTHER_APP]: LIGHT_VIEW.usedElsewhere,
  [LIGHT_REASON.NEWER_VERSION]: LIGHT_VIEW.needsUpdate,
  [LIGHT_REASON.NOT_OFFERED]: LIGHT_VIEW.notSupported,
  [LIGHT_REASON.UNHEARD]: LIGHT_VIEW.needsPermission,
  [LIGHT_REASON.ALLOW_IN_FIREWALL]: LIGHT_VIEW.needsPermission,
  [LIGHT_REASON.PRESS_BUTTON]: LIGHT_VIEW.repair,
  [LIGHT_REASON.ALLOW_LOCAL_CONTROL]: LIGHT_VIEW.needsPermission,
  [LIGHT_REASON.UPDATE_FIRMWARE]: LIGHT_VIEW.needsUpdate,
  [LIGHT_REASON.POWER_CYCLE]: LIGHT_VIEW.stopped,
  [LIGHT_REASON.SET_UNIVERSE]: LIGHT_VIEW.openFailed,
  [LIGHT_REASON.SWITCH_OFF_DYNAMIC_LIGHTING]: LIGHT_VIEW.usedElsewhere,
  [LIGHT_REASON.OTHER_DEVICE]: LIGHT_VIEW.unreachable,
  [LIGHT_REASON.UNSUPPORTED]: LIGHT_VIEW.notSupported,
  [LIGHT_REASON.KEYCHAIN_LOCKED]: LIGHT_VIEW.needsPermission,
  [LIGHT_REASON.FAULT]: LIGHT_VIEW.stopped,
} as const satisfies Record<LightReason, LightView>;

/** `device` and `layout` say whether a light of another brand has a place; without them it is not asked. */
type Standing = Pick<LightRow, "brand" | "on" | "state" | "reason"> & Partial<Pick<LightRow, "device" | "layout">>;

/** On to the user, and let go of for this session: a switch that says on beside "Off" would be a riddle. */
export function isLetGo({ on, state }: Pick<Standing, "on" | "state">): boolean {
  return on && state === LIGHT_STATE.OFF;
}

/** Off by its switch, and nothing is sent to it. Its row says no more, not even whether it is there. */
export function isSwitchedOff({ on, state }: Pick<Standing, "on" | "state">): boolean {
  return !on && state === LIGHT_STATE.OFF;
}

export function lightViewOf(light: Standing): LightView {
  const { brand, state, reason } = light;
  if (isLetGo(light)) return LIGHT_VIEW.notConnected;
  const hue = brand === LIGHT_BRAND.HUE;
  if (state === LIGHT_STATE.BLOCKED) {
    if (reason === null) return LIGHT_VIEW.stopped;
    return hue && reason === LIGHT_REASON.FAULT ? LIGHT_VIEW.streamStopped : REASON_VIEW[reason];
  }
  // The launch waits for the bridge to let go of an earlier session.
  if (state === LIGHT_STATE.OPENING && reason === LIGHT_REASON.HELD) return LIGHT_VIEW.waiting;
  const isUnfinished = needsLeds(light) || (reason === null && needsPlace(light));
  if (isUnfinished && state === LIGHT_STATE.LIT) return LIGHT_VIEW.oneColour;
  if (isUnfinished && state === LIGHT_STATE.READY) return ONE_COLOUR_READY;
  // A stream that dropped is being got back, which can take hours: it is on its way, not lost.
  if (hue && state === LIGHT_STATE.SILENT && reason === null) return LIGHT_VIEW.connecting;
  return STATE_VIEW[state];
}

/** A later build saved it, and this one can only name and forget it. */
export function isNotDriven({ reason }: Pick<Standing, "reason">): boolean {
  return reason === LIGHT_REASON.NEWER_VERSION || reason === LIGHT_REASON.NOT_OFFERED;
}

/** Its row leads to where it is put right, or finished. */
export function leadsOn(light: Pick<Standing, "brand" | "reason"> & LightView): boolean {
  return light.tone === "fault" || needsLeds(light) || light.word === LIGHT_VIEW.oneColour.word;
}

/** A light of another brand that nobody has given a place: it takes one colour until the room has it. */
export function needsPlace({ device, layout }: Pick<Standing, "device" | "layout">): boolean {
  return device != null && !device.inRoom && layout == null && (device.sides?.length ?? 0) === 0;
}

const STRIP_BRANDS: readonly (LightBrand | null)[] = [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT, LIGHT_BRAND.WLED];

/** A strip nobody has laid out: LED Setup is where that is done, and it is lit in one colour meanwhile. A light of
 *  another brand has no layout there. Its own page has what it lacks. */
export function needsLeds({ brand, reason }: Pick<Standing, "brand" | "reason">): boolean {
  return reason === LIGHT_REASON.SET_ZONE_COUNT && STRIP_BRANDS.includes(brand);
}

/** It is connected, and lit or waiting for a mode, or for its LEDs to be set up. */
export function isThere({ state, reason }: Pick<Standing, "state" | "reason">): boolean {
  return state === LIGHT_STATE.LIT || state === LIGHT_STATE.READY || reason === LIGHT_REASON.SET_ZONE_COUNT;
}

const REASON_WHY = {
  [LIGHT_REASON.NO_ANSWER]: "lights:why.noAnswer",
  [LIGHT_REASON.PORT_IN_USE]: "lights:why.portInUse",
  [LIGHT_REASON.PORT_REFUSED]: "lights:why.portRefused",
  [LIGHT_REASON.PERMISSION_DENIED]: "lights:why.permissionDenied",
  [LIGHT_REASON.REPLUG]: "lights:why.replug",
  [LIGHT_REASON.NO_DEVICE]: "lights:why.noDevice",
  [LIGHT_REASON.NEWER_VERSION]: "lights:why.newerVersion",
  [LIGHT_REASON.NOT_OFFERED]: "lights:why.notOffered",
  [LIGHT_REASON.UNHEARD]: "lights:why.unheard",
  [LIGHT_REASON.ALLOW_IN_FIREWALL]: "lights:why.allowInFirewall",
  [LIGHT_REASON.PRESS_BUTTON]: "lights:why.pressButton",
  [LIGHT_REASON.ALLOW_LOCAL_CONTROL]: "lights:why.allowLocalControl",
  [LIGHT_REASON.UPDATE_FIRMWARE]: "lights:why.updateFirmware",
  [LIGHT_REASON.POWER_CYCLE]: "lights:why.powerCycle",
  [LIGHT_REASON.SET_UNIVERSE]: "lights:why.setUniverse",
  [LIGHT_REASON.SWITCH_OFF_DYNAMIC_LIGHTING]: "lights:why.switchOffDynamicLighting",
  [LIGHT_REASON.OTHER_DEVICE]: "lights:why.otherDevice",
  [LIGHT_REASON.UNSUPPORTED]: "lights:why.unsupported",
  [LIGHT_REASON.KEYCHAIN_LOCKED]: "lights:why.keychainLocked",
  [LIGHT_REASON.FAULT]: "lights:why.fault",
  // The Layout row beside it says so, with the way there.
  [LIGHT_REASON.SET_ZONE_COUNT]: null,
  // Hue's own page has these, and the way out of each.
  [LIGHT_REASON.NEEDS_PAIRING]: null,
  [LIGHT_REASON.NO_LIGHTS]: null,
  [LIGHT_REASON.HELD]: null,
  [LIGHT_REASON.OTHER_APP]: null,
} as const satisfies Record<LightReason, TranslationKey | null>;

/** One sentence more, for the light's own page: why it is not lit, and what to do. */
export function lightWhyOf({ state, reason }: Pick<Standing, "state" | "reason">): TranslationKey | null {
  if (reason !== null) return REASON_WHY[reason];
  return state === LIGHT_STATE.SILENT ? "lights:why.silent" : null;
}

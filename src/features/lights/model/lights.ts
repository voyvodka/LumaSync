import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import type { MissingHueArea } from "@/features/hue/state/missingHueArea";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { LIGHT_BRAND, LIGHT_REASON, LIGHT_STATE, type LightReason, type LightRow, type LightState } from "@/shared/contracts/lights";
import { OUTPUT_TARGETS } from "@/shared/contracts/mode";

import { lightViewOf, needsLeds, type LightTone, type LightView } from "./lightState";

export type LightKind = "usb" | "wled" | "hue";

/** One light the user has: a strip, a WLED device, a Hue area. Every reader takes a list of any length. */
export interface Light {
  /** A strip's is its saved strip's; see `savedStripId`. */
  id: string;
  kind: LightKind;
  /** The user's own name for it; without one it is named after its kind. */
  name: string | null;
  /** 1, 2… among several of its kind; `null` for the only one. */
  ordinal: number | null;
  state: LightState;
  reason: LightReason | null;
  /** How it is, in the word every surface says. */
  word: TranslationKey;
  tone: LightTone;
  /** Its switch: chosen, and not out of the session through no choice of the user's. */
  on: boolean;
  /** The output its switch turns on and off. */
  target: HueRuntimeTarget;
  /** Its page on Devices. */
  page: DeviceCategory;
  /** What it is connected as, in the device's own words: a WLED address, or the USB product the OS reported. */
  device: string | null;
  /** How many LEDs its layout has, where it has one. */
  leds: number | null;
}

function kindOf(brand: LightRow["brand"]): LightKind {
  return brand === LIGHT_BRAND.HUE ? "hue" : brand === LIGHT_BRAND.WLED ? "wled" : "usb";
}

/** A strip with no device is a layout that waits for one: nothing to light, and nothing that is wrong. */
export function hasDevice({ reason }: Pick<LightRow, "reason">): boolean {
  return reason !== LIGHT_REASON.NO_DEVICE;
}

/** Which one of its kind each light is, in the order of the list, for a name without the user's. One with
 *  no device counts apart, since Lights leaves it out and Devices does not. */
export function ordinalsOf(rows: readonly Pick<LightRow, "brand" | "reason">[]): (number | null)[] {
  const kinds = rows.map((row) => (hasDevice(row) ? kindOf(row.brand) : null));
  return kinds.map((kind, at) => {
    const several = kinds.filter((other) => other === kind).length > 1;
    return several ? kinds.slice(0, at + 1).filter((other) => other === kind).length : null;
  });
}

/** Rust gives a bridge without an area the reason of an empty one; the two are said apart. */
const WITHOUT_AREA = {
  create: { word: "lights:state.noArea", tone: "fault" },
  choose: { word: "lights:state.noAreaChosen", tone: "fault" },
} as const satisfies Record<MissingHueArea, LightView>;

function viewOf(row: LightFacts, missingArea: MissingHueArea | null): LightView {
  const lacksIt = missingArea !== null && row.brand === LIGHT_BRAND.HUE && row.reason === LIGHT_REASON.NO_LIGHTS;
  return lacksIt ? WITHOUT_AREA[missingArea] : lightViewOf(row);
}

/** The parts of a row a `Light` is made of. */
export type LightFacts = Pick<LightRow, "id" | "brand" | "name" | "deviceName" | "address" | "on" | "state" | "reason" | "layout">;

/**
 * The rows as the pages read them. `missing` are the outputs the session lost through no choice of the
 * user's: nothing puts one back by itself, so a light that could be lit there has its switch off, one
 * press from joining.
 */
export function lightsOf(rows: readonly LightFacts[], missing: readonly HueRuntimeTarget[] = [], missingArea: MissingHueArea | null = null): Light[] {
  const ordinals = ordinalsOf(rows);
  return rows.map((row, at) => lightOf(row, ordinals[at] ?? null, missing, missingArea));
}

function lightOf(row: LightFacts, ordinal: number | null, missing: readonly HueRuntimeTarget[], missingArea: MissingHueArea | null): Light {
  const kind = kindOf(row.brand);
  const target = kind === "hue" ? "hue" : "usb";
  const view = viewOf(row, missingArea);
  return {
    id: row.id,
    kind,
    name: row.name,
    ordinal,
    state: row.state,
    reason: row.reason,
    word: view.word,
    tone: view.tone,
    on: row.on && !(view.tone === "rest" && missing.includes(target)),
    target,
    page: kind === "hue" ? "hue" : "strips",
    device: kind === "wled" ? row.address : kind === "usb" ? row.deviceName : null,
    leds: row.layout?.totalLeds ?? null,
  };
}

/** A connected strip nobody saved yet: its first layout saves it, and gives it an id. */
export const UNSAVED_STRIP_ID = "strip";

/** The saved strip this light is, which Devices and LED Setup open it by; `null` for one without, and for Hue. */
export function savedStripId(light: Pick<Light, "id" | "kind">): string | null {
  return light.kind === "hue" || light.id === UNSAVED_STRIP_ID ? null : light.id;
}

const KIND_NAME = {
  usb: "lights:light.strip",
  wled: "lights:light.wled",
  hue: "lights:light.hue",
} as const satisfies Record<LightKind, string>;

export function lightName({ name, kind, ordinal }: Pick<Light, "name" | "kind" | "ordinal">, t: TFunction): string {
  if (name !== null) return name;
  return ordinal === null ? t(KIND_NAME[kind]) : `${t(KIND_NAME[kind])} ${ordinal}`;
}

/** It gets light now, or would if it were chosen. */
export function canLight({ tone }: Pick<Light, "tone">): boolean {
  return tone === "lit" || tone === "rest";
}

/** A mode left on this light alone goes on: a Hue session being got back is still the mode's. */
function carriesTheMode(light: Light): boolean {
  return canLight(light) || (light.kind === "hue" && light.tone === "wait" && light.reason !== LIGHT_REASON.HELD);
}

export interface LightSwitch {
  checked: boolean;
  disabled: boolean;
}

/**
 * The switch of one light among all of them; `null` for one whose way on is its page. It says what the
 * user chose, also while the light is on its way, and the last one to carry a mode stays on: with the
 * strip unplugged, turning Hue off would leave nothing lit.
 */
export function lightSwitch(light: Light, lights: readonly Light[]): LightSwitch | null {
  const last = light.on && !lights.some((other) => other.on && other.target !== light.target && carriesTheMode(other));
  // A strip with no layout holds every mode back while it is chosen: its switch lets go of it.
  if (needsLeds(light)) return last ? null : { checked: light.on, disabled: false };
  if (light.tone === "fault") return null;
  // The switch is the output's: with the output on already, a press would leave this one as it is.
  const outOfReach = !light.on && light.state === LIGHT_STATE.OFF && lights.some((other) => other.on && other.target === light.target);
  return { checked: light.on, disabled: last || outOfReach };
}

/** The outputs after `light`'s switch is pressed, in the order the app lists them. */
export function targetsAfterToggle(light: Light, lights: readonly Light[], targets: readonly HueRuntimeTarget[]): HueRuntimeTarget[] {
  // One about to join is on and not among the outputs yet.
  const on = (target: HueRuntimeTarget) => targets.includes(target) || lights.some((other) => other.on && other.target === target);
  return OUTPUT_TARGETS.filter((target) => (target === light.target ? !light.on : on(target)));
}

/** A paired bridge that has no area to light: said on its own, with the way to one. */
export function isWithoutArea({ word }: Pick<Light, "word">): boolean {
  return word === WITHOUT_AREA.create.word || word === WITHOUT_AREA.choose.word;
}

/** With nothing to light, the one of the user's own lights to put right. */
export function lightToFix(lights: readonly Light[]): Light | null {
  const broken = lights.filter(({ tone }) => tone === "fault");
  return broken.find(({ on }) => on) ?? broken[0] ?? null;
}

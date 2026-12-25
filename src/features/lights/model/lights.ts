import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { LIGHT_BRAND, LIGHT_REASON, type LightReason, type LightRow, type LightState } from "@/shared/contracts/lights";

import { NOT_SET_UP, lightViewOf, needsLeds, type LightTone } from "./lightState";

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
  /** Its switch, and not out of the session through no choice of the user's. */
  on: boolean;
  /** A Hue that is off and has no area or no key yet: its switch alone would light nothing. */
  unfinished: boolean;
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

/** The parts of a row a `Light` is made of. */
export type LightFacts = Pick<LightRow, "id" | "brand" | "name" | "deviceName" | "address" | "on" | "state" | "reason" | "layout">;

/**
 * The rows as the pages read them. `missing` are the outputs the session lost through no choice of the
 * user's: nothing puts one back by itself, so a light that could be lit there has its switch off, one
 * press from joining. `hueConfigured`: a bridge is paired and an area chosen, which a row that is off
 * does not say.
 */
export function lightsOf(rows: readonly LightFacts[], missing: readonly HueRuntimeTarget[] = [], hueConfigured = true): Light[] {
  const ordinals = ordinalsOf(rows);
  return rows.map((row, at) => lightOf(row, ordinals[at] ?? null, missing, hueConfigured));
}

function lightOf(row: LightFacts, ordinal: number | null, missing: readonly HueRuntimeTarget[], hueConfigured: boolean): Light {
  const kind = kindOf(row.brand);
  const output = kind === "hue" ? "hue" : "usb";
  const view = lightViewOf(row);
  return {
    id: row.id,
    kind,
    name: row.name,
    ordinal,
    state: row.state,
    reason: row.reason,
    word: view.word,
    tone: view.tone,
    on: row.on && !(view.tone === "rest" && missing.includes(output)),
    unfinished: kind === "hue" && !row.on && !hueConfigured,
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

/** It gets light now, or would if it were switched on. */
export function canLight({ tone }: Pick<Light, "tone">): boolean {
  return tone === "lit" || tone === "rest";
}

/**
 * The switch of one light, as the user left it; `null` for one whose way on is its page. A light on its way
 * keeps it. A strip with no layout holds every mode back while it is on, so beside another light it has one
 * too: letting go of it is the way on.
 */
export function lightSwitch(light: Light, lights: readonly Light[]): boolean | null {
  // The switch is written by the light's id, and Rust knows none for this one.
  if (light.id === UNSAVED_STRIP_ID) return null;
  if (needsLeds(light)) return lights.length > 1 ? light.on : null;
  return light.tone === "fault" ? null : light.on;
}

/** The user has lights and every one of them is switched off: there is nothing to light, and nothing wrong. One
 *  whose setup is not finished is none yet. */
export function noneIsOn(lights: readonly Pick<Light, "on" | "unfinished">[]): boolean {
  return lights.some(({ unfinished }) => !unfinished) && !lights.some(({ on }) => on);
}

/** A strip or a WLED device that is on and still on its way. Hue is not asked here: its probe answers for it. */
export function isStripOnItsWay(lights: readonly Pick<Light, "kind" | "on" | "tone">[]): boolean {
  return lights.some(({ kind, on, tone }) => kind !== "hue" && on && tone === "wait");
}

export function isHueOn(lights: readonly Pick<Light, "kind" | "on">[]): boolean {
  return lights.some(({ kind, on }) => kind === "hue" && on);
}

/** With nothing to light, the one of the user's own lights to put right. A Hue whose setup is not finished says
 *  that here, in place of "Off". */
export function lightToFix(lights: readonly Light[]): Light | null {
  const broken = lights.filter(({ tone }) => tone === "fault");
  const fix = broken.find(({ on }) => on) ?? broken[0];
  if (fix) return fix;
  const unfinished = lights.find((light) => light.unfinished);
  return unfinished ? { ...unfinished, ...NOT_SET_UP } : null;
}

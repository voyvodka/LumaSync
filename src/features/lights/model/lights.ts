import type { TFunction } from "i18next";

import { readTape, saidLeds } from "@/features/strips/model/stripTape";
import type { TranslationKey } from "@/features/i18n/catalogue";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import type { MissingHueArea } from "@/features/hue/state/missingHueArea";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import lightBrands from "@/shared/contracts/lightBrands.json";
import type { Painted } from "@/shared/contracts/painting";
import { LIGHT_BRAND, LIGHT_REASON, type LightBrand, type LightBrandInfo, type LightReason, type LightRow, type LightState, type LightVariant } from "@/shared/contracts/lights";

import { NOT_SET_UP, isNotDriven, lightViewOf, type LightTone, type LightView } from "./lightState";

/** `brand`: any other, and one this build does not know. */
export type LightKind = "usb" | "wled" | "hue" | "brand";

/** One light the user has: a strip, a WLED device, a Hue area, a light of another brand. Every reader takes a list
 *  of any length. */
export interface Light {
  /** A strip's is its saved strip's; see `savedStripId`. */
  id: string;
  kind: LightKind;
  /** `null` where it has no device, or one this build does not know. */
  brand: LightBrand | null;
  /** The user's own name for it; without one it is named after its kind. */
  name: string | null;
  /** What one of another brand is called until then; `null` for the rest, and where nobody knows its brand. */
  called: string | null;
  /** 1, 2… among several of its kind; `null` for the only one. */
  ordinal: number | null;
  state: LightState;
  reason: LightReason | null;
  /** How it is, in the word every surface says. */
  word: TranslationKey;
  tone: LightTone;
  /** Its switch, and not out of the session through no choice of the user's. */
  on: boolean;
  /** What a Hue that is off lacks to light at all, an area or its key: its switch alone would light nothing. */
  unfinished: LightView | null;
  /** Its page on Devices. */
  page: DeviceCategory;
  /** What it is connected as: an address, the USB product the OS reported, or its maker. */
  device: string | null;
  /** How many LEDs are said to be on it, where it has a layout. */
  leds: number | null;
}

export function kindOf({ brand, reason }: Pick<LightRow, "brand" | "reason">): LightKind {
  switch (brand) {
    case LIGHT_BRAND.HUE:
      return "hue";
    case LIGHT_BRAND.WLED:
      return "wled";
    case LIGHT_BRAND.LUMASYNC:
    case LIGHT_BRAND.ADALIGHT:
      return "usb";
    // A layout that waits for its strip has none either.
    case null:
      return reason === LIGHT_REASON.NEWER_VERSION ? "brand" : "usb";
    default:
      return "brand";
  }
}

/** A strip with no device is a layout that waits for one: nothing to light, and nothing that is wrong. */
export function hasDevice({ reason }: Pick<LightRow, "reason">): boolean {
  return reason !== LIGHT_REASON.NO_DEVICE;
}

/** Which one of its kind each light is, in the order of the list, for a name without the user's; those of
 *  other brands by what they are called, which two drivers of one maker share. One with no device counts apart, since Lights leaves it out and Devices does not. */
export function ordinalsOf(rows: readonly Pick<LightRow, "brand" | "reason" | "device">[]): (number | null)[] {
  const kinds = rows.map((row) => {
    if (!hasDevice(row)) return null;
    const kind = kindOf(row);
    return calledOf(row) ?? kind;
  });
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
export type LightFacts = Pick<LightRow, "id" | "brand" | "name" | "deviceName" | "address" | "on" | "state" | "reason" | "layout" | "tape" | "device">;

/**
 * The rows as the pages read them. `missing` are the outputs the session lost through no choice of the
 * user's: nothing puts one back by itself, so a light that could be lit there has its switch off, one
 * press from joining. `missingArea` and `hueConfigured`, a bridge that is paired with an area chosen, are what
 * a row that is off does not say.
 */
export function lightsOf(
  rows: readonly LightFacts[],
  missing: readonly HueRuntimeTarget[] = [],
  missingArea: MissingHueArea | null = null,
  hueConfigured = true,
): Light[] {
  const ordinals = ordinalsOf(rows);
  return rows.map((row, at) => {
    const view = viewOf(row, missingArea);
    const lacks = missingArea !== null ? WITHOUT_AREA[missingArea] : hueConfigured ? null : NOT_SET_UP;
    return lightOf(row, view, ordinals[at] ?? null, missing, lacks);
  });
}

function lightOf(
  row: LightFacts,
  view: LightView,
  ordinal: number | null,
  missing: readonly HueRuntimeTarget[],
  hueLacks: LightView | null,
): Light {
  const kind = kindOf(row);
  // No output names one of another brand, and `usb` is missing from the first mode on where there is no strip.
  const output = kind === "hue" ? "hue" : kind === "brand" ? null : "usb";
  return {
    id: row.id,
    kind,
    brand: row.brand,
    name: row.name,
    called: calledOf(row),
    ordinal,
    state: row.state,
    reason: row.reason,
    word: view.word,
    tone: view.tone,
    on: row.on && !(view.tone === "rest" && output !== null && missing.includes(output)),
    unfinished: kind === "hue" && !row.on ? hueLacks : null,
    page: kind === "hue" ? "hue" : "strips",
    device: deviceOf(row, kind),
    leds: row.layout ? saidLeds(row.layout.totalLeds, readTape(row.tape)) : null,
  };
}

/** What stands beside its name. A light of another brand that has a name of its own is told by its maker, one that is
 *  called by its maker by what it calls itself. */
function deviceOf(row: LightFacts, kind: LightKind): string | null {
  if (kind === "hue") return null;
  if (kind === "usb") return row.deviceName;
  if (kind === "wled" || row.brand === null || isNotDriven(row)) return row.address;
  const maker = makerName(row.brand, row.device?.settings.variant);
  return row.name === null && calledOf(row) === maker ? row.deviceName : maker;
}

/** One LED Setup lays out. */
export const isStrip = ({ kind }: Pick<Light, "kind">): boolean => kind === "usb" || kind === "wled";

/** What Devices and LED Setup open this light by; `null` for Hue. */
export function savedStripId(light: Pick<Light, "id" | "kind">): string | null {
  return light.kind === "hue" ? null : light.id;
}

const KIND_NAME = {
  usb: "lights:light.strip",
  wled: "lights:light.wled",
  hue: "lights:light.hue",
} as const satisfies Record<Exclude<LightKind, "brand">, string>;

/** Windows' name for lights of any maker, which say themselves what they are. */
export const isOfAnyMaker = (brand: LightBrand): boolean => brand === "lamp_array";

/** Whose it is: a brand, or what the user said it runs. */
export function makerName(brand: LightBrand, variant?: LightVariant | null): string {
  const { label, variants }: Pick<LightBrandInfo, "label" | "variants"> = lightBrands[brand];
  return (variant && variants?.[variant]) || label;
}

/** What a light of another brand is called before the user names it, which Rust says for all of them. */
export function calledOf(row: Pick<LightRow, "brand" | "reason" | "device">): string | null {
  if (kindOf(row) !== "brand" || row.brand === null) return null;
  return row.device?.called ?? makerName(row.brand);
}

export function lightName({ name, kind, called, ordinal }: Pick<Light, "name" | "kind" | "called" | "ordinal">, t: TFunction): string {
  if (name !== null) return name;
  const own = kind === "brand" ? (called ?? t("lights:light.other")) : t(KIND_NAME[kind]);
  return ordinal === null ? own : `${own} ${ordinal}`;
}

/** Something is wrong that the user can wait for or put right. One this build does not drive is so for good. */
export function isInTrouble(light: Pick<Light, "tone" | "reason">): boolean {
  return light.tone === "fault" && !isNotDriven(light);
}

/** It gets light now, or would if it were switched on. */
export function canLight({ tone }: Pick<Light, "tone">): boolean {
  return tone === "lit" || tone === "rest";
}

/** The switch of one light, as the user left it; `null` for one whose way on is its page. A light on its way
 *  keeps it. */
export function lightSwitch(light: Pick<Light, "tone" | "on">): boolean | null {
  return light.tone === "fault" ? null : light.on;
}

/** The user has lights and every one of them is switched off: there is nothing to light, and nothing wrong. One
 *  whose setup is not finished is none yet, and one that is in trouble without being on is not driven here: it has
 *  no switch. */
export function noneIsOn(lights: readonly Pick<Light, "on" | "tone" | "unfinished">[]): boolean {
  return lights.some(({ tone, unfinished }) => unfinished === null && tone !== "fault") && !lights.some(({ on }) => on);
}

/** There is a light this build could light, whatever is wrong with it now. */
export function hasOwnLight(lights: readonly Pick<Light, "reason">[]): boolean {
  return lights.some((light) => !isNotDriven(light));
}

/** A strip or a WLED device that is on and still on its way. Hue is not asked here: its probe answers for it. */
export function isStripOnItsWay(lights: readonly Pick<Light, "kind" | "on" | "tone">[]): boolean {
  return lights.some(({ kind, on, tone }) => kind !== "hue" && on && tone === "wait");
}

export function isHueOn(lights: readonly Pick<Light, "kind" | "on">[]): boolean {
  return lights.some(({ kind, on }) => kind === "hue" && on);
}

/** A paired bridge that has no area to light: said on its own, with the way to one. */
export function isWithoutArea({ word }: Pick<Light, "word">): boolean {
  return word === WITHOUT_AREA.create.word || word === WITHOUT_AREA.choose.word;
}

/** With nothing to light, the one of the user's own lights to put right. A Hue whose setup is not finished says
 *  what it lacks here, in place of "Off". A brand this build does not drive cannot be put right, and an update for
 *  one a later build added comes last. */
export function lightToFix(lights: readonly Light[]): Light | null {
  const broken = lights.filter(({ tone, reason }) => tone === "fault" && reason !== LIGHT_REASON.NOT_OFFERED);
  const fix = broken.find(({ on }) => on);
  if (fix) return fix;
  const hue = lights.find(({ unfinished }) => unfinished !== null);
  return hue ? { ...hue, ...hue.unfinished } : (broken[0] ?? null);
}

/** How many of these lights have a colour of their own. `lamps` are the keys of those in the area on show: one that left
 *  it keeps its colour and is not there. */
export function paintedCount(painted: Painted | null | undefined, lights: readonly Pick<Light, "id">[], lamps: ReadonlySet<string>): number {
  return Object.keys(painted ?? {}).filter((key) => lamps.has(key) || lights.some(({ id }) => id === key)).length;
}

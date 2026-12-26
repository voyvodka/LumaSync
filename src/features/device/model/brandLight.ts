import type { TranslationKey } from "@/features/i18n/catalogue";
import { makerName } from "@/features/lights/model/lights";
import { LIGHT_VIEW, isLetGo, isThere, lightViewOf } from "@/features/lights/model/lightState";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_COUNT_FROM, LIGHT_REASON, LIGHT_STATE, type LightBrand, type LightBrandInfo, type LightRow } from "@/shared/contracts/lights";

import type { StripTone } from "./stripState";

/** The one thing to do about a light of another brand; `null` where there is nothing, or its switch is all. */
export type BrandAction = "blink" | "retry" | "take" | "pair" | "permit" | null;

export interface BrandView {
  word: TranslationKey;
  tone: StripTone;
  action: BrandAction;
}

const BUSY: BrandView = { word: LIGHT_VIEW.connecting.word, tone: "busy", action: null };
/** What is wrong and is put right by something else than another try. */
const ACTIONS: Partial<Record<NonNullable<LightRow["reason"]>, BrandAction>> = {
  [LIGHT_REASON.NEEDS_PAIRING]: "pair",
  [LIGHT_REASON.PRESS_BUTTON]: "pair",
  [LIGHT_REASON.ALLOW_LOCAL_CONTROL]: "permit",
  [LIGHT_REASON.ALLOW_IN_FIREWALL]: "permit",
  [LIGHT_REASON.UNSUPPORTED]: null,
};

export const infoOf = (brand: LightBrand): LightBrandInfo => (lightBrands as Record<LightBrand, unknown>)[brand] as LightBrandInfo;

/** How its own page says it: the word every surface has, and what to do about it. */
export function brandViewOf(light: LightRow, trying: boolean): BrandView {
  if (trying || light.state === LIGHT_STATE.OPENING) return BUSY;
  // Its place has a row of its own here.
  const { word } = lightViewOf({ ...light, device: null });
  if (isLetGo(light)) return { word, tone: "idle", action: "retry" };
  if (light.state === LIGHT_STATE.OFF) return { word, tone: "idle", action: null };
  if (light.state === LIGHT_STATE.TAKEN) return { word, tone: "warn", action: "take" };
  if (light.state === LIGHT_STATE.UNPLUGGED) return { word, tone: "idle", action: null };
  // With nothing running, the last try's trouble is all that is known of it.
  if (isThere(light) && (light.reason === null || light.reason === LIGHT_REASON.SET_ZONE_COUNT)) return { word, tone: "live", action: "blink" };
  const action = light.reason === null ? undefined : ACTIONS[light.reason];
  return { word: light.state === LIGHT_STATE.READY ? lightViewOf({ ...light, state: LIGHT_STATE.BLOCKED }).word : word, tone: "warn", action: action === undefined ? "retry" : action };
}

/** Its maker, and what the device calls itself, in one line. */
export function deviceLine({ brand, deviceName, device }: Pick<LightRow, "deviceName" | "device"> & { brand: LightBrand }): string {
  const label = makerName(brand, device?.settings.variant);
  const own = deviceName ?? (brand === "govee" ? device?.model : null) ?? null;
  if (own === null || own.toLowerCase() === label.toLowerCase()) return label;
  return own.toLowerCase().startsWith(label.toLowerCase()) ? own : `${label} · ${own}`;
}

/** The numbers it has not told by itself, and the user may set. One that says them is believed. */
export function countAsked(light: LightRow): { choices: readonly number[]; isDue: boolean } | null {
  const { brand, device } = light;
  if (brand === null || device === null || !infoOf(brand).asks.includes("zones") || device.countFrom === LIGHT_COUNT_FROM.DEVICE) return null;
  // A table of models knows the rest, until the light shows otherwise.
  const isDue = device.hint === LIGHT_REASON.SET_ZONE_COUNT || light.reason === LIGHT_REASON.SET_ZONE_COUNT;
  if (device.countFrom === LIGHT_COUNT_FROM.TABLE && !isDue) return null;
  return { choices: device.counts, isDue };
}

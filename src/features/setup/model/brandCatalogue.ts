import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { LIGHT_BRAND, type LightBrand, type LightBrandInfo, type LightBrandOffer } from "@/shared/contracts/lights";

import type { FoundRow } from "./foundRows";

/** What a tile stands for: a brand, or any strip on a USB cable, whose two framings nobody knows by name. */
export type BrandTile = LightBrand | "usb";

/** What the app has always taken, whatever else is offered. */
const ALWAYS: readonly BrandTile[] = ["usb", LIGHT_BRAND.HUE, LIGHT_BRAND.WLED];
/** What most people have comes first. The rest is behind a press, or the page would be a wall of names. */
const FIRST: readonly BrandTile[] = ["usb", "hue", "wled", "govee", "nanoleaf", "wiz", "twinkly", "yeelight"];
const REST: readonly BrandTile[] = ["nanoleaf_usb", "skydimo", "beelight", "lamp_array", "openrgb", "asus", "gigabyte", "ddp", "sp616e", "awa", "sacn", "tpm2"];
const OWN: readonly LightBrand[] = [LIGHT_BRAND.LUMASYNC, LIGHT_BRAND.ADALIGHT, LIGHT_BRAND.HUE, LIGHT_BRAND.WLED];

export const infoOf = (brand: LightBrand): LightBrandInfo => (lightBrands as Record<LightBrand, unknown>)[brand] as LightBrandInfo;

export const isOtherBrand = (brand: LightBrand): boolean => !OWN.includes(brand);

/** The brands this build adds and this computer reaches, beside what the app has always taken. */
export function offeredBrands(offers: readonly LightBrandOffer[]): LightBrand[] {
  return offers.filter(({ brand, offered, reachable }) => offered && reachable && isOtherBrand(brand)).map(({ brand }) => brand);
}

/** Protocols are called by the firmwares people run them with. */
export function tileName(tile: BrandTile, t: TFunction): string {
  if (tile === "usb") return t("setup:brands.usb");
  const { label, variants } = infoOf(tile);
  return variants ? Object.values(variants).join(", ") : label;
}

export interface BrandTileList {
  first: readonly BrandTile[];
  rest: readonly BrandTile[];
}

export const NO_TILES: BrandTileList = { first: [], rest: [] };

/** Every tile there is. None while no other brand is offered: there would be nothing to choose. */
export function tilesFor(offered: readonly LightBrand[]): BrandTileList {
  if (offered.length === 0) return NO_TILES;
  const all = [...ALWAYS, ...offered];
  const first = FIRST.filter((tile) => all.includes(tile));
  const later = REST.filter((tile) => all.includes(tile));
  return { first, rest: [...later, ...all.filter((tile) => !first.includes(tile) && !later.includes(tile))] };
}

export function isOfTile(row: FoundRow, tile: BrandTile): boolean {
  if (row.kind === "bridge") return tile === LIGHT_BRAND.HUE;
  // A board only another kit can be on is no strip's: that page offers it as one nobody knows.
  return row.found.brands.includes(tile === "usb" ? LIGHT_BRAND.LUMASYNC : tile);
}

/** What the picture of a step shows. */
export type StepPicture = "phone" | "setting" | "button" | "program" | "cable" | "plug" | "computer" | "chip" | "count";

export interface BrandWish {
  picture: StepPicture;
  says: TranslationKey;
  why: TranslationKey | null;
  /** Once a look found none: why, in a sentence. */
  late: TranslationKey;
  /** One look at this computer settles it. */
  isLocal?: true;
  /** What the user has to do for it stands beside the reason. */
  staysSaid?: true;
  /** Another brand can have it. */
  through?: LightBrand;
}

const ON_NETWORK: BrandWish = { picture: "plug", says: "setup:wish.power", why: "setup:missing.sameNetwork", late: "setup:wish.powerLate" };
const ON_CABLE: BrandWish = { picture: "cable", says: "setup:missing.usb.title", why: null, late: "setup:wish.cable", isLocal: true };
const IN_COMPUTER: BrandWish = { picture: "computer", says: "setup:wish.computer", why: null, late: "setup:wish.computerLate", isLocal: true };

/** Where a brand asks for more than its cable or its plug. */
const WISHES: Partial<Record<BrandTile, BrandWish>> = {
  govee: { picture: "phone", says: "setup:wish.lanControl", why: "setup:wish.inGovee", late: "setup:wish.settingLate", staysSaid: true },
  yeelight: { picture: "phone", says: "setup:wish.lanControl", why: "setup:wish.inYeelight", late: "setup:wish.settingLate", staysSaid: true },
  openrgb: { picture: "program", says: "setup:wish.openrgb", why: "setup:wish.openrgbTab", late: "setup:wish.openrgbLate", isLocal: true, staysSaid: true },
  asus: { ...IN_COMPUTER, late: "setup:wish.asus", through: "openrgb" },
  gigabyte: { ...IN_COMPUTER, late: "setup:wish.gigabyte", through: "openrgb" },
  lamp_array: { ...IN_COMPUTER, late: "setup:wish.dynamic" },
  sp616e: { ...ON_CABLE, why: "setup:wish.sp616e", staysSaid: true },
  hue: { ...ON_NETWORK, says: "setup:missing.hue" },
  wled: { ...ON_NETWORK, says: "setup:missing.wled" },
};

/** What a brand wants before it shows up, for the page that waits for it. */
export function wishOf(tile: BrandTile): BrandWish {
  const own = WISHES[tile];
  if (own) return own;
  if (tile === "usb") return ON_CABLE;
  return { network: ON_NETWORK, usb: ON_CABLE, computer: IN_COMPUTER }[infoOf(tile).by];
}

/** What to switch on in the maker's app, for a light that was found and lets nobody in. */
export function permitWishOf(brand: LightBrand): Pick<BrandWish, "picture" | "says" | "why"> {
  const own = WISHES[brand];
  if (own?.picture === "phone") return own;
  return { picture: "setting", says: "setup:wish.permit", why: brand === "wiz" ? "setup:wish.inWiz" : "setup:wish.inApp" };
}

/** The one page of this computer that has to let a light in. */
export const FIREWALL_WISH: Pick<BrandWish, "picture" | "says" | "why"> = { picture: "computer", says: "setup:wish.firewall", why: "setup:wish.inFirewall" };

/** It never says that it is there, so the user says where it is. */
export const isTyped = (tile: BrandTile): tile is LightBrand => tile !== "usb" && infoOf(tile).way === "address";
export const takesAddress = (tile: BrandTile): boolean => tile !== "usb" && infoOf(tile).byAddress;

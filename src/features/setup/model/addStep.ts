import type { HueBridgeSummary } from "@/shared/contracts/hue";
import { FIND_LIGHT_STATUS, type LightBrand, type LightId, type LightSettings } from "@/shared/contracts/lights";

import type { BrandTile } from "./brandCatalogue";

/** The user's word for a device that several brands share, or that cannot say something of itself. */
export interface Said {
  brand?: LightBrand;
  settings?: LightSettings;
}

/** What runs on a board the user built. ESPHome takes the older of two ways to send it a picture. */
export type Firmware = "esphome" | "tasmota" | "other";

/** What was typed of a light, kept for another try. */
export interface TypedLight {
  address: string;
  zones: string;
  universe: string;
  firmware: Firmware;
}

export const NOTHING_TYPED: TypedLight = { address: "", zones: "", universe: "1", firmware: "esphome" };

/** Where the page that adds a light stands. */
export type Step =
  | { at: "list" | "rooms" | "lit" }
  | { at: "notInList"; since: readonly string[] }
  | { at: "bridge"; bridge: HueBridgeSummary }
  /** Every brand, or the ones a found device can be of. */
  | { at: "brands"; of: { foundId: string; tiles: readonly BrandTile[] } | null }
  /** What a brand wants before it shows up. */
  | { at: "brand"; tile: BrandTile; since: readonly string[] }
  | { at: "pair"; foundId: string; name: string; said?: Said }
  /** Its maker's app has to let us in first. */
  | { at: "permit"; foundId: string; name: string; brand: LightBrand; said?: Said }
  /** The lights of one device that has several, by their `foundId`. */
  | { at: "parts"; parts: readonly string[] }
  | DetailsStep
  | SeenStep;

export interface DetailsStep {
  at: "details";
  brand: LightBrand;
  /** One that was found, and lacks `lacks` alone. */
  foundId: string | null;
  lacks: "zones" | "universe" | null;
  typed: TypedLight;
  /** The last try lit nothing. */
  isDark: boolean;
}

export interface SeenStep {
  at: "seen";
  id: LightId;
  brand: LightBrand;
  /** Where the user said what it cannot, which a No goes back to. */
  from: DetailsStep | null;
}

export const LIST: Step = { at: "list" };
/** The steps a search goes on beside. */
export const SEARCHES: readonly Step["at"][] = ["list", "notInList", "brands", "brand", "pair", "permit", "parts", "details", "seen"];
/** The steps the page is not taken from under. */
export const HELD: readonly Step["at"][] = ["bridge", "rooms", "lit", "pair", "seen"];
/** No light is at a typed address. */
export const NOBODY: readonly string[] = [FIND_LIGHT_STATUS.NO_ANSWER, FIND_LIGHT_STATUS.OTHER_DEVICE];

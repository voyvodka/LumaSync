// The lights as View lists them: those the room draws, a strip behind the screen once, and those with no place in it.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { lightName, type Light } from "@/features/lights/model/lights";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import lightBrands from "@/shared/contracts/lightBrands.json";
import { HUE_LIGHT_ID, LIGHT_REASON, type LightId } from "@/shared/contracts/lights";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";

import { awayWordOf, type LightNow, NO_LIGHT } from "../state/useUsbStripStatus";
import type { ViewLight } from "./viewLights";

/** From this many on the list has a search field, and its groups their heads. */
export const LONG_LIST = 9;

/** `others`: the lamps of other brands. */
export type LightGroupId = "hue" | "others" | "strips" | "apart";

export interface ListedLight {
  /** The room's object id, or one of its own (`unplacedId`). */
  id: string;
  /** As the room and the card know it; made up for one with no place there. */
  light: ViewLight;
  /** Whose switch it has: a Hue lamp's is all of Hue. `null` for a drawing of none. */
  lightId: LightId | null;
  /** What its own colour is kept under: the light, or the Hue lamp. `null` for one that can have none. */
  paintKey: string | null;
  group: LightGroupId;
  look: LampFamily;
  now: LightNow;
  /** What it says while it cannot be lit. */
  word: TranslationKey | null;
}

export interface LightListSources {
  lights: readonly ViewLight[];
  strips: readonly UsbStripPlacement[];
  stripStatus: (strip: UsbStripPlacement) => LightNow;
  hueNow: LightNow;
  /** Every light the user has; empty until they are read. */
  owned: readonly Light[];
  nowOf: (id: LightId) => LightNow;
  lookOf: (id: LightId) => LampFamily | null;
}

export const unplacedId = (light: LightId): string => `light-${light}`;

const UNKNOWN = { zone: null, family: null, lightCount: null, lightIds: [], ghost: false, unread: false, unmatched: false, stripId: null, zones: 1, paintKey: null };

export function listLights({ lights, strips, stripStatus, hueNow, owned, nowOf, lookOf }: LightListSources, t: TFunction): ListedLight[] {
  const placed = new Set<LightId | null>();
  const inRoom = lights.flatMap((light): ListedLight[] => {
    if (light.kind === "hue") {
      const word = light.ghost ? "roomMap:inspector.hueGhostShort" : awayWordOf(hueNow);
      return [{ id: light.id, light, lightId: hueNow.id && HUE_LIGHT_ID, paintKey: light.paintKey, group: "hue", look: light.family ?? "bulb", now: hueNow, word }];
    }
    if (light.kind === "lamp") {
      const own = owned.find(({ id }) => id === light.lightId);
      if (!own) return [{ id: light.id, light, lightId: null, paintKey: null, group: "others", look: light.family ?? "bulb", now: NO_LIGHT, word: awayWordOf(NO_LIGHT) }];
      const now = nowOf(own.id);
      placed.add(own.id);
      return [{ id: light.id, light, lightId: own.id, paintKey: own.id, group: "others", look: light.family ?? "bulb", now, word: awayWordOf(now) }];
    }
    const strip = light.kind === "usb" ? strips.find(({ stripId }) => stripId === light.stripId) : undefined;
    if (!strip) return [];
    const now = stripStatus(strip);
    placed.add(now.id);
    // One drawn for no light glows with the rest, and nothing is wrong with it.
    const word = now.status === "unlinked" ? null : awayWordOf(now);
    return [{ id: light.id, light, lightId: now.id, paintKey: now.id, group: "strips", look: "lightstrip", now, word }];
  });
  const apart = owned
    .filter(({ id, kind, reason }) => kind !== "hue" && reason !== LIGHT_REASON.NO_DEVICE && !placed.has(id))
    .map((own): ListedLight => {
      const [id, now] = [unplacedId(own.id), nowOf(own.id)];
      return { id, light: { ...UNKNOWN, id, kind: "usb", name: lightName(own, t) }, lightId: own.id, paintKey: own.id, group: "apart", look: lookOf(own.id) ?? "deskDevice", now, word: awayWordOf(now) };
    });
  return [...inRoom, ...apart];
}

export interface LightGroup {
  id: LightGroupId;
  label: string;
  lights: readonly ListedLight[];
}

/** What has no place in the room comes last, whatever it is. */
export function groupLights(listed: readonly ListedLight[], t: TFunction): LightGroup[] {
  const heads = { hue: lightBrands.hue.label, others: t("roomMap:view.list.others"), strips: t("roomMap:view.list.strips"), apart: t("roomMap:view.list.unplaced") };
  return (["hue", "others", "strips", "apart"] as const)
    .map((id) => ({ id, label: heads[id], lights: listed.filter(({ group }) => group === id) }))
    .filter(({ lights }) => lights.length > 0);
}

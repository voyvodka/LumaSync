// What is picked on the walls: the windows, for their curtains.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type RoomMapConfig, type RoomStructure, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { numberedNames } from "./numberedNames";
import { anchorWallItem } from "./roomStructures";
import { editStructure, type StructuresPatch } from "./storedStructures";

export type WallItem = WindowStructure;

const LABEL = { window: "roomMap:wallItem.window" } as const satisfies Record<WallItem["kind"], TranslationKey>;

export function wallItems(config: StructuresPatch): WallItem[] {
  return resolveRoomStructures(config).filter((s): s is WallItem => s.kind === STRUCTURE_KINDS.WINDOW);
}

export function findWallItem<K extends WallItem["kind"]>(config: StructuresPatch, structureId: string, kind: K): Extract<WallItem, { kind: K }> | null {
  return wallItems(config).find((s): s is Extract<WallItem, { kind: K }> => s.id === structureId && s.kind === kind) ?? null;
}

export function updateWallItem(config: StructuresPatch, item: WallItem, patch: Partial<WallItem>): StructuresPatch | null {
  return editStructure(config, item.id, item.kind, (stored) => ({ ...stored, ...patch }) as RoomStructure);
}

export function wallItemNames(config: StructuresPatch, t: TFunction): Map<string, string> {
  return numberedNames(wallItems(config), (item) => item.label || t(LABEL[item.kind]));
}

/** The window whose glass a point on the walls' line is in: there the wall under it has the press. */
export function windowAt(config: Pick<RoomMapConfig, "structures" | "dimensions" | "footprint">, x: number, y: number): WindowStructure | null {
  for (const item of wallItems(config)) {
    const on = item.kind === STRUCTURE_KINDS.WINDOW ? anchorWallItem(item, config) : null;
    if (!on) continue;
    const [along, across] = on.alongX ? [x, y] : [y, x];
    if (Math.abs(across - on.at) < 0.01 && Math.abs(along - on.centre) <= on.width / 2) return item;
  }
  return null;
}

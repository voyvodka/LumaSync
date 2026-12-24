// What is picked on the walls: the windows, for their curtains, and pictures.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type PictureStructure, type RoomMapConfig, type RoomStructure, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { numberedNames } from "./numberedNames";
import { pictureObjectId, windowObjectId } from "./objectId";
import { anchorWallItem } from "./roomStructures";
import { editStructure, type StructuresPatch } from "./storedStructures";

export type WallItem = WindowStructure | PictureStructure;

const LABEL = { window: "roomMap:wallItem.window", picture: "roomMap:wallItem.picture" } as const satisfies Record<WallItem["kind"], TranslationKey>;

export const wallItemObjectId = (item: WallItem): string => (item.kind === STRUCTURE_KINDS.WINDOW ? windowObjectId(item.id) : pictureObjectId(item.id));

export function wallItems(config: StructuresPatch): WallItem[] {
  return resolveRoomStructures(config).filter((s): s is WallItem => s.kind === STRUCTURE_KINDS.WINDOW || s.kind === STRUCTURE_KINDS.PICTURE);
}

export function findWallItem<K extends WallItem["kind"]>(config: StructuresPatch, structureId: string, kind: K): Extract<WallItem, { kind: K }> | null {
  return wallItems(config).find((s): s is Extract<WallItem, { kind: K }> => s.id === structureId && s.kind === kind) ?? null;
}

export type WallItemPatch = Partial<WindowStructure> | Partial<PictureStructure>;

export function updateWallItem(config: StructuresPatch, item: WallItem, patch: WallItemPatch): StructuresPatch | null {
  return editStructure(config, item.id, item.kind, (stored) => ({ ...stored, ...patch }) as RoomStructure);
}

export function wallItemNames(config: StructuresPatch, t: TFunction): Map<string, string> {
  return numberedNames(wallItems(config), (item) => item.label || t(LABEL[item.kind]));
}

/** As high as the 3D room's walls stand at the most: a picture's top goes no higher. */
export const picturesUpTo = (roomHeight: number): number => roomHeight * 0.82;

/** A picture's `bottomMeters` with its middle at `middle`, on the wall. */
export const pictureBottom = ({ heightMeters }: Pick<PictureStructure, "heightMeters">, middle: number, roomHeight: number): number =>
  Math.round(Math.max(Math.min(middle - heightMeters / 2, picturesUpTo(roomHeight) - heightMeters), 0) * 100) / 100;

export type NewPicture = Omit<PictureStructure, "id">;

type Walls = Pick<RoomMapConfig, "structures" | "dimensions" | "footprint">;

/** Hung with its middle on the wall nearest the point. */
export function movePicture(config: Walls, item: PictureStructure, x: number, y: number, patch: Partial<PictureStructure> = {}): StructuresPatch | null {
  const on = anchorWallItem({ x, y, width: item.width }, config);
  if (!on) return null;
  const centre = Math.round(on.centre * 100) / 100;
  return updateWallItem(config, item, { x: on.alongX ? centre : on.at, y: on.alongX ? on.at : centre, ...patch });
}

/** The window whose glass a point on the walls' line is in: there the wall under it has the press. */
export function windowAt(config: Walls, x: number, y: number): WindowStructure | null {
  for (const item of wallItems(config)) {
    if (item.kind !== STRUCTURE_KINDS.WINDOW) continue;
    const on = anchorWallItem(item, config);
    if (!on) continue;
    const [along, across] = on.alongX ? [x, y] : [y, x];
    if (Math.abs(across - on.at) < 0.01 && Math.abs(along - on.centre) <= on.width / 2) return item;
  }
  return null;
}

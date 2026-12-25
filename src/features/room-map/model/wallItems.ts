// What is picked and moved on the walls: windows, doors and pictures.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type DoorStructure, type PictureStructure, resolveRoomFootprint, type RoomCorner, type RoomStructure, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { numberedNames } from "./numberedNames";
import { doorObjectId, parseObjectId, pictureObjectId, windowObjectId } from "./objectId";
import { type Opening, openingOn, wallOf, type Walls } from "./openings";
import { anchorWallItem, rightOn, type WallAnchor } from "./roomStructures";
import { editStructure, type StructuresPatch } from "./storedStructures";

export type WallItem = WindowStructure | DoorStructure | PictureStructure;

export const WALL_ITEM_LABEL = { window: "roomMap:wallItem.window", door: "roomMap:wallItem.door", picture: "roomMap:wallItem.picture" } as const satisfies Record<WallItem["kind"], TranslationKey>;

const OBJECT_ID = { window: windowObjectId, door: doorObjectId, picture: pictureObjectId } satisfies Record<WallItem["kind"], (structureId: string) => string>;
export const wallItemObjectId = (item: WallItem): string => OBJECT_ID[item.kind](item.id);

export function wallItems(config: StructuresPatch): WallItem[] {
  return resolveRoomStructures(config).filter((s): s is WallItem => s.kind in OBJECT_ID);
}

export function findWallItem<K extends WallItem["kind"]>(config: StructuresPatch, structureId: string, kind: K): Extract<WallItem, { kind: K }> | null {
  return wallItems(config).find((s): s is Extract<WallItem, { kind: K }> => s.id === structureId && s.kind === kind) ?? null;
}

export type WallItemPatch = Partial<WindowStructure> | Partial<DoorStructure> | Partial<PictureStructure>;

export function updateWallItem(config: StructuresPatch, item: WallItem, patch: WallItemPatch): StructuresPatch | null {
  return editStructure(config, item.id, item.kind, (stored) => ({ ...stored, ...patch }) as RoomStructure);
}

export function wallItemNames(config: StructuresPatch, t: TFunction): Map<string, string> {
  return numberedNames(wallItems(config), (item) => item.label || t(WALL_ITEM_LABEL[item.kind]));
}

/** As high as the 3D room's walls stand at the most: a picture's top goes no higher. */
export const picturesUpTo = (roomHeight: number): number => roomHeight * 0.82;

/** A picture's `bottomMeters` with its middle at `middle`, on the wall. */
export const pictureBottom = ({ heightMeters }: Pick<PictureStructure, "heightMeters">, middle: number, roomHeight: number): number =>
  Math.round(Math.max(Math.min(middle - heightMeters / 2, picturesUpTo(roomHeight) - heightMeters), 0) * 100) / 100;

type New<T> = T extends unknown ? Omit<T, "id"> : never;
export type NewWallItem = New<WallItem>;
export type NewPicture = New<PictureStructure>;

export function wallItemOf(config: StructuresPatch, objectId: string): WallItem | null {
  const ref = parseObjectId(objectId);
  return ref && "structureId" in ref && ref.kind !== "decor" ? findWallItem(config, ref.structureId, ref.kind) : null;
}

const isOpening = (item: WallItem): item is Opening => item.kind !== STRUCTURE_KINDS.PICTURE;

/** On wall `edge`, its middle as near `along` as it can lie there: a window or a door beside the next one, a picture over
 *  whatever hangs there. */
function spotOn(config: Walls, item: WallItem, edge: number, along: number): WallAnchor | null {
  if (isOpening(item)) return openingOn(config, item, edge, along);
  const wall = wallOf(config, edge);
  if (!wall) return null;
  const width = Math.min(item.width, wall.hi - wall.lo);
  return { ...wall, width, centre: Math.min(Math.max(along, wall.lo + width / 2), wall.hi - width / 2) };
}

/** Where what is on a wall was gripped: how far to the right of its middle, as seen from the room, and how far off the
 *  wall's face. */
export interface WallGrip {
  right: number;
  off: RoomCorner;
}
const BY_ITS_MIDDLE: WallGrip = { right: 0, off: { x: 0, y: 0 } };

export function gripOn(on: WallAnchor, hand: RoomCorner): WallGrip {
  const [along, off] = on.alongX ? [hand.x, { x: 0, y: hand.y - on.at }] : [hand.y, { x: hand.x - on.at, y: 0 }];
  return { right: (along - on.centre) * rightOn(on), off };
}

/** Where `item` lands taken to a point: on the wall nearest the hand, whatever its middle is nearest, and along that by
 *  where it was gripped. A window or a door goes back where that wall has no room for it. */
export function wallSpot(config: Walls, item: WallItem, x: number, y: number, { right, off }: WallGrip = BY_ITS_MIDDLE): WallAnchor | null {
  const on = anchorWallItem({ x: x - off.x, y: y - off.y, width: item.width }, config);
  return on && (spotOn(config, item, on.edge, (on.alongX ? x : y) - right * rightOn(on)) ?? anchorWallItem(item, config));
}

/** The point it is stored at there. */
export function pointOn(on: Pick<WallAnchor, "alongX" | "at" | "centre">): RoomCorner {
  const centre = Math.round(on.centre * 100) / 100;
  return on.alongX ? { x: centre, y: on.at } : { x: on.at, y: centre };
}

/** Hung with its middle on the wall nearest the point. */
export function moveWallItem(config: Walls, item: WallItem, x: number, y: number, patch: WallItemPatch = {}): StructuresPatch | null {
  const on = wallSpot(config, item, x, y);
  return on && updateWallItem(config, item, { ...pointOn(on), ...patch });
}

/** This near the end of its wall an arrow takes it round the corner. */
const AT_END = 0.1;

/** Stepped along its wall; at the end of it, by the arrow that points along the next one, round the corner onto that. */
export function nudgeWallItem(config: Walls, item: WallItem, dx: number, dy: number): StructuresPatch | null {
  const on = anchorWallItem(item, config);
  if (!on) return null;
  const [along, across] = on.alongX ? [dx, dy] : [dy, dx];
  const put = (spot: WallAnchor | null) => spot && updateWallItem(config, item, pointOn(spot));
  if (along !== 0) return put(spotOn(config, item, on.edge, on.centre + along));
  const corners = resolveRoomFootprint(config);
  const n = corners.length;
  const axis = on.alongX ? "x" : "y";
  const next = [on.edge, (on.edge + 1) % n]
    .map((corner, i) => {
      // Past corner `edge` lies the wall before this one, past the other the wall after it.
      const [edge, far] = i === 0 ? [(on.edge + n - 1) % n, (corner + n - 1) % n] : [corner, (corner + 1) % n];
      const [from, to] = [corners[corner]!, corners[far]!];
      return { edge, from: on.alongX ? from.y : from.x, way: on.alongX ? to.y - from.y : to.x - from.x, off: Math.abs(from[axis] - on.centre) - on.width / 2 };
    })
    .filter(({ way, off }) => way * across > 0 && off <= AT_END + 1e-6)
    .sort((a, b) => a.off - b.off)[0];
  return next ? put(spotOn(config, item, next.edge, next.from)) : null;
}

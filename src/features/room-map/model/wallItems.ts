// What is picked and moved on the walls: windows, doors and pictures.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { type DoorStructure, type PictureStructure, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, type RoomStructure, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { roomOnShow } from "./hueChannelScope";
import { type Aside, hungAside, NOTHING_ASIDE, openingAdded, openingEdited, openingPlaced, sinceBegun, type WallPlace } from "./makeWay";
import { numberedNames } from "./numberedNames";
import { doorObjectId, parseObjectId, pictureObjectId, windowObjectId } from "./objectId";
import { type Opening, wallOf } from "./openings";
import { anchorWallItem, pointOn, rightOn, type WallAnchor } from "./roomStructures";
import { editStructure, type StructuresPatch } from "./storedStructures";

export type { WallPlace };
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

/** `patch` on one as its card has it, the pictures a window or a door then covers hung elsewhere. `began` is the room the
 *  drag of a number began in, from where each of its steps is worked out. */
export function wallItemEdited(config: RoomMapConfig, item: WallItem, patch: WallItemPatch, began: RoomMapConfig = config): StructuresPatch | null {
  const { config: home, shown } = sinceBegun(began, config);
  const own = findWallItem(began, item.id, item.kind) ?? item;
  return isOpening(own) ? openingEdited(home, own, patch as Partial<Opening>, shown) : updateWallItem(config, item, patch);
}

/** A new one in the list; a window or a door makes the pictures it covers make way. */
export const wallItemAdded = (config: RoomMapConfig, added: WallItem): StructuresPatch =>
  isOpening(added) ? openingAdded(config, added) : { structures: [...(Array.isArray(config.structures) ? config.structures : []), added] };

export function wallItemNames(config: StructuresPatch, t: TFunction): Map<string, string> {
  return numberedNames(wallItems(config), (item) => item.label || t(WALL_ITEM_LABEL[item.kind]));
}

/** The least a picture is made each way, and the widest. */
export const PICTURE_SIDE_M = [0.2, 3] as const;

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

/** The room `objectId` finds its place in. What is on a wall looks for that among the lights on show, as it is carried:
 *  one that is not there to see took the place it was shown at. Anything else goes by the whole map. */
export function roomToPlaceIn(config: RoomMapConfig, objectId: string, areaId: string | null, bridgeConfigured: boolean): RoomMapConfig {
  return wallItemOf(config, objectId) ? roomOnShow(config, areaId, bridgeConfigured) : config;
}

const isOpening = (item: WallItem): item is Opening => item.kind !== STRUCTURE_KINDS.PICTURE;

/** On wall `edge`, its middle as near `along` as it can lie there: a window or a door beside the next one and with the
 *  pictures under it sent aside, a picture over whatever hangs there. */
function spotOn(config: RoomMapConfig, item: WallItem, edge: number, along: number, shown?: Aside): WallPlace | null {
  if (isOpening(item)) return openingPlaced(config, item, edge, along, { shown });
  const wall = wallOf(config, edge);
  if (!wall) return null;
  const width = Math.min(item.width, wall.hi - wall.lo);
  return { ...wall, aside: NOTHING_ASIDE, width, centre: Math.min(Math.max(along, wall.lo + width / 2), wall.hi - width / 2) };
}

/** Where what is on a wall was gripped: how far to the right of its middle, as seen from the room, and how far off the
 *  wall's face. */
export interface WallGrip {
  right: number;
  off: RoomCorner;
}
/** What rounding to a stored place takes off one. */
const HALF_CM = 0.005 + 1e-6;
const BY_ITS_MIDDLE: WallGrip = { right: 0, off: { x: 0, y: 0 } };

export function gripOn(on: WallAnchor, hand: RoomCorner): WallGrip {
  const [along, off] = on.alongX ? [hand.x, { x: 0, y: hand.y - on.at }] : [hand.y, { x: hand.x - on.at, y: 0 }];
  return { right: (along - on.centre) * rightOn(on), off };
}

/** Where `item` lands taken to a point: on the wall nearest the hand, whatever its middle is nearest, and along that by
 *  where it was gripped. A window or a door goes back where that wall has no room for it. `shown`: where the pictures it
 *  goes over were a moment ago, which they leave only for a place clearly nearer. */
export function wallSpot(config: RoomMapConfig, item: WallItem, x: number, y: number, { right, off }: WallGrip = BY_ITS_MIDDLE, shown?: Aside): WallPlace | null {
  const on = anchorWallItem({ x: x - off.x, y: y - off.y, width: item.width }, config);
  if (!on) return null;
  const own = anchorWallItem(item, config);
  const along = (on.alongX ? x : y) - right * rightOn(on);
  // Not moved, it moves nothing: what an older room has under it stays there.
  const unmoved = (edge: number, centre: number) => isOpening(item) && edge === own?.edge && Math.abs(centre - own.centre) <= HALF_CM;
  const spot = unmoved(on.edge, along) ? null : spotOn(config, item, on.edge, along, shown);
  return spot && !unmoved(spot.edge, spot.centre) ? spot : own && { ...own, aside: NOTHING_ASIDE };
}

function put(config: RoomMapConfig, item: WallItem, spot: WallPlace, patch: WallItemPatch = {}): StructuresPatch | null {
  const next = updateWallItem(config, item, { ...pointOn(spot), ...patch });
  return next && hungAside(next, spot.aside);
}

/** Hung with its middle on the wall nearest the point. */
export function moveWallItem(config: RoomMapConfig, item: WallItem, x: number, y: number, patch: WallItemPatch = {}, shown?: Aside): StructuresPatch | null {
  const on = wallSpot(config, item, x, y, undefined, shown);
  return on && put(config, item, on, patch);
}

/** This near the end of its wall an arrow takes it round the corner. */
const AT_END = 0.1;

/** Stepped along its wall; at the end of it, by the arrow that points along the next one, round the corner onto that.
 *  `began` is the room the key was pressed in: held on past a picture, a door leaves it where it hung. */
export function nudgeWallItem(now: RoomMapConfig, item: WallItem, dx: number, dy: number, began: RoomMapConfig = now): StructuresPatch | null {
  const { config, shown } = isOpening(item) ? sinceBegun(began, now) : { config: now };
  const on = anchorWallItem(item, config);
  if (!on) return null;
  const [along, across] = on.alongX ? [dx, dy] : [dy, dx];
  const step = (edge: number, to: number) => {
    const spot = spotOn(config, item, edge, to, shown);
    // Against the wall's end it is where it was, and what an older room has under it stays there.
    const still = !shown?.size && spot?.edge === on.edge && Math.abs(spot.centre - on.centre) <= HALF_CM;
    return spot && put(config, item, still ? { ...spot, aside: NOTHING_ASIDE } : spot);
  };
  if (along !== 0) return step(on.edge, on.centre + along);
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
  return next ? step(next.edge, next.from) : null;
}

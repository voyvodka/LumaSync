// The flat picture of the room, for a computer that draws no 3D: where it lies in its view, what a press on it is
// on, and where what is carried would land.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { baseOf, drawnTop, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { type FurniturePlacement, type RoomCorner, type RoomDimensions, type RoomMapConfig, screenTurn } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import { landCarriedWith, middleOf } from "./carryLanding";
import type { Aside } from "./makeWay";
import { parseObjectId, type RoomObjectKind, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { sideToGrid, wallHeld } from "./pieceGeometry";
import { anchorWallItem, pointOn, wallFacing } from "./roomStructures";
import { computeSnap, getObjectRects, SNAP_ENGAGE_PX, SNAP_RELEASE_PX, type SnapGuide, type SnapHold, snapReach } from "./snapGeometry";
import { gripOn, wallItemOf, wallSpot } from "./wallItems";

/** Pixels a metre, and where the plan's corner stands in the view. */
export interface FlatView {
  scale: number;
  x: number;
  y: number;
}

/** What floats over the view's head and foot, which the room is fitted between. */
export interface FitInsets {
  top: number;
  bottom: number;
  left?: number;
  right?: number;
}

const PAD_PX = 26;
const SCALE_MIN = 24;
const SCALE_MAX = 400;

export function wholeRoom(view: { width: number; height: number }, insets: FitInsets, { widthMeters: w, depthMeters: d }: RoomDimensions): FlatView {
  const free = view.height - insets.top - insets.bottom;
  const left = insets.left ?? 0;
  const wide = view.width - left - (insets.right ?? 0);
  const scale = clamp(Math.min((wide - 2 * PAD_PX) / w, (free - 2 * PAD_PX) / d), SCALE_MIN, SCALE_MAX);
  return { scale, x: left + (wide - w * scale) / 2, y: insets.top + (free - d * scale) / 2 };
}

/** Closer or further by `factor`, the point `at` of the view staying where it is. */
export function zoomedAt(view: FlatView, factor: number, at: RoomCorner): FlatView {
  const scale = clamp(view.scale * factor, SCALE_MIN, SCALE_MAX);
  const by = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * by, y: at.y - (at.y - view.y) * by };
}

/** The furniture lowest first, as it is drawn: a rug stays under the sofa on it, whatever was added last. What stands
 *  beneath a desk is left out, since its mark over the desk is all there is to see of it. */
export function piecesByHeight(furniture: readonly FurniturePlacement[], models: ReadonlyMap<string, FurnitureModel>): FurniturePlacement[] {
  const top = (item: FurniturePlacement) => {
    const model = models.get(item.id);
    return model ? baseOf(model) + drawnTop(item, model) : 0;
  };
  return furniture
    .filter((item) => {
      const model = models.get(item.id);
      return !(model?.kind === "computer" && model.under);
    })
    .map((item, index) => ({ item, index, top: top(item) }))
    .sort((a, b) => a.top - b.top || a.index - b.index)
    .map(({ item }) => item);
}

/** The piece on top at a point; a corner desk's open corner is the floor's. */
export function pieceAt(lowestFirst: readonly FurniturePlacement[], at: RoomCorner): FurniturePlacement | null {
  const covers = (item: FurniturePlacement) =>
    coveredPieces(item).some(({ x, y, width, height, rotation = 0 }) => {
      const [dx, dy] = [at.x - (x + width / 2), at.y - (y + height / 2)];
      const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
      return Math.abs(dx * c + dy * s) <= width / 2 && Math.abs(dy * c - dx * s) <= height / 2;
    });
  return [...lowestFirst].reverse().find(covers) ?? null;
}

/** Pieces, lights and what is on a wall move here, and nothing else ever does: walls, strips, zones and sizes have the
 *  3D room, and their cards. */
const MOVES: ReadonlySet<RoomObjectKind> = new Set<RoomObjectKind>(["furniture", "tv", "hue", "decor", "window", "door", "picture"]);
export const movesFlat = (objectId: string): boolean => MOVES.has(parseObjectId(objectId)?.kind as RoomObjectKind);

export interface FlatMeeting {
  dx: number;
  dy: number;
  guides: SnapGuide[];
  hold: SnapHold;
}

/** A step under the hand, taken to a guide or a line of the grid it comes near; `own` go along and are no guide. */
export function metOnTheWay(
  config: RoomMapConfig,
  objectId: string,
  by: { dx: number; dy: number },
  { scale, grid, hold, own }: { scale: number; grid: number; hold: SnapHold; own: ReadonlySet<string> },
): FlatMeeting {
  const from = middleOf(config, objectId);
  // On a wall it is the wall that says where.
  if (!from || wallItemOf(config, objectId)) return { ...by, guides: [], hold: {} };
  const ref = parseObjectId(objectId);
  const piece = ref?.kind === "furniture" ? config.furniture.find((f) => f.id === ref.furnitureId) : undefined;
  const box = piece ? wallHeld(piece) : ref?.kind === "tv" ? config.tvAnchor : undefined;
  const [w, h, r] = [box?.width ?? 0, box?.height ?? 0, ref?.kind === "tv" && config.tvAnchor ? screenTurn(config.tvAnchor) : (piece?.rotation ?? 0)];
  const at = { id: objectId, x: from.x + by.dx - w / 2, y: from.y + by.dy - h / 2, w, h, ...(r && { r }) };
  const reach = snapReach(SNAP_ENGAGE_PX, 1 / scale);
  const met = computeSnap(at, getObjectRects(config, objectId).filter(({ id }) => !own.has(id.split("~")[0]!)), reach, { release: snapReach(SNAP_RELEASE_PX, 1 / scale), hold });
  const { widthMeters, depthMeters } = config.dimensions;
  return {
    dx: by.dx + (met.snapX !== null ? met.snapX - at.x : sideToGrid(at.x - widthMeters / 2, w, grid, reach)),
    dy: by.dy + (met.snapY !== null ? met.snapY - at.y : sideToGrid(at.y - depthMeters / 2, h, grid, reach)),
    guides: met.guides,
    hold: met.hold,
  };
}

/** How far it would be from where it stands once let go there, and turned how far for one gone round a corner of the
 *  room, a TV there too: the landing's own answer, so letting go never jumps. `hand` is where it was taken, for what is on a wall, and
 *  `aside` where the pictures go that a window or a door is put over, `shown` where they were a moment ago. */
export function landsBy(
  config: RoomMapConfig,
  objectId: string,
  by: { dx: number; dy: number },
  riders: readonly string[],
  hand?: RoomCorner,
  shown?: Aside,
): { dx: number; dy: number; turn?: number; aside?: Aside } {
  const from = middleOf(config, objectId);
  const onWall = hand && wallItemOf(config, objectId);
  const own = onWall && anchorWallItem(onWall, config);
  const spot = own && wallSpot(config, onWall, hand.x + by.dx, hand.y + by.dy, gripOn(own, hand), shown);
  const at = spot ? pointOn(spot) : from && { x: from.x + by.dx, y: from.y + by.dy };
  const landed = at && landCarriedWith(config, objectId, at.x, at.y, 0, riders, { hueAreaId: null }, undefined, spot?.aside);
  const next = { ...config, ...landed };
  const to = landed && middleOf(next, objectId);
  if (!from || !to) return { dx: 0, dy: 0 };
  const facing = (map: RoomMapConfig) => {
    if (objectId === TV_ANCHOR_OBJECT_ID && map.tvAnchor) return screenTurn(map.tvAnchor);
    const item = wallItemOf(map, objectId);
    const on = item && anchorWallItem(item, map);
    return on ? (wallFacing(on) * 180) / Math.PI : 0;
  };
  const turn = facing(next) - facing(config);
  return { dx: to.x - from.x, dy: to.y - from.y, ...(turn !== 0 && { turn }), ...(spot && spot.aside.size > 0 && { aside: spot.aside }) };
}

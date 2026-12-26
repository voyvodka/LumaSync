// How the pieces of a room keep together, and to their walls, when a typed size moves the walls.
import { type FurniturePlacement, resolveFurnitureType, resolveRoomFootprint, type RoomCorner, type RoomMapConfig, type TvAnchorPlacement } from "@/shared/contracts/roomMap";
import { coveredPieces } from "@/features/room-view/model/deskPlan";

import { boxInside, heldInside } from "./insideWalls";
import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { coveredHalf, wallHeld } from "./pieceGeometry";
import { sameWalls } from "./roomStructures";

export interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

export interface Shift {
  x: number;
  y: number;
}

/** A piece as what it covers on the plan, under its object id. */
export interface Body {
  id: string;
  boxes: readonly Box[];
  rug: boolean;
}

type Outline = Pick<RoomMapConfig, "footprint" | "dimensions">;
type Placed = Pick<TvAnchorPlacement, "x" | "y" | "width" | "height"> & { rotation?: number };
type Axis = "x" | "y";
type Side = "x0" | "x1" | "y0" | "y1";

const AXES = ["x", "y"] as const;
const SIDES = ["x0", "x1", "y0", "y1"] as const;
const SIDES_OF = { x: ["x0", "x1"], y: ["y0", "y1"] } as const;

/** Pieces with less than this between them belong together; the second is for a group that cannot stay whole. */
const NEAR_M = 0.2;
const CLOSER_M = 0.1;
/** A piece this near a wall stands against it. */
export const TOUCH_M = 0.06;
const SLACK_M = 0.02;

const mm = (v: number) => Math.round(v * 1000) / 1000;

export function boxAround({ x, y, width, height, rotation = 0 }: Placed): Box {
  const { hx, hy } = coveredHalf({ w: width, h: height, r: rotation });
  const [cx, cy] = [x + width / 2, y + height / 2];
  return { x0: cx - hx, x1: cx + hx, y0: cy - hy, y1: cy + hy };
}

/** What a piece covers at the walls: a corner desk's run and its wing are a box each, its open corner none. */
const coveredBoxes = (piece: FurniturePlacement): Box[] => coveredPieces(wallHeld(piece)).map(boxAround);

/** The furniture and the screen; one whose numbers cannot be read is left out, and so left where it is. */
export function bodiesOf(room: Pick<RoomMapConfig, "furniture" | "tvAnchor">): Body[] {
  return [
    ...room.furniture.map((piece) => ({ id: furnitureObjectId(piece.id), boxes: coveredBoxes(piece), rug: resolveFurnitureType(piece.type) === "rug" })),
    ...(room.tvAnchor ? [{ id: TV_ANCHOR_OBJECT_ID, boxes: [boxAround(room.tvAnchor)], rug: false }] : []),
  ].filter(({ boxes }) => boxes.every((box) => SIDES.every((side) => Number.isFinite(box[side]))));
}

/** The room before and after, wall `i` of one being wall `i` of the other. */
export interface SizedWalls {
  before: Outline;
  after: Outline;
  from: readonly RoomCorner[];
  to: readonly RoomCorner[];
}

/** An outline the new size no longer holds is read as the box round the room, both times. */
export function sizedWalls(before: Outline, after: Outline): SizedWalls {
  const [from, to] = [resolveRoomFootprint(before), resolveRoomFootprint(after)];
  if (sameWalls(from, to)) return { before, after, from, to };
  const plain = { before: { dimensions: before.dimensions }, after: { dimensions: after.dimensions } };
  return { ...plain, from: resolveRoomFootprint(plain.before), to: resolveRoomFootprint(plain.after) };
}

/** The nearest wall past that side of the box which runs along it, or -1. */
export function wallBeside(box: Box, side: Side, corners: readonly RoomCorner[]): number {
  const axis = side[0] as Axis;
  const [low, high] = SIDES_OF[axis === "x" ? "y" : "x"];
  const other = axis === "x" ? "y" : "x";
  const shared = Math.min(SLACK_M, box[high] - box[low]) - 1e-6;
  const middle = (box[`${axis}0`] + box[`${axis}1`]) / 2;
  let [best, nearest] = [-1, Infinity];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    if (a[axis] !== b[axis] || Math.min(Math.max(a[other], b[other]), box[high]) - Math.max(Math.min(a[other], b[other]), box[low]) < shared) return;
    const gap = side[1] === "0" ? box[side] - a[axis] : a[axis] - box[side];
    // On that side of its middle: a wall just behind a strip or a lamp is not the one before it.
    const past = side[1] === "0" ? middle - a[axis] : a[axis] - middle;
    if (gap <= -TOUCH_M || past < -1e-6 || gap >= nearest) return;
    [best, nearest] = [i, gap];
  });
  return best;
}

export interface Placing extends Shift {
  fits: boolean;
  /** Along each axis, whether it stands against a wall there. */
  touches: Record<Axis, boolean>;
  /** Sides that reached their wall because the box went from wall to wall: grown, only the near one stays. */
  spare: ReadonlySet<Side>;
}

/** The box in the resized room, as a shift: on each axis its gap to a wall it touches, else its share of the
 *  free space between the two walls it stands between. */
export function placeBox(box: Box, { from, to, before, after }: SizedWalls, touch = TOUCH_M): Placing {
  const out: Placing = { x: 0, y: 0, fits: true, touches: { x: false, y: false }, spare: new Set() };
  const spare = new Set<Side>();
  for (const axis of AXES) {
    const [near, far] = SIDES_OF[axis];
    const span = axis === "x" ? "widthMeters" : "depthMeters";
    const [w0, w1] = [wallBeside(box, near, from), wallBeside(box, far, from)];
    if (w0 < 0 || w1 < 0) out.fits = false;
    const lo = w0 < 0 ? 0 : from[w0]![axis];
    const hi = w1 < 0 ? before.dimensions[span] : from[w1]![axis];
    const lo2 = w0 < 0 ? 0 : to[w0]![axis];
    const hi2 = w1 < 0 ? after.dimensions[span] : to[w1]![axis];
    const length = box[far] - box[near];
    const free = hi2 - lo2 - length;
    if (free < -SLACK_M) out.fits = false;
    const [gapNear, gapFar] = [box[near] - lo, hi - box[far]];
    out.touches[axis] = gapNear < touch || gapFar < touch;
    if (gapNear < touch && gapFar < touch) spare.add(far);
    const share = gapNear < touch ? gapNear : gapFar < touch ? free - gapFar : (gapNear / (gapNear + gapFar)) * free;
    // One with no room for it stands at its near wall and out past the far one.
    const off = free >= 0 ? Math.min(share, free) : gapNear < touch ? gapNear : 0;
    out[axis] = lo2 + off - box[near];
  }
  return { ...out, spare };
}

const hull = (boxes: readonly Box[]): Box => ({
  x0: Math.min(...boxes.map((b) => b.x0)),
  x1: Math.max(...boxes.map((b) => b.x1)),
  y0: Math.min(...boxes.map((b) => b.y0)),
  y1: Math.max(...boxes.map((b) => b.y1)),
});

export const moved = (box: Box, { x, y }: Shift): Box => ({ x0: box.x0 + x, x1: box.x1 + x, y0: box.y0 + y, y1: box.y1 + y });

/** How far two boxes lie over each other the shorter way; under 0, the wider gap between them. */
export const shared = (a: Box, b: Box): number => Math.min(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));
export const sharedBy = (a: Body, b: Body): number => Math.max(...a.boxes.flatMap((p) => b.boxes.map((q) => shared(p, q))));

export const areaOf = ({ boxes }: Body): number => boxes.reduce((sum, b) => sum + (b.x1 - b.x0) * (b.y1 - b.y0), 0);
const middleOf = ({ boxes }: Body): Box => {
  const h = hull(boxes);
  const [x, y] = [(h.x0 + h.x1) / 2, (h.y0 + h.y1) / 2];
  return { x0: x, x1: x, y0: y, y1: y };
};

/** A screen or a speaker on a desk, a computer under it: its middle is over the larger piece. */
const restsOn = (a: Body, b: Body) => {
  const middle = middleOf(a);
  return areaOf(a) < areaOf(b) && b.boxes.some((box) => shared(middle, box) >= 0);
};

/** `items` in the sets that `joined` pairs link, in the order they came. */
function united<T>(items: readonly T[], joined: (a: T, b: T) => boolean): T[][] {
  const set = items.map((_, i) => i);
  const rootOf = (i: number): number => (set[i] === i ? i : rootOf(set[i]!));
  items.forEach((a, i) => {
    for (let j = i + 1; j < items.length; j++) if (joined(a, items[j]!)) set[rootOf(j)] = rootOf(i);
  });
  const sets = new Map<number, T[]>();
  items.forEach((item, i) => sets.set(rootOf(i), [...(sets.get(rootOf(i)) ?? []), item]));
  return [...sets.values()];
}

/** The boxes placed by `by`, held inside the walls: an axis on which it stands against a wall gives way last. */
function heldBoxes(boxes: readonly Box[], by: Shift, touches: Record<Axis, boolean>, walls: SizedWalls): Shift {
  const inside = boxes.filter((box) => boxInside(box, walls.from));
  const kept = (at: Shift) => AXES.filter((axis) => touches[axis] && at[axis] === by[axis]).length;
  return heldInside(by, walls, inside.length > 0, (at) => inside.every((box) => boxInside(moved(box, at), walls.to)), kept);
}

/** Whether every box still touches the walls it touched, and none has left the room. `whole`: the group is as
 *  small as it gets, so the far wall of one that went from wall to wall is not missed. */
function keepsWalls(boxes: readonly Box[], at: Placing, { from, to }: SizedWalls, whole: boolean): boolean {
  return (
    at.fits &&
    boxes.every((box) => {
      const now = moved(box, at);
      if (!boxInside(now, to) && boxInside(box, from)) return false;
      return SIDES.every((side) => {
        const wall = wallBeside(box, side, from);
        if (wall < 0 || (whole && at.spare.has(side))) return true;
        const axis = side[0] as Axis;
        return Math.abs(box[side] - from[wall]![axis]) >= TOUCH_M || Math.abs(now[side] - to[wall]![axis]) < TOUCH_M;
      });
    })
  );
}

/**
 * How far each piece goes when the walls move. Pieces under 20 cm apart go together, as one box that keeps the
 * walls it touches and its share of the rest. A group that would lose a wall that way, or no longer fits, is
 * taken again at 10 cm, then piece by piece; what stands on a piece or under it never leaves it. A rug goes
 * with the piece it lies under most and joins no two.
 */
export function settleBodies(bodies: readonly Body[], walls: SizedWalls): Map<string, Shift> {
  const shifts = new Map<string, Shift>();
  const pieces = bodies.filter(({ rug }) => !rug);
  const units = united(pieces, (a, b) => restsOn(a, b) || restsOn(b, a));
  const boxesOf = (group: readonly Body[][]) => group.flat().flatMap(({ boxes }) => boxes);
  const within = (reach: number) => (a: readonly Body[], b: readonly Body[]) => a.some((p) => b.some((q) => sharedBy(p, q) > -reach));
  const settle = (group: readonly Body[][], reach: number | null) => {
    const boxes = boxesOf(group);
    const at = placeBox(hull(boxes), walls);
    if (group.length > 1 && !keepsWalls(boxes, at, walls, reach === null)) {
      for (const part of reach === null ? group.map((unit) => [unit]) : united(group, within(reach))) settle(part, null);
      return;
    }
    const by = heldBoxes(boxes, at, at.touches, walls);
    for (const { id } of group.flat()) shifts.set(id, { x: mm(by.x), y: mm(by.y) });
  };
  for (const group of united(units, within(NEAR_M))) settle(group, CLOSER_M);
  for (const rug of bodies) {
    if (!rug.rug) continue;
    const over = pieces.map((piece) => ({ piece, by: sharedBy(rug, piece) })).reduce<{ piece: Body; by: number } | null>((best, next) => (next.by > (best?.by ?? 0) ? next : best), null);
    shifts.set(rug.id, goingAlong(hull(rug.boxes), over && shifts.get(over.piece.id), walls));
  }
  return shifts;
}

/** Where something goes that belongs to a piece moved by `host`: with it, but for a wall it stands against
 *  itself. With no piece, by its own share. */
export function goingAlong(box: Box, host: Shift | null | undefined, walls: SizedWalls, touch = TOUCH_M): Shift {
  const own = placeBox(box, walls, touch);
  const by = { x: own.touches.x || !host ? own.x : host.x, y: own.touches.y || !host ? own.y : host.y };
  return heldBoxes([box], by, own.touches, walls);
}

/** A run's legs, each as the box round it. */
export const legBoxes = (points: readonly RoomCorner[]): Box[] =>
  points.slice(1).map((b, i) => {
    const a = points[i]!;
    return { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
  });

export const pointBox = ({ x, y }: { x: number; y: number }): Box => ({ x0: x, x1: x, y0: y, y1: y });

/** The piece a point belongs to: the smallest it is over, else the nearest within `reach` of it. */
export function pieceAround(bodies: readonly Body[], at: { x: number; y: number }, reach: number): { id: string; over: boolean } | null {
  const point = pointBox(at);
  const pieces = bodies.filter(({ rug }) => !rug).map((body) => ({ body, by: Math.max(...body.boxes.map((box) => shared(point, box))) }));
  const over = pieces.filter(({ by }) => by >= 0).sort((a, b) => areaOf(a.body) - areaOf(b.body))[0];
  if (over) return { id: over.body.id, over: true };
  const beside = pieces.filter(({ by }) => by > -reach).sort((a, b) => b.by - a.by)[0];
  return beside ? { id: beside.body.id, over: false } : null;
}

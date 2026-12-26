// One piece by itself in a room that is no rectangle: carried, stepped, turned, sized or put somewhere by a number, it
// stops at an inner wall as a group does.
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { type FurniturePlacement, type HueChannelPlacement, resolveRoomFootprint, resolveStripWrap, type RoomCorner, type RoomMapConfig, stripPoints, translateStrip, type TvAnchorPlacement, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { hueChannelZRange, hueToPlanMetres, moveHueChannelToWorld, planMetresToHue, resolveHueChannelWorld } from "./hueChannelPosition";
import { looseSpots, segmentSpots } from "./hueLamps";
import { boxInside, INTO_WALL_M, runInside, shiftAllInside, stepInside, wallsOf } from "./insideWalls";
import { type PieceBox, wallHeld } from "./pieceGeometry";
import { boxAround, legBoxes, moved, pointBox, shared, type Box, type Shift } from "./roomGroups";

export type Walls = Pick<RoomMapConfig, "dimensions" | "footprint">;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** What these boxes, taken up where they stand, can take of `by`. */
function stopped(boxes: readonly Box[], by: Shift, corners: readonly RoomCorner[]): Shift {
  return corners.length <= 4 ? by : stepInside(by, boxes, corners);
}

const boxesOf = (piece: FurniturePlacement | TvAnchorPlacement): Box[] => ("type" in piece ? coveredPieces(wallHeld(piece)) : [piece]).map(boxAround);

/** `to`, or where the piece going there from `from` meets an inner wall. The room's outer walls are the caller's. */
export function pieceStopped<T extends FurniturePlacement | TvAnchorPlacement>(from: T, to: T, room: Walls): T {
  const corners = resolveRoomFootprint(room);
  if (corners.length <= 4) return to;
  // Turned on the way, it is measured as it is turned from where it was taken up.
  const start = { ...to, x: from.x + (from.width - to.width) / 2, y: from.y + (from.height - to.height) / 2 };
  const boxes = boxesOf(start);
  const whole = { x: to.x - start.x, y: to.y - start.y };
  let by = stopped(boxes, whole, corners);
  const inside = (all: readonly Box[]) => all.every((box) => boxInside(box, corners));
  const landed = boxes.map((box) => moved(box, by));
  if (!inside(landed) && inside(boxesOf(from))) {
    const back = shiftAllInside(landed, corners);
    if (back) by = { x: by.x + back.x, y: by.y + back.y };
  }
  return by.x === whole.x && by.y === whole.y ? to : { ...to, x: mm(start.x + by.x), y: mm(start.y + by.y) };
}

/** Short of this into a wall is on it. */
const ON_WALL_M = 5e-4;

/** Whether the piece at another size reaches into no wall of the room, outer or inner, further than it does already. One
 *  that stands past a wall is asked about the others. */
export function fitsSized(piece: FurniturePlacement | TvAnchorPlacement, room: Walls): (size: PieceBox) => boolean {
  const into = (boxes: readonly Box[], wall: Box) => Math.max(...boxes.map((box) => shared(box, wall)));
  const was = boxesOf(piece);
  const walls = wallsOf(resolveRoomFootprint(room)).flatMap((wall) => {
    const depth = into(was, wall);
    return depth > INTO_WALL_M ? [] : [{ wall, most: Math.max(depth, ON_WALL_M) }];
  });
  return ({ x, y, w, h }) => {
    const boxes = boxesOf({ ...piece, x, y, width: w, height: h });
    return walls.every(({ wall, most }) => into(boxes, wall) <= most);
  };
}

/** The same for a strip slid whole. One round a pole stands clear of every wall as it is. */
export function stripStopped<T extends UsbStripPlacement>(from: T, to: T, room: Walls): T {
  if (resolveStripWrap(to)) return to;
  const whole = { x: to.startX - from.startX, y: to.startY - from.startY };
  const by = stopped(legBoxes(stripPoints(from)), whole, resolveRoomFootprint(room));
  return by.x === whole.x && by.y === whole.y ? to : translateStrip(from, by.x, by.y);
}

/** The same for a light, held in the room's box too: whole, where it stands on several `spots`. */
export function pointStopped(from: RoomCorner, to: RoomCorner, room: Walls, spots: readonly RoomCorner[] = [from]): RoomCorner {
  const { widthMeters, depthMeters } = room.dimensions;
  const [xs, ys] = [spots.map((spot) => spot.x - from.x), spots.map((spot) => spot.y - from.y)];
  const x = Math.min(Math.max(to.x, -Math.min(...xs)), widthMeters - Math.max(...xs));
  const y = Math.min(Math.max(to.y, -Math.min(...ys)), depthMeters - Math.max(...ys));
  const by = stopped(spots.map(pointBox), { x: x - from.x, y: y - from.y }, resolveRoomFootprint(room));
  return { x: from.x + by.x, y: from.y + by.y };
}

/** The same for one point of a strip, the others staying: no further than the runs beside it go clear of the walls. */
export function stripPointStopped(strip: UsbStripPlacement, index: number, to: RoomCorner, room: Walls): RoomCorner {
  const corners = resolveRoomFootprint(room);
  const points = stripPoints(strip);
  const from = points[index]!;
  const at = pointStopped(from, to, room);
  const clear = (point: RoomCorner) => [points[index - 1], points[index + 1]].every((next) => !next || runInside([next, point], corners));
  if (corners.length <= 4 || clear(at) || !clear(from)) return at;
  // To the millimetre it is kept at, or a hair past the corner it would pass for one already through the wall.
  let [near, far, held] = [0, 1, from];
  for (let i = 0; i < 14; i++) {
    const t = (near + far) / 2;
    const point = { x: mm(from.x + (at.x - from.x) * t), y: mm(from.y + (at.y - from.y) * t) };
    if (clear(point)) [near, held] = [t, point];
    else far = t;
  }
  return held;
}

/** The same for a Hue light, in the bridge's cube, and as it was where no wall is in its way. One in a zone has that
 *  zone's edges alone to stop at. */
export function lightStopped(channel: HueChannelPlacement, to: { x: number; y: number }, room: Walls & Pick<RoomMapConfig, "zones">): { x: number; y: number } {
  if (hueChannelZRange(channel, room.zones).zone) return to;
  const { widthMeters: w, depthMeters: d } = room.dimensions;
  const there = hueToPlanMetres(to, w, d);
  const at = pointStopped(hueToPlanMetres(resolveHueChannelWorld(channel, room.zones), w, d), there, room, looseSpots(channel, room));
  return Math.hypot(at.x - there.x, at.y - there.y) < 1e-6 ? to : planMetresToHue(at.x, at.y, w, d);
}

/** A Hue light that was put somewhere and not carried there: inside the outline with every zone of it that is in no cube,
 *  by one step. Null where the room has no place for it. */
export function lightInside(channel: HueChannelPlacement, room: Walls & Pick<RoomMapConfig, "zones">): HueChannelPlacement | null {
  const loose = looseSpots(channel, room);
  const by = loose.length === 0 ? { x: 0, y: 0 } : shiftAllInside(loose.map(pointBox), resolveRoomFootprint(room));
  if (!by || (by.x === 0 && by.y === 0)) return by && channel;
  const spots = segmentSpots(channel, room);
  const mean = (axis: "x" | "y") => spots.reduce((sum, spot) => sum + spot[axis], 0) / spots.length;
  const to = planMetresToHue(mean("x") + by.x, mean("y") + by.y, room.dimensions.widthMeters, room.dimensions.depthMeters);
  return moveHueChannelToWorld(channel, room.zones, to.x, to.y);
}

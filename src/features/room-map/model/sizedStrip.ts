import { stripPoints, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { heldInside, runInside } from "./insideWalls";
import { keepStripInside, roomBoxOf, stripExtent } from "./pieceGeometry";
import { goingAlong, type Shift, type SizedWalls, TOUCH_M, wallBeside } from "./roomGroups";

const SAME_M = 1e-3;

/** How many metres of the run would stay on the inner walls it lies along, by how the run moves. The outer
 *  ones are the box's own to keep, and what lies along both keeps the inner: past the outer is still a room. */
function onInnerWalls(points: ReturnType<typeof stripPoints>, { from, to, before }: SizedWalls): (by: Shift) => number {
  const { widthMeters, depthMeters } = before.dimensions;
  const lies = points.slice(1).flatMap((b, i) => {
    const a = points[i]!;
    const box = { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), y0: Math.min(a.y, b.y), y1: Math.max(a.y, b.y) };
    if (Math.min(box.x1 - box.x0, box.y1 - box.y0) >= TOUCH_M) return [];
    const [axis, end] = box.x1 - box.x0 < box.y1 - box.y0 ? (["x", widthMeters] as const) : (["y", depthMeters] as const);
    return ([`${axis}0`, `${axis}1`] as const).flatMap((side) => {
      const wall = from[wallBeside(box, side, from)];
      if (!wall || wall[axis] === 0 || wall[axis] === end || Math.abs(box[side] - wall[axis]) >= TOUCH_M) return [];
      return [{ axis, by: to[from.indexOf(wall)]![axis] - wall[axis], length: Math.max(box.x1 - box.x0, box.y1 - box.y0) }];
    });
  });
  return (at) => lies.reduce((sum, leg) => sum + (Math.abs(at[leg.axis] - leg.by) < SAME_M ? leg.length : 0), 0);
}

/** A strip that keeps the walls it lies along and its share of the rest, or goes with the piece moved by
 *  `host`. One bent round an inner corner keeps to that corner, which goes less far than the outer walls.
 *  Its length stays, but one longer than the room is cut to it. */
export function sizedStrip<T extends UsbStripPlacement>(strip: T, walls: SizedWalls, host: Shift | null = null): T {
  const points = stripPoints(strip);
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  const out = stripExtent(strip);
  const box = { x0: Math.min(...xs) - out, x1: Math.max(...xs) + out, y0: Math.min(...ys) - out, y1: Math.max(...ys) + out };
  const [was, room] = [roomBoxOf(walls.before), roomBoxOf(walls.after)];
  // As far off the wall it is cut at as it was, so one bent round the room runs along that wall again.
  const end = (length: number, side: number, gap: number) => (length <= side ? Infinity : side - (gap > 0 && gap < TOUCH_M ? gap : 0));
  const [right, back] = [end(box.x1 - box.x0, room.width, was.width - box.x1), end(box.y1 - box.y0, room.depth, was.depth - box.y1)];
  const lay = (by: Shift) => keepStripInside(cutTo(by.x === 0 && by.y === 0 ? strip : translateStrip(strip, by.x, by.y), right, back), room);
  return lay(heldInside(goingAlong(box, host, walls), walls, runInside(points, walls.from), (by) => runInside(stripPoints(lay(by)), walls.to), onInnerWalls(points, walls)));
}

function cutTo<T extends UsbStripPlacement>(strip: T, right: number, back: number): T {
  if (stripPoints(strip).every((p) => p.x <= right && p.y <= back)) return strip;
  const cut = (x: number, y: number) => ({ x: Math.min(x, right), y: Math.min(y, back) });
  const [start, end] = [cut(strip.startX, strip.startY), cut(strip.endX, strip.endY)];
  return { ...strip, startX: start.x, startY: start.y, endX: end.x, endY: end.y, ...(strip.corners ? { corners: strip.corners.map(({ x, y }) => cut(x, y)) } : {}) };
}

import { stripPoints, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { keepStripInside, roomBoxOf } from "./pieceGeometry";
import { goingAlong, type Shift, type SizedWalls, TOUCH_M } from "./roomGroups";

/** A strip that keeps the walls it lies along and its share of the rest, or goes with the piece moved by
 *  `host`. Its length stays, but one longer than the room is cut to it. */
export function sizedStrip<T extends UsbStripPlacement>(strip: T, walls: SizedWalls, host: Shift | null = null): T {
  const points = stripPoints(strip);
  const [xs, ys] = [points.map((p) => p.x), points.map((p) => p.y)];
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const by = goingAlong(box, host, walls);
  const next = by.x === 0 && by.y === 0 ? strip : translateStrip(strip, by.x, by.y);
  const [was, room] = [roomBoxOf(walls.before), roomBoxOf(walls.after)];
  // As far off the wall it is cut at as it was, so one bent round the room runs along that wall again.
  const end = (length: number, side: number, gap: number) => (length <= side ? Infinity : side - (gap > 0 && gap < TOUCH_M ? gap : 0));
  return keepStripInside(cutTo(next, end(box.x1 - box.x0, room.width, was.width - box.x1), end(box.y1 - box.y0, room.depth, was.depth - box.y1)), room);
}

function cutTo<T extends UsbStripPlacement>(strip: T, right: number, back: number): T {
  if (stripPoints(strip).every((p) => p.x <= right && p.y <= back)) return strip;
  const cut = (x: number, y: number) => ({ x: Math.min(x, right), y: Math.min(y, back) });
  const [start, end] = [cut(strip.startX, strip.startY), cut(strip.endX, strip.endY)];
  return { ...strip, startX: start.x, startY: start.y, endX: end.x, endY: end.y, ...(strip.corners ? { corners: strip.corners.map(({ x, y }) => cut(x, y)) } : {}) };
}

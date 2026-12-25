// Whether what a typed size moved is still in the room, and the way back in when it is not.
import type { RoomCorner } from "@/shared/contracts/roomMap";

import type { Box, Shift, SizedWalls } from "./roomGroups";
import { inside } from "./roomStructures";

/** As far as a box may reach into a wall. */
const INTO_WALL_M = 0.02;
/** On a wall is inside, and a millimetre of rounding past it. */
const ON_WALL_M = 0.002;

const holds = (x: number, y: number, corners: readonly RoomCorner[]): boolean =>
  [-ON_WALL_M, ON_WALL_M].some((dx) => [-ON_WALL_M, ON_WALL_M].some((dy) => inside(x + dx, y + dy, corners)));

/** One value in each part that `lines` cut the stretch into. */
function middles(lo: number, hi: number, lines: readonly number[]): number[] {
  const at = [lo, ...lines.filter((v) => v > lo && v < hi).sort((a, b) => a - b), hi];
  return at.slice(1).map((v, i) => (v + at[i]!) / 2);
}

/** Whether all of the box is in the room, a notch narrower than it included. */
export function boxInside({ x0, x1, y0, y1 }: Box, corners: readonly RoomCorner[]): boolean {
  const [ix, iy] = [Math.min(INTO_WALL_M, (x1 - x0) / 2), Math.min(INTO_WALL_M, (y1 - y0) / 2)];
  const ys = middles(y0 + iy, y1 - iy, corners.map(({ y }) => y));
  return middles(x0 + ix, x1 - ix, corners.map(({ x }) => x)).every((x) => ys.every((y) => holds(x, y, corners)));
}

/** Whether a run through these points passes no wall. */
export function runInside(points: readonly RoomCorner[], corners: readonly RoomCorner[]): boolean {
  return points.slice(1).every((b, i) => {
    const a = points[i]!;
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const crossed = corners.flatMap(({ x, y }) => [(x - a.x) / dx, (y - a.y) / dy]);
    return middles(0, 1, crossed).every((t) => holds(a.x + dx * t, a.y + dy * t, corners));
  });
}

/**
 * `own`, or where that is past a wall, the nearest of the ways the walls themselves went that is not. An inner
 * corner goes by half the growth and a share between the outer walls by up to all of it, so in a room that is
 * no rectangle a share alone can end in the corner. `kept` ranks before nearness: how much stays on its wall.
 */
export function heldInside(own: Shift, { from, to }: SizedWalls, wasInside: boolean, isInside: (by: Shift) => boolean, kept: (by: Shift) => number): Shift {
  if (from.length === 4) return own;
  const ways = (axis: "x" | "y") => [...new Set([own[axis], ...from.map((corner, i) => to[i]![axis] - corner[axis])])];
  const far = (by: Shift) => Math.hypot(by.x - own.x, by.y - own.y);
  return (
    ways("x")
      .flatMap((x) => ways("y").map((y) => ({ x, y })))
      .filter((by) => !wasInside || isInside(by))
      .sort((a, b) => kept(b) - kept(a) || far(a) - far(b))[0] ?? own
  );
}

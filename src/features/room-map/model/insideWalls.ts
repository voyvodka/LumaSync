// Whether what a typed size moved is still in the room, and the way back in when it is not.
import type { RoomCorner } from "@/shared/contracts/roomMap";

import type { Box, Shift, SizedWalls } from "./roomGroups";
import { inside } from "./roomStructures";

/** As far as a box may reach into a wall. */
export const INTO_WALL_M = 0.02;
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

/** What an outline leaves out of the box round the room: each part of it, and each two or more that make a box
 *  together, so no line between two parts reads as floor. */
export function cutsOf(corners: readonly RoomCorner[]): Box[] {
  if (corners.length <= 4) return [];
  const lines = (axis: "x" | "y") => [...new Set(corners.map((corner) => corner[axis]))].sort((a, b) => a - b);
  const [xs, ys] = [lines("x"), lines("y")];
  const spans = (at: number[]) => at.flatMap((lo, i) => at.slice(i + 1).map((hi) => [lo, hi] as const));
  return spans(xs)
    .flatMap(([x0, x1]) => spans(ys).map(([y0, y1]) => ({ x0, x1, y0, y1 })))
    .filter(({ x0, x1, y0, y1 }) => middles(x0, x1, xs).every((x) => middles(y0, y1, ys).every((y) => !inside(x, y, corners))));
}

const EDGE_M = 1e-6;

/** Whether two boxes lie over each other, more than edge to edge; one with no width lies in the other. */
export const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 - EDGE_M && a.x1 > b.x0 + EDGE_M && a.y0 < b.y1 - EDGE_M && a.y1 > b.y0 + EDGE_M;

/** The nearest to `by` between `lo` and `hi` that is in none of `barred`, each a box of steps; to the millimetre. */
function nearestStep(by: Shift, lo: Shift, hi: Shift, barred: readonly Box[]): Shift | null {
  const ways = (axis: "x" | "y") => {
    const near = barred.map((no) => Math.floor(no[`${axis}0`] * 1000 + EDGE_M) / 1000);
    const far = barred.map((no) => Math.ceil(no[`${axis}1`] * 1000 - EDGE_M) / 1000);
    return [...new Set([by[axis], lo[axis], hi[axis], ...near, ...far])].filter((v) => v >= lo[axis] && v <= hi[axis]);
  };
  const far = (to: Shift) => Math.hypot(to.x - by.x, to.y - by.y);
  return (
    ways("x")
      .flatMap((x) => ways("y").map((y) => ({ x, y })))
      .sort((a, b) => far(a) - far(b))
      .find(({ x, y }) => !barred.some((no) => overlaps({ x0: x, x1: x, y0: y, y1: y }, no))) ?? null
  );
}

/** The same without an end at the room's box: past its edge there is no floor either, and a lamp on the outer wall
 *  of a cut read as beside it. */
function openCuts(corners: readonly RoomCorner[]): Box[] {
  const [w, d] = [Math.max(...corners.map(({ x }) => x)), Math.max(...corners.map(({ y }) => y))];
  return cutsOf(corners).map(({ x0, x1, y0, y1 }) => ({ x0: x0 <= 0 ? -Infinity : x0, x1: x1 >= w ? Infinity : x1, y0: y0 <= 0 ? -Infinity : y0, y1: y1 >= d ? Infinity : y1 }));
}

/** Everything round the room that is no floor: what its outline leaves out, and what lies past each side of its box. */
export function wallsOf(corners: readonly RoomCorner[]): Box[] {
  const [w, d] = [Math.max(...corners.map(({ x }) => x)), Math.max(...corners.map(({ y }) => y))];
  const all = { x0: -Infinity, x1: Infinity, y0: -Infinity, y1: Infinity };
  return [...openCuts(corners), { ...all, x1: 0 }, { ...all, x0: w }, { ...all, y1: 0 }, { ...all, y0: d }];
}

/** Every step that would put `box` in `cut`. */
const stepsInto = (box: Box, cut: Box): Box => ({ x0: cut.x0 - box.x1, x1: cut.x1 - box.x0, y0: cut.y0 - box.y1, y1: cut.y1 - box.y0 });

/**
 * As much of a step as these boxes can take together with none of them ending past an inner wall, along it where
 * it goes no further in. One that already stands past it may go anywhere, and one within the wall's thickness no
 * deeper. The walls of the box round the room are the caller's.
 */
export function stepInside(by: Shift, boxes: readonly Box[], corners: readonly RoomCorner[]): Shift {
  const barred = openCuts(corners).flatMap((cut) =>
    boxes.flatMap((box) => {
      const no = stepsInto(box, cut);
      const deep = Math.min(-no.x0, no.x1, -no.y0, no.y1);
      if (deep > INTO_WALL_M) return [];
      const stop = (edge: number) => (deep > 0 && Math.abs(edge) === deep ? 0 : edge);
      return [{ x0: stop(no.x0), x1: stop(no.x1), y0: stop(no.y0), y1: stop(no.y1) }];
    }),
  );
  const between = (pick: (...of: number[]) => number) => ({ x: pick(0, by.x), y: pick(0, by.y) });
  return barred.length === 0 ? by : (nearestStep(by, between(Math.min), between(Math.max), barred) ?? { x: 0, y: 0 });
}

/** The shortest way for all of these to stand in the room whole as they are to each other, or null where it has no
 *  place for them. */
export function shiftAllInside(boxes: readonly Box[], corners: readonly RoomCorner[]): Shift | null {
  const [w, d] = [Math.max(...corners.map(({ x }) => x)), Math.max(...corners.map(({ y }) => y))];
  // Down to the millimetre, inward.
  const least = (v: number) => Math.ceil(v * 1000 - EDGE_M) / 1000 + 0;
  const lo = { x: least(Math.max(...boxes.map(({ x0 }) => -x0))), y: least(Math.max(...boxes.map(({ y0 }) => -y0))) };
  const hi = { x: -least(Math.max(...boxes.map(({ x1 }) => x1 - w))), y: -least(Math.max(...boxes.map(({ y1 }) => y1 - d))) };
  if (lo.x > hi.x + EDGE_M || lo.y > hi.y + EDGE_M) return null;
  const by = { x: Math.min(Math.max(0, lo.x), hi.x), y: Math.min(Math.max(0, lo.y), hi.y) };
  return nearestStep(by, lo, hi, openCuts(corners).flatMap((cut) => boxes.map((box) => stepsInto(box, cut))));
}

/** The same for one. */
export const shiftInside = (box: Box, corners: readonly RoomCorner[]): Shift | null => shiftAllInside([box], corners);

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

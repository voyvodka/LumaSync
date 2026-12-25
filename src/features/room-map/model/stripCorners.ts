import {
  MAX_STRIP_CORNERS,
  type RoomCorner,
  type RoomMapConfig,
  resolveStripCorners,
  resolveStripRises,
  resolveStripWrap,
  storedStripRises,
  type StripPoint,
  stripPath,
  stripPointsApart,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { insideRoom } from "./roomFootprint";
import { nearestWall } from "./stripWall";

export interface StripLeg {
  a: StripPoint;
  b: StripPoint;
  length: number;
}

export function legsThrough(points: readonly StripPoint[]): StripLeg[] {
  return points.slice(1).map((b, i) => ({ a: points[i]!, b, length: stripPointsApart(points[i]!, b) }));
}

/** The straight runs between a strip's start, its corners and its end, in order, heights over its start. */
export function stripLegs(strip: UsbStripPlacement): StripLeg[] {
  return legsThrough(stripPath(strip));
}

export function longestLeg(strip: UsbStripPlacement): number {
  const legs = stripLegs(strip);
  return legs.reduce((best, leg, i) => (leg.length > legs[best]!.length ? i : best), 0);
}

/** How the strip's LEDs fall across its legs, by length, adding up to its LED count. */
export function ledsPerLeg(legs: readonly StripLeg[], ledCount: number): number[] {
  const total = legs.reduce((sum, leg) => sum + leg.length, 0);
  if (total < 1e-9) return legs.map((_, i) => (i === 0 ? ledCount : 0));
  let walked = 0;
  let given = 0;
  return legs.map((leg) => {
    walked += leg.length;
    const upTo = Math.round((walked / total) * ledCount);
    const count = upTo - given;
    given = upTo;
    return count;
  });
}

/** Bent, or with a height for each point: its points are where the user put them. */
export const isShapedStrip = (strip: UsbStripPlacement): boolean => resolveStripCorners(strip).length > 0 || resolveStripRises(strip) !== null;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The strip with a corner put on leg `leg` (0 is the one from its start) at `at`, held to that leg and
 * as high as it is there; without `at`, in its middle, and without `leg` on the longest. `null` once it
 * has as many corners as it may, and round a pole.
 */
export function addStripCorner<T extends UsbStripPlacement>(strip: T, leg?: number, at?: RoomCorner): T | null {
  const corners = resolveStripCorners(strip);
  if (corners.length >= MAX_STRIP_CORNERS || resolveStripWrap(strip)) return null;
  const index = leg ?? longestLeg(strip);
  const on = stripLegs(strip)[index];
  if (!on) return null;
  const dx = on.b.x - on.a.x;
  const dy = on.b.y - on.a.y;
  // Across the floor: a point on the plan says nothing of how high up a leg it is.
  const across = Math.hypot(dx, dy);
  const k = at && across > 1e-9 ? Math.min(1, Math.max(0, ((at.x - on.a.x) * dx + (at.y - on.a.y) * dy) / (across * across))) : 0.5;
  const corner = { x: mm(on.a.x + dx * k), y: mm(on.a.y + dy * k) };
  const rises = stripPath(strip).slice(1).map((p) => p.z);
  return {
    ...strip,
    corners: [...corners.slice(0, index), corner, ...corners.slice(index)],
    ...storedStripRises(strip, [...rises.slice(0, index), on.a.z + (on.b.z - on.a.z) * k, ...rises.slice(index)]),
  };
}

type OutlinedRoom = Pick<RoomMapConfig, "footprint" | "dimensions">;

/** How far a strip taken on past its end runs, in steps: far enough to see and to take hold of. */
const RUN_ON_STEPS = 6;
const RUN_ON_STEP_M = 0.05;

/** Where a strip goes on to past its end: the way it ran, or along the wall it goes up, else back; between
 *  walls nearer than that on both sides, as far as the longer of the two is free. */
function runOn(strip: UsbStripPlacement, room: OutlinedRoom): RoomCorner {
  const { endX: x, endY: y } = strip;
  const across = [...stripLegs(strip)].reverse().find(({ a, b }) => Math.hypot(b.x - a.x, b.y - a.y) > 1e-3);
  const length = across ? Math.hypot(across.b.x - across.a.x, across.b.y - across.a.y) : 1;
  const ran = across && { x: (across.b.x - across.a.x) / length, y: (across.b.y - across.a.y) / length };
  const way = ran ?? (nearestWall(room, x, y)?.alongX === false ? { x: 0, y: 1 } : { x: 1, y: 0 });
  // Step by step: a room may have a wall thinner than the whole run between two of its parts.
  const free = (side: 1 | -1) => {
    const points: RoomCorner[] = [];
    for (let n = 1; n <= RUN_ON_STEPS; n++) {
      const by = side * n * RUN_ON_STEP_M;
      const next = { x: mm(x + way.x * by), y: mm(y + way.y * by) };
      if (!insideRoom([next], room)) break;
      points.push(next);
    }
    return points;
  };
  const [on, back] = [free(1), free(-1)];
  const points = on.length >= back.length ? on : back;
  return points[points.length - 1] ?? { x: mm(x - way.x * RUN_ON_STEP_M), y: mm(y - way.y * RUN_ON_STEP_M) };
}

/**
 * The strip with its next corner after the point `point`, and the point to take hold of then. After its
 * end that end becomes the corner, as high as it is, and a new one runs on from it: up a shelf's side and
 * back along the next board has both points on one spot of the plan, where no leg can be bent. `null`
 * once it has as many corners as it may.
 */
export function continueStrip<T extends UsbStripPlacement>(strip: T, point: number, room: OutlinedRoom): { strip: T; point: number } | null {
  const corners = resolveStripCorners(strip);
  if (point <= corners.length) {
    const bent = addStripCorner(strip, point);
    return bent && { strip: bent, point: point + 1 };
  }
  if (corners.length >= MAX_STRIP_CORNERS) return null;
  const end = { x: strip.endX, y: strip.endY };
  const on = runOn(strip, room);
  const rises = stripPath(strip).slice(1).map((p) => p.z);
  return {
    strip: { ...strip, corners: [...corners, end], endX: on.x, endY: on.y, ...storedStripRises(strip, [...rises, ...rises.slice(-1)]) },
    point: corners.length + 2,
  };
}

/** The strip without its corner `index`; the last one gone leaves it straight. */
export function removeStripCorner<T extends UsbStripPlacement>(strip: T, index: number): T {
  const corners = resolveStripCorners(strip).filter((_, i) => i !== index);
  const rises = stripPath(strip).slice(1).map((p) => p.z);
  return { ...strip, corners: corners.length > 0 ? corners : null, ...storedStripRises(strip, rises.filter((_, i) => i !== index)) };
}

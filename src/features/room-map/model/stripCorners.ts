import {
  MAX_STRIP_CORNERS,
  type RoomCorner,
  resolveStripCorners,
  storedStripRises,
  type StripPoint,
  stripPath,
  stripPointsApart,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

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

const mm = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The strip with a corner put on leg `leg` (0 is the one from its start) at `at`, held to that leg and
 * as high as it is there; without `at`, in its middle, and without `leg` on the longest. `null` once it
 * has as many corners as it may.
 */
export function addStripCorner<T extends UsbStripPlacement>(strip: T, leg?: number, at?: RoomCorner): T | null {
  const corners = resolveStripCorners(strip);
  if (corners.length >= MAX_STRIP_CORNERS) return null;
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

/** The strip without its corner `index`; the last one gone leaves it straight. */
export function removeStripCorner<T extends UsbStripPlacement>(strip: T, index: number): T {
  const corners = resolveStripCorners(strip).filter((_, i) => i !== index);
  const rises = stripPath(strip).slice(1).map((p) => p.z);
  return { ...strip, corners: corners.length > 0 ? corners : null, ...storedStripRises(strip, rises.filter((_, i) => i !== index)) };
}

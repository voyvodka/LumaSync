import {
  type RoomMapConfig,
  resolveStripCorners,
  resolveStripDensity,
  resolveStripMountHeight,
  storedStripRises,
  type StripPoint,
  stripPath,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { ledsPerLeg, legsThrough, type StripLeg } from "./stripCorners";
import { defaultStripHeight } from "./stripWall";

type HeightRoom = Pick<RoomMapConfig, "footprint" | "dimensions">;

/** How wide the tape is, so the highest one still lies under the ceiling. */
export const TAPE_WIDTH_M = 0.012;
/** A run and its tape this close are one length: under a centimetre no one can measure or cut. */
const SAME_LENGTH_M = 0.01;

const mm = (v: number) => Math.round(v * 1000) / 1000;
const ceilingOf = (room: HeightRoom) => room.dimensions.heightMeters - TAPE_WIDTH_M;

/** The strip's start over the floor: its own height, or where one without is drawn. */
export function stripStartHeight(room: HeightRoom, strip: UsbStripPlacement): number {
  return resolveStripMountHeight(strip) ?? defaultStripHeight(room, strip);
}

/** The run as it is drawn, each point's height over the floor and held between it and the ceiling: a
 *  ceiling lowered since leaves the stored height as it was. */
export function drawnStripPath(room: HeightRoom, strip: UsbStripPlacement): StripPoint[] {
  const start = stripStartHeight(room, strip);
  return stripPath(strip).map((p) => ({ ...p, z: Math.min(Math.max(start + p.z, 0), ceilingOf(room)) }));
}

/** How far over and under its start a strip's end may be put. */
export function stripRiseRoom(room: HeightRoom, strip: UsbStripPlacement): { from: number; to: number } {
  const start = stripStartHeight(room, strip);
  return { from: -start, to: ceilingOf(room) - start };
}

/** Where the start can stand with every other point still in the room. */
export function stripStartRange(room: HeightRoom, strip: UsbStripPlacement): { min: number; max: number } {
  const rises = stripPath(strip).map((p) => p.z);
  const min = mm(Math.max(0, -Math.min(...rises)));
  return { min, max: Math.max(min, mm(room.dimensions.heightMeters - Math.max(...rises))) };
}

/**
 * The strip with its point `index` (0 its start) put `height` over the floor, the others where they were.
 * The start's own height is written with the first one: left to where the strip lies, it could change
 * under the shape.
 */
export function withPointHeight<T extends UsbStripPlacement>(room: HeightRoom, strip: T, index: number, height: number): T {
  const start = stripStartHeight(room, strip);
  const heights = stripPath(strip).map((p) => start + p.z);
  heights[index] = height;
  const [from = height, ...rest] = heights;
  return { ...strip, mountHeightMeters: mm(from), ...storedStripRises(strip, rest.map((z) => z - from)) };
}

/** The fields an edit of the strip's shape changes, for a patch: the rest may be another writer's. */
export function stripShapePatch({ corners, rises }: UsbStripPlacement): Pick<UsbStripPlacement, "corners" | "rises"> {
  return { corners: corners ?? null, ...(rises === undefined ? {} : { rises }) };
}

/** Straight from its start to its end, which stays as high as it was. */
export function straightened<T extends UsbStripPlacement>(strip: T): T {
  return { ...strip, corners: null, ...storedStripRises(strip, stripPath(strip).slice(-1).map((end) => end.z)) };
}

/** The strip's points on the same spot of the plan as its point `index`, itself among them: the highest
 *  first, and of two as high a corner before an end, which is the one just brought there to be raised. */
export function pointsAt(strip: UsbStripPlacement, index: number): number[] {
  const points = stripPath(strip);
  const at = points[index];
  if (!at) return [];
  const isEnd = (i: number) => Number(i === 0 || i === points.length - 1);
  return points.flatMap((p, i) => (Math.hypot(p.x - at.x, p.y - at.y) < 1e-3 ? [i] : [])).sort((a, b) => points[b]!.z - points[a]!.z || isEnd(a) - isEnd(b));
}

/** The number of its last point: 0 is its start, the corners after it. */
export const lastPoint = (strip: UsbStripPlacement): number => resolveStripCorners(strip).length + 1;

export interface TapeLay {
  taped: { leg: StripLeg; leds: number }[];
  /** The run past the tape's end. */
  bare: StripLeg[];
  /** The tape past the run's end. */
  spare: { metres: number; leds: number } | null;
}

/** The tape's LEDs along a run, at the tape's own spacing when it is known: a run longer than the tape
 *  stays bare at its end, a shorter one leaves tape over. */
export function layTape(legs: readonly StripLeg[], ledCount: number, density: number | undefined): TapeLay {
  const run = legs.reduce((sum, leg) => sum + leg.length, 0);
  const tape = density === undefined ? run : ledCount / density;
  const share = (on: readonly StripLeg[], leds: number) => {
    const counts = ledsPerLeg(on, leds);
    return on.map((leg, i) => ({ leg, leds: counts[i]! }));
  };
  if (density === undefined || Math.abs(run - tape) <= SAME_LENGTH_M) return { taped: share(legs, ledCount), bare: [], spare: null };
  if (tape > run) {
    const leds = Math.min(ledCount, Math.round(run * density));
    return { taped: share(legs, leds), bare: [], spare: { metres: tape - run, leds: ledCount - leds } };
  }
  const on: StripLeg[] = [];
  const bare: StripLeg[] = [];
  let left = tape;
  for (const leg of legs) {
    if (left <= 1e-6) bare.push(leg);
    else if (leg.length <= left) on.push(leg);
    else {
      const k = left / leg.length;
      const { a, b } = leg;
      const end = { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k };
      on.push(...legsThrough([a, end]));
      bare.push(...legsThrough([end, b]));
    }
    left -= leg.length;
  }
  return { taped: share(on, ledCount), bare, spare: null };
}

/** How long the drawn run is and how much of it the tape misses, or less than 0 for tape over; none
 *  without a density or where the two agree. */
export function stripTapeGap(room: HeightRoom, strip: UsbStripPlacement): { run: number; missing: number } | undefined {
  const density = resolveStripDensity(strip);
  if (density === undefined) return undefined;
  const run = legsThrough(drawnStripPath(room, strip)).reduce((sum, leg) => sum + leg.length, 0);
  const missing = run - strip.ledCount / density;
  return Math.abs(missing) <= SAME_LENGTH_M ? undefined : { run, missing };
}

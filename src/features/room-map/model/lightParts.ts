// A light from its first LED or zone to its last, as a straight bar shows it, and the stretch of it that is chosen.
// Places are in ten-thousandths of its length, as a painting has them (`shared/contracts/painting.ts`).
import { buildLedSequence } from "@/features/calibration/model/indexMapping";
import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import type { LedCalibrationConfig, LedSegmentKey } from "@/shared/contracts/calibration";
import { PAINT_LENGTH, type Stretch } from "@/shared/contracts/painting";
import type { StripTape } from "@/shared/contracts/strips";
import { clamp } from "@/shared/lib/math";
import { secondLap, zigzagOf } from "@/features/strips/model/stripLaps";
import { readTape } from "@/features/strips/model/stripTape";

export interface Reach {
  from: Stretch["from"];
  to: Stretch["to"];
}

/** A side of the screen a strip runs along, a line of one that lies to and fro, or a lamp's zone, both counted from 1. */
export type LightSide = Reach & { name: LedSegmentKey | number };

export interface LightParts {
  /** LEDs or zones. */
  count: number;
  /** Each part is a zone, chosen whole. */
  isZoned: boolean;
  sides: readonly LightSide[];
}

const edgeOf = (part: number, count: number) => Math.round((part * PAINT_LENGTH) / count);

/** A strip by its layout, its sides in the order of the wire: one begun in the middle of a side has that side twice. Null
 *  without one, since nobody has said where it ends. */
export function stripParts(stored: LedCalibrationConfig | null | undefined, saved?: StripTape | null): LightParts | null {
  const layout = normalizeLedCalibrationConfig(stored ?? undefined);
  const tape = readTape(saved);
  const zigzag = layout && zigzagOf(layout, tape);
  if (zigzag && zigzag.leds >= 2) {
    const sides = Array.from({ length: zigzag.lines }, (_, line): LightSide => {
      const edge = (at: number) => edgeOf(Math.min(at * zigzag.perLine, zigzag.leds), zigzag.leds);
      return { name: line + 1, from: edge(line), to: edge(line + 1) };
    });
    return { count: zigzag.leds, isZoned: false, sides };
  }
  const second = layout && secondLap(layout, tape);
  const order = layout ? [...buildLedSequence(layout), ...(second ? buildLedSequence(second.layout).slice(0, second.leds) : [])] : [];
  if (order.length < 2) return null;
  const sides: LightSide[] = [];
  order.forEach(({ segment }, at) => {
    const last = sides[sides.length - 1];
    const to = edgeOf(at + 1, order.length);
    if (last?.name === segment) last.to = to;
    else sides.push({ name: segment, from: edgeOf(at, order.length), to });
  });
  return { count: order.length, isZoned: false, sides };
}

/** A lamp with several colours at once; null for one with a single one. */
export function zoneParts(count: number): LightParts | null {
  if (count < 2) return null;
  return { count, isZoned: true, sides: Array.from({ length: count }, (_, at) => ({ name: at + 1, from: edgeOf(at, count), to: edgeOf(at + 1, count) })) };
}

/** The nearest edge between two parts to a place on the light. */
export const edgeAt = (place: number, { count }: LightParts): number => edgeOf(Math.round((clamp(place, 0, PAINT_LENGTH) * count) / PAINT_LENGTH), count);

/** The same, but caught by a corner, or by the edge of a colour, within `catches`. A colour from another LED count ends
 *  within an LED: the edge beside it is taken, so a stretch always has one. */
export function caughtAt(place: number, parts: LightParts, colours: readonly Reach[], catches: number): number {
  const edges = [...parts.sides, ...colours].flatMap(({ from, to }) => [edgeAt(from, parts), edgeAt(to, parts)]);
  const [near] = edges.map((edge) => ({ edge, off: Math.abs(edge - place) })).sort((a, b) => a.off - b.off);
  return near && near.off <= catches ? near.edge : edgeAt(place, parts);
}

export const sideAt = (place: number, { sides }: LightParts): LightSide => sides.find(({ to }) => place < to) ?? sides[sides.length - 1]!;

export const isSameReach = (a: Reach | null, b: Reach | null) => a?.from === b?.from && a?.to === b?.to;

/** From one place to the other, a part long at least; null for the whole light. */
export function reachBetween(a: number, b: number, parts: LightParts): Reach | null {
  const [from, to] = a < b ? [a, b] : [b, a];
  if (to > from) return from === 0 && to === PAINT_LENGTH ? null : { from, to };
  const at = Math.min(Math.round((from * parts.count) / PAINT_LENGTH), parts.count - 1);
  return { from: edgeOf(at, parts.count), to: edgeOf(at + 1, parts.count) };
}

/** Which parts a stretch has, the first counted from 0. */
export function partsIn({ from, to }: Reach, { count }: LightParts): { first: number; last: number } {
  const first = Math.min(Math.round((from * count) / PAINT_LENGTH), count - 1);
  return { first, last: Math.max(first, Math.round((to * count) / PAINT_LENGTH) - 1) };
}

/** A step of the keys: the stretch moved by `by` parts, or its end alone. It stays on the light and a part long. */
export function stepped(reach: Reach, by: number, parts: LightParts, isLength: boolean): Reach {
  const { first, last } = partsIn(reach, parts);
  const [min, max] = isLength ? [first - last, parts.count - 1 - last] : [-first, parts.count - 1 - last];
  const step = clamp(by, min, max);
  return { from: edgeOf(isLength ? first : first + step, parts.count), to: edgeOf(last + step + 1, parts.count) };
}

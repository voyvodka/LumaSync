// What the page does with a painting (`shared/contracts/painting.ts`): one stretch more or less, the look of each
// part of a light, and what a Hue lamp is painted under.
import { normalizePainted, PAINT_LENGTH, type Painted, type PaintLook, type Stretch } from "@/shared/contracts/painting";

/** `list` without what is between `from` and `to`. */
function bare(list: readonly Stretch[], from: number, to: number): Stretch[] {
  const rest = list.flatMap((one) => [{ ...one, to: Math.min(one.to, from) }, { ...one, from: Math.max(one.from, to) }]);
  return rest.filter((one) => one.from < one.to);
}

/**
 * `painted` with a stretch of the light `key` in `look`, or in the colour of all again with `null`. What was painted
 * last wins. With nothing left it is `{}`, which as a request takes the painting back. Null for one that is broken or
 * would go over a limit, as the middle of a stretch taken out may too: it leaves two.
 */
export function tryPaint(before: Painted, key: string, look: PaintLook | null, from = 0, to = PAINT_LENGTH): Painted | null {
  if (!Number.isInteger(from) || !Number.isInteger(to)) return null;
  const { [key]: own = [], ...others } = before;
  const left = bare(own, from, to);
  const list = look ? [...left, { ...look, from, to }] : left;
  const after = normalizePainted(list.length > 0 ? { ...others, [key]: list } : others) ?? {};
  // What was laid is there, and every light still is.
  const isLaid = !look || paintedBetween(after[key], from, to);
  const lights = Object.keys(others).length + (list.length > 0 ? 1 : 0);
  return isLaid && Object.keys(after).length === lights ? after : null;
}

/** The same, where one that cannot be laid changes nothing. */
export function paint(before: Painted | null | undefined, key: string, look: PaintLook | null, from = 0, to = PAINT_LENGTH): Painted {
  const known = normalizePainted(before) ?? {};
  return tryPaint(known, key, look, from, to) ?? known;
}

const paintedBetween = (list: readonly Stretch[] = [], from: number, to: number) => from < to && list.some((one) => one.from <= from && to <= one.to);

/**
 * The look of each of the `parts` of a light, in their order on it: LEDs, zones, panels. `null` for the colour of
 * all. A part belongs to the stretch its middle is in.
 */
export function paintedParts(painted: Painted | null | undefined, key: string, parts: number): (PaintLook | null)[] {
  const stretches = painted?.[key] ?? [];
  return Array.from({ length: parts }, (_, part) => {
    const middle = (2 * part + 1) * PAINT_LENGTH;
    const own = stretches.find(({ from, to }) => from * 2 * parts <= middle && middle < to * 2 * parts);
    if (!own) return null;
    const { from: _from, to: _to, ...look } = own;
    return look;
  });
}

/** What a Hue lamp is painted under: the lamp itself, not its channel or its area, so both may be made anew. A
 *  channel of two lamps is neither's (`segmentOf`), and has the colour of all. */
export function huePaintKey(lightKey: string | null | undefined): string | null {
  const service = /^([^:+]+):\d+$/.exec(lightKey ?? "")?.[1];
  return service === undefined ? null : `hue:${service}`;
}

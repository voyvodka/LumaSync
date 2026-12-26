// The colour of each light in the list under Solid: its own where it is painted, else that of all.
import { isSamePainted, normalizePainted, PAINT_LENGTH, type Painted, type PaintLook } from "@/shared/contracts/painting";
import { type Rgb, rgbToHex } from "@/shared/lib/color";
import { paint, tryPaint } from "@/shared/lib/painting";

import type { Reach } from "./lightParts";

const WHOLE: Reach = { from: 0, to: PAINT_LENGTH };

/** What a light has of its own, or a stretch of it, by its middle where it has several colours; null with none. */
export function ownLook(painted: Painted | null | undefined, key: string, { from, to }: Reach = WHOLE): PaintLook | null {
  const own = (painted?.[key] ?? []).filter((one) => one.from < to && one.to > from);
  const middle = (from + to) / 2;
  const found = own.find((one) => one.from <= middle && middle < one.to) ?? own[0];
  if (!found) return null;
  const { from: _from, to: _to, ...look } = found;
  return look;
}

/** `step` for each of these lights; null as soon as one of them can take no more, so nothing is done to half of them. */
const eachOf = (painted: Painted | null | undefined, keys: readonly string[], step: (now: Painted, key: string) => Painted | null) =>
  keys.reduce<Painted | null>((now, key) => now && step(now, key), normalizePainted(painted) ?? {});

/** These lights whole, or that stretch of them, in `colour`, each as bright as it was; null where a limit is in the way. */
export function colourLights(painted: Painted | null | undefined, keys: readonly string[], colour: Pick<PaintLook, "r" | "g" | "b" | "kelvin">, reach: Reach = WHOLE): Painted | null {
  return eachOf(painted, keys, (now, key) => {
    const share = ownLook(now, key, reach)?.share;
    return tryPaint(now, key, share === undefined ? colour : { ...colour, share }, reach.from, reach.to);
  });
}

/** These lights, or that stretch of them, at `share` percent of everybody's brightness, in the colours they have; null
 *  where a limit is in the way. */
export function dimLights(painted: Painted | null | undefined, keys: readonly string[], share: number, all: Pick<PaintLook, "r" | "g" | "b" | "kelvin">, { from, to }: Reach = WHOLE): Painted | null {
  const isOfAll = (look: PaintLook) => isSamePainted(paint({}, "one", look), paint({}, "one", all));
  return eachOf(painted, keys, (now, key) => {
    const own = (now[key] ?? []).filter((one) => one.from < to && one.to > from);
    const reached = own.map(({ from: a, to: b, share: _was, ...look }) => ({ look, from: Math.max(a, from), to: Math.min(b, to) }));
    // Back at everybody's brightness, what has everybody's colour goes along with that again.
    if (share >= 100) return reached.reduce<Painted | null>((laid, one) => laid && tryPaint(laid, key, isOfAll(one.look) ? null : one.look, one.from, one.to), now);
    return reached.reduce<Painted | null>((laid, one) => laid && tryPaint(laid, key, { ...one.look, share }, one.from, one.to), tryPaint(now, key, { ...all, share }, from, to));
  });
}

/** These lights, or that stretch of them, in the colour of all again; null where a limit is in the way. */
export function likeTheOthers(painted: Painted | null | undefined, keys: readonly string[], { from, to }: Reach = WHOLE): Painted | null {
  return eachOf(painted, keys, (now, key) => tryPaint(now, key, null, from, to));
}

/** A CSS background for what a light has of its own, over the colour of all where it has none; null with none. */
export function ownBackground(painted: Painted | null | undefined, key: string | null, all: Rgb): { css: string; isWhole: boolean } | null {
  const own = key === null ? undefined : painted?.[key];
  if (!own || own.length === 0) return null;
  const [first] = own;
  if (own.length === 1 && first!.from === 0 && first!.to === PAINT_LENGTH) return { css: rgbToHex(first!), isWhole: true };
  const percent = (at: number) => `${(at / PAINT_LENGTH) * 100}%`;
  const stops: string[] = [];
  let at = 0;
  for (const { from, to, ...look } of own) {
    if (from > at) stops.push(`${rgbToHex(all)} ${percent(at)} ${percent(from)}`);
    stops.push(`${rgbToHex(look)} ${percent(from)} ${percent(to)}`);
    at = to;
  }
  if (at < PAINT_LENGTH) stops.push(`${rgbToHex(all)} ${percent(at)} 100%`);
  return { css: `linear-gradient(90deg, ${stops.join(", ")})`, isWhole: false };
}

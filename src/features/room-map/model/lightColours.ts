// The colour of each light in the list under Solid: its own where it is painted, else that of all.
import { PAINT_LENGTH, type Painted, type PaintLook } from "@/shared/contracts/painting";
import { type Rgb, rgbToHex } from "@/shared/lib/color";
import { paint } from "@/shared/lib/painting";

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

/** These lights whole, or that stretch of them, in `colour`, each as bright as it was. */
export function colourLights(painted: Painted | null | undefined, keys: readonly string[], colour: Pick<PaintLook, "r" | "g" | "b" | "kelvin">, reach: Reach = WHOLE): Painted {
  return keys.reduce<Painted>((all, key) => {
    const share = ownLook(all, key, reach)?.share;
    return paint(all, key, share === undefined ? colour : { ...colour, share }, reach.from, reach.to);
  }, painted ?? {});
}

/** These lights, or that stretch of them, at `share` percent of everybody's brightness, in the colours they have. */
export function dimLights(painted: Painted | null | undefined, keys: readonly string[], share: number, all: Pick<PaintLook, "r" | "g" | "b" | "kelvin">, { from, to }: Reach = WHOLE): Painted {
  const at = ({ share: _was, ...look }: PaintLook): PaintLook => (share < 100 ? { ...look, share } : look);
  return keys.reduce<Painted>((now, key) => {
    const own = (now[key] ?? []).filter((one) => one.from < to && one.to > from);
    // Nothing of its own, and as bright as everybody.
    if (own.length === 0 && share >= 100) return now;
    return own.reduce<Painted>((laid, { from: a, to: b, ...look }) => paint(laid, key, at(look), Math.max(a, from), Math.min(b, to)), paint(now, key, at(all), from, to));
  }, painted ?? {});
}

/** These lights, or that stretch of them, in the colour of all again. */
export function likeTheOthers(painted: Painted | null | undefined, keys: readonly string[], { from, to }: Reach = WHOLE): Painted {
  return keys.reduce<Painted>((all, key) => paint(all, key, null, from, to), painted ?? {});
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

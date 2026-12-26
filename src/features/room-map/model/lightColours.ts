// The colour of each light in the list under Solid: its own where it is painted, else that of all.
import { isSamePainted, PAINT_LENGTH, type Painted, type PaintLook } from "@/shared/contracts/painting";
import { type Rgb, rgbToHex } from "@/shared/lib/color";
import { paint, paintedParts } from "@/shared/lib/painting";

/** What a light has of its own, by its middle where it has several colours; null with none. */
export function ownLook(painted: Painted | null | undefined, key: string): PaintLook | null {
  const [middle] = paintedParts(painted, key, 1);
  const first = painted?.[key]?.[0];
  return middle ?? (first ? { r: first.r, g: first.g, b: first.b, kelvin: first.kelvin, share: first.share } : null);
}

const without = <K extends keyof PaintLook>(look: PaintLook, field: K): PaintLook => {
  const { [field]: _gone, ...rest } = look;
  return rest as PaintLook;
};

/** These lights whole in `colour`, each as bright as it was. */
export function colourLights(painted: Painted | null | undefined, keys: readonly string[], colour: Pick<PaintLook, "r" | "g" | "b" | "kelvin">): Painted {
  return keys.reduce<Painted>((all, key) => {
    const share = ownLook(all, key)?.share;
    return paint(all, key, share === undefined ? colour : { ...colour, share });
  }, painted ?? {});
}

/** These lights at `share` percent of everybody's brightness, in the colours they have. */
export function dimLights(painted: Painted | null | undefined, keys: readonly string[], share: number, all: Pick<PaintLook, "r" | "g" | "b" | "kelvin">): Painted {
  const at = (look: PaintLook) => (share < 100 ? { ...look, share } : without(look, "share"));
  return keys.reduce<Painted>((now, key) => {
    const own = now[key] ?? [];
    // Nothing of its own, and as bright as everybody.
    if (own.length === 0 && share >= 100) return now;
    const laid = own.reduce<Painted>((so, { from, to, ...look }) => paint(so, key, at(look), from, to), paint(now, key, at(all)));
    // Back at everybody's brightness in everybody's colour, it goes along with that again.
    return share >= 100 && isSamePainted({ [key]: laid[key] ?? [] }, paint({}, key, all)) ? paint(laid, key, null) : laid;
  }, painted ?? {});
}

/** These lights in the colour of all again. */
export function likeTheOthers(painted: Painted | null | undefined, keys: readonly string[]): Painted {
  return keys.reduce<Painted>((all, key) => paint(all, key, null), painted ?? {});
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

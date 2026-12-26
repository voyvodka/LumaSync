// Lights in colours of their own under Solid. Rust: `commands/lighting_mode/painting.rs`; what both make of a
// painting is in `__tests__/fixtures/painting.parity.json`. See docs/architecture/device-output.md.

/** The length of every light, whatever it is made of: a stretch says from where to where in ten-thousandths of it. */
export const PAINT_LENGTH = 10_000;

/** A light, or a painting, that goes over one of these is left out whole. */
export const PAINT_LIMITS = { stretchesOfALight: 32, stretches: 64, keyLength: 80 } as const;

const KELVIN = { min: 2000, max: 6500 } as const;

/** The colour of a stretch. */
export interface PaintLook {
  r: number;
  g: number;
  b: number;
  /** A white: r, g and b are derived from it, as Solid's own are. */
  kelvin?: number;
  /** How bright beside everybody's brightness, in whole percents. Absent for 100. */
  share?: number;
}

/** `from` up to and without `to`, whole numbers in 0–`PAINT_LENGTH`. The first LED on the wire is at 0. */
export interface Stretch extends PaintLook {
  from: number;
  to: number;
}

/**
 * The painted lights: a strip and a light of a brand by its row's `id`, a Hue lamp by `huePaintKey`. Sorted and
 * without an overlap, and sparse: what is in no stretch has the colour of all.
 */
export type Painted = Readonly<Record<string, readonly Stretch[]>>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const clamped = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

/** By code point, as Rust sorts its keys. */
function byKey([a]: readonly [string, unknown], [b]: readonly [string, unknown]): number {
  const [left, right] = [Array.from(a), Array.from(b)];
  const at = left.findIndex((char, i) => char !== right[i]);
  if (at < 0) return left.length - right.length;
  return right[at] === undefined ? 1 : left[at]!.codePointAt(0)! - right[at].codePointAt(0)!;
}

function readStretch(value: unknown): Stretch | null {
  if (!isRecord(value)) return null;
  const { from, to, r, g, b, kelvin, share } = value;
  const isPlace = (at: unknown): at is number => Number.isInteger(at) && (at as number) >= 0 && (at as number) <= PAINT_LENGTH;
  if (!isPlace(from) || !isPlace(to) || from >= to || !isNumber(r) || !isNumber(g) || !isNumber(b)) return null;
  const byte = (channel: number) => Math.floor(clamped(channel, 0, 255));
  const percent = isNumber(share) ? Math.round(clamped(share, 0, 100)) : 100;
  return {
    from,
    to,
    r: byte(r),
    g: byte(g),
    b: byte(b),
    ...(isNumber(kelvin) ? { kelvin: Math.round(clamped(kelvin, KELVIN.min, KELVIN.max)) } : {}),
    ...(percent < 100 ? { share: percent } : {}),
  };
}

/** A white is its temperature: the r, g and b beside it are only what is derived from it. */
function isSameLook(a: PaintLook, b: PaintLook): boolean {
  if ((a.share ?? 100) !== (b.share ?? 100)) return false;
  if (a.kelvin != null || b.kelvin != null) return a.kelvin === b.kelvin;
  return a.r === b.r && a.g === b.g && a.b === b.b;
}

/** `list` with `next` laid over it. What was painted last wins. */
function over(list: readonly Stretch[], next: Stretch): Stretch[] {
  const rest = list.flatMap((stretch) => [
    { ...stretch, to: Math.min(stretch.to, next.from) },
    { ...stretch, from: Math.max(stretch.from, next.to) },
  ]);
  const laid = [...rest, next].filter((stretch) => stretch.from < stretch.to).sort((a, b) => a.from - b.from);
  return laid.reduce<Stretch[]>((joined, stretch) => {
    const last = joined[joined.length - 1];
    if (last && last.to === stretch.from && isSameLook(last, stretch)) joined[joined.length - 1] = { ...last, to: stretch.to };
    else joined.push(stretch);
    return joined;
  }, []);
}

/**
 * A painting as sent or stored. `undefined` where none is named, which in a request leaves the one there is; `{}`
 * paints nothing, and takes it back. A broken stretch is left out alone.
 */
export function normalizePainted(input: unknown): Painted | undefined {
  if (!isRecord(input)) return undefined;
  const kept: [string, Stretch[]][] = [];
  let count = 0;
  for (const [key, list] of Object.entries(input).sort(byKey)) {
    if (key === "" || Array.from(key).length > PAINT_LIMITS.keyLength) continue;
    if (!Array.isArray(list) || list.length > PAINT_LIMITS.stretches) continue;
    const stretches = list.reduce<Stretch[]>((laid, value) => {
      const next = readStretch(value);
      return next ? over(laid, next) : laid;
    }, []);
    const isTooMuch = stretches.length > PAINT_LIMITS.stretchesOfALight || count + stretches.length > PAINT_LIMITS.stretches;
    if (stretches.length === 0 || isTooMuch) continue;
    count += stretches.length;
    kept.push([key, stretches]);
  }
  return Object.fromEntries(kept);
}

/** Whether both paint the same lights alike; none and an empty one are the same. */
export function isSamePainted(a: Painted | null | undefined, b: Painted | null | undefined): boolean {
  const [left, right] = [normalizePainted(a) ?? {}, normalizePainted(b) ?? {}];
  const keys = Object.keys(left);
  return (
    keys.length === Object.keys(right).length &&
    keys.every((key) => {
      const other = right[key];
      return other?.length === left[key]!.length && left[key]!.every((one, i) => one.from === other[i]!.from && one.to === other[i]!.to && isSameLook(one, other[i]!));
    })
  );
}

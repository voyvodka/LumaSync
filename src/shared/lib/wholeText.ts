/** One half of a character that takes two, without the other. Rust refuses all of a message that has one in it, so a
 *  file with it in the window's copy could not be saved any more. */
const HALVES = /\p{Surrogate}/gu;

export const withoutHalves = (text: string): string => text.replace(HALVES, "");

const characters = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** At most `most` characters as Rust and the bridge count them, and none cut in two as it is seen: `slice` and
 *  `maxLength` count otherwise and leave half an emoji at the end. */
export function cutText(text: string, most: number): string {
  const whole = withoutHalves(text);
  if (whole.length <= most) return whole;
  let [kept, count] = ["", 0];
  for (const { segment } of characters.segment(whole)) {
    count += Array.from(segment).length;
    if (count > most) break;
    kept += segment;
  }
  return kept || Array.from(whole).slice(0, most).join("");
}

/** The same value with no such half in any text or key of it, and the very same one where there is none. */
export function wellFormed<T>(value: T): T {
  return cleaned(value) as T;
}

function cleaned(value: unknown): unknown {
  if (typeof value === "string") return withoutHalves(value);
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    const items = value.map(cleaned);
    return items.some((item, i) => item !== value[i]) ? items : value;
  }
  const entries = Object.entries(value);
  const clean = entries.map(([key, one]) => [withoutHalves(key), cleaned(one)] as const);
  return clean.some(([key, one], i) => key !== entries[i]![0] || one !== entries[i]![1]) ? Object.fromEntries(clean) : value;
}

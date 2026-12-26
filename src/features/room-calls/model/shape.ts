// Reads what came in, field by field. Whatever is not as it should be is refused by its place, and never thrown past.
import { cutText } from "@/shared/lib/wholeText";

import { ID_MAX, NAME_MAX } from "./limits";
import { type At, refuse, type Size } from "./wire";

export type Read<T> = (value: unknown, at: string) => T;
type Shape = Record<string, Read<unknown>>;
export type Fields<S extends Shape> = { [K in keyof S]?: ReturnType<S[K]> };

const bad = (at: string): never => refuse("not_understood", { about: at });

const within =
  (least: number, most: number): Read<number> =>
  (value, at) =>
    typeof value === "number" && value >= least && value <= most ? value : bad(at);

/** Further than any room, and near enough for every sum with it to stay exact. */
export const metres = within(-1000, 1000);
export const degrees = within(-36_000, 36_000);
export const whole: Read<number> = (value, at) => (Number.isSafeInteger(value) && (value as number) >= 0 ? (value as number) : bad(at));
export const yesOrNo: Read<boolean> = (value, at) => (typeof value === "boolean" ? value : bad(at));

/** Half a character: no message with one in it is read on the other side. */
const HALF = /\p{Surrogate}/u;

export const text =
  (most: number, least = 1): Read<string> =>
  (value, at) =>
    typeof value === "string" && value.length >= least && value.length <= most && !HALF.test(value) ? value : bad(at);
export const id = text(ID_MAX);
export const word = text(40);

/** An emoji joined of several, which its joiners hold together; or what is no letter on a line and what turns those after
 *  it round. */
const JOINED_OR_UNSEEN = /(\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]*(?:\u200d\p{Extended_Pictographic}[\ufe0f\p{Emoji_Modifier}]*)+)|\p{Format}/gu;
/** What breaks a line, and the letters that show nothing. */
const BLANKS = /[\s\p{Control}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]+/gu;

/** A name as it can stand on a line; empty where nothing of it would be seen. */
export const cleaned = (name: string): string => cutText(name.replace(JOINED_OR_UNSEEN, (_all, joined?: string) => joined ?? "").replace(BLANKS, " ").trim(), NAME_MAX).trim();

/** Empty for none. One that only looks empty is refused. */
export const name: Read<string> = (value, at) => {
  if (typeof value !== "string" || Array.from(value).length > NAME_MAX) return bad(at);
  const seen = cleaned(value);
  return seen === "" && value !== "" ? bad(at) : seen;
};

export const oneOf =
  <T extends string>(...words: readonly T[]): Read<T> =>
  (value, at) =>
    words.includes(value as T) ? (value as T) : bad(at);

export const list =
  <T>(read: Read<T>, least: number, most: number): Read<T[]> =>
  (value, at) =>
    Array.isArray(value) && value.length >= least && value.length <= most ? value.map((one, i) => read(one, `${at}.${i}`)) : bad(at);

export const point: Read<At> = (value, at) => list(metres, 2, 2)(value, at) as At;
export const size: Read<Size> = (value, at) => list(metres, 3, 3)(value, at) as Size;
export const place: Read<[number, number, number]> = (value, at) => list(metres, 3, 3)(value, at) as [number, number, number];

export const record: Read<Record<string, unknown>> = (value, at) => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : bad(at));

/** The fields of `shape` that are there. Another one is passed over, or with `strict` refused: to pass it over would be
 *  to say done for what was not. */
export function fields<S extends Shape>(value: unknown, at: string, shape: S, strict = false): Fields<S> {
  const given = record(value, at);
  const under = (key: string) => (at === "" ? key : `${at}.${key}`);
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(given)) {
    if (Object.prototype.hasOwnProperty.call(shape, key)) out[key] = shape[key]!(given[key], under(key));
    else if (strict) bad(under(cutText(key, 40)));
  }
  return out as Fields<S>;
}

/** The value, or the call is refused for want of it. */
export const needed = <T>(value: T | undefined, at: string): T => (value === undefined ? bad(at) : value);

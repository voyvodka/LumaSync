// What a call asks the lights to do.

import { fields, id, needed, oneOf, type Read, record, word, yesOrNo } from "./shape";
import { refuse } from "./wire";

export type Show = { kind: "off" | "on" | "ambilight" } | { kind: "colour"; colour: string } | { kind: "effect"; effect: string } | { kind: "scene"; scene: string };

/** Done in this order, as one change. */
export interface LightsAsked {
  show?: Show;
  /** In whole percent. */
  brightness?: number;
  switch?: { light: string; on: boolean };
  /** A light, or a lamp. */
  blink?: string;
}

const COLOUR = /^#[0-9a-f]{6}$/;
const colour: Read<string> = (value, at) => (typeof value === "string" && COLOUR.test(value) ? value : refuse("not_understood", { about: at }));
const percent: Read<number> = (value, at) => (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100 ? (value as number) : refuse("not_understood", { about: at }));

const KINDS = ["off", "on", "ambilight", "colour", "effect", "scene"] as const;
const LOOKS = { colour: { kind: word, colour }, effect: { kind: word, effect: word }, scene: { kind: word, scene: id } } as const;

const show: Read<Show> = (value, at) => {
  const kind = oneOf(...KINDS)(record(value, at).kind, `${at}.kind`);
  if (kind === "off" || kind === "on" || kind === "ambilight") {
    fields(value, at, { kind: word }, true);
    return { kind };
  }
  const look: { colour?: string; effect?: string; scene?: string } = fields(value, at, LOOKS[kind], true);
  return { kind, [kind]: needed(look[kind], `${at}.${kind}`) } as Show;
};

const turned: Read<{ light: string; on: boolean }> = (value, at) => {
  const { light, on } = fields(value, at, { light: id, on: yesOrNo }, true);
  return { light: needed(light, `${at}.light`), on: needed(on, `${at}.on`) };
};

/** An unknown field is refused: passed over, it would be taken for done. */
export const readLightsAsked: Read<LightsAsked> = (value, at) => {
  const asked = fields(value, at, { show, brightness: percent, switch: turned, blink: id }, true);
  return Object.keys(asked).length > 0 ? asked : refuse("not_understood", { about: at });
};

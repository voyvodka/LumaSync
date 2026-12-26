// The changes a call can ask for, as they come in. Which field goes for which thing is for that thing to say.
import { CHANGES_MAX, ROOM_CORNERS } from "./limits";
import { degrees, type Fields, fields, id, list, metres, name, needed, oneOf, place, point, type Read, record, size, whole, word } from "./shape";
import { refuse } from "./wire";

const THING = {
  name,
  at: point,
  size,
  turn: degrees,
  colour: word,
  shape: word,
  legs: word,
  legs_colour: word,
  wall: whole,
  from: metres,
  to: metres,
  bottom: metres,
  top: metres,
  // `none` takes them down.
  curtains: oneOf("open", "closed", "none"),
  hinge: oneOf("left", "right"),
  opens: oneOf("in", "out"),
  on: id,
  under: id,
};

const does = (what: string) => ({ do: oneOf(what) });
const SHAPES = {
  size: { ...does("size"), corners: list(point, ...ROOM_CORNERS), height: metres },
  finish: { ...does("finish"), floor: word, walls: word },
  clear: does("clear"),
  put: { ...does("put"), kind: word, as: id, ...THING },
  set: { ...does("set"), id, ...THING },
  take_out: { ...does("take_out"), id },
  screen: { ...does("screen"), id, as: id, kind: oneOf("tv", "monitor"), inches: metres, aspect: word, held_by: word, at: point, turn: degrees, on: id, bottom: metres },
  lamp: { ...does("lamp"), id, light: id, looks: word, at: point, height: metres, turn: degrees },
  strip: { ...does("strip"), light: id, points: list(place, 1, 20), behind: id },
};

type Name = keyof typeof SHAPES;
/** What each cannot do without. */
const NEEDED = {
  size: ["corners", "height"],
  finish: [],
  clear: [],
  put: ["kind"],
  set: ["id"],
  take_out: ["id"],
  screen: [],
  lamp: ["looks", "at", "height"],
  strip: ["light"],
} as const satisfies { [N in Name]: readonly (keyof (typeof SHAPES)[N])[] };

type Given<N extends Name> = Fields<(typeof SHAPES)[N]>;
type Needed<N extends Name> = (typeof NEEDED)[N][number] & keyof Given<N>;
/** `where`: its place in the call, as `changes.2`. */
export type ChangeOf<N extends Name> = { where: string; do: N } & Omit<Given<N>, "do" | Needed<N>> & { [K in Needed<N>]-?: NonNullable<Given<N>[K]> };
export type Change = { [N in Name]: ChangeOf<N> }[Name];
export type ThingFields = Fields<typeof THING>;

export const CHANGE_NAMES = Object.keys(SHAPES) as readonly Name[];

const readChange: Read<Change> = (value, where) => {
  const what = oneOf(...CHANGE_NAMES)(record(value, where).do, `${where}.do`);
  const given: Record<string, unknown> = fields(value, where, SHAPES[what], true);
  for (const key of NEEDED[what]) needed(given[key], `${where}.${key}`);
  return { ...given, do: what, where } as unknown as Change;
};

export const readChanges: Read<Change[]> = (value, at) => {
  if (Array.isArray(value) && value.length > CHANGES_MAX) return refuse("not_understood", { about: at, most: CHANGES_MAX });
  return list(readChange, 0, CHANGES_MAX)(value, at);
};

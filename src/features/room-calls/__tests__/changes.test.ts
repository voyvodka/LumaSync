import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import { put } from "@/test/storedFile";

import { catalogue } from "../model/catalogue";
import { lampId } from "../model/things";
import type { CalledRoom, Refusal } from "../model/wire";
import { change, okOf, onFile, readRoom } from "./asking";
import { AREA, LAMP_KEY, stored, strips } from "./fixtures/rooms";

vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({ ...(await load<object>()), getHueAreaChannels: () => Promise.reject(new Error("no bridge here")) }));

beforeAll(() => initI18n("en"));
beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  put(stored());
});

/** The living room, four walls and a TV on its unit, and the study, an L with a monitor on its desk. */
const LIVING = "room-1";
const STUDY = "room-2";
const LAMP = lampId({ channelIndex: 0, channelId: 0, entertainmentAreaId: AREA, lightKey: LAMP_KEY });
const STRIP = "strip-a41";
const WLED = "strip-c90";

type Things = "openings" | "pieces" | "screens" | "lamps" | "strips";
const all = (room: CalledRoom) => (["openings", "pieces", "screens", "lamps", "strips"] as Things[]).flatMap((list) => room[list] as { id: string }[]);

/** `$0` is the first thing the call made. */
type Row = [what: string, room: string, changes: object[], after: Record<string, object>, along?: string[]];

const DONE: Row[] = [
  // A piece
  ["a piece moved", LIVING, [{ do: "set", id: "p-1", at: [1.45, 3] }], { "p-1": { at: [1.45, 3], turn: 180 } }],
  ["a piece past a wall stands at the wall", LIVING, [{ do: "put", kind: "armchair", at: [4.5, 2.5], turn: 270 }], { $0: { at: [4.175, 2.5], size: [0.85, 0.85, 0.84], turn: 270 } }],
  ["a piece turned about its middle", STUDY, [{ do: "set", id: "p-3", turn: 90 }], { "p-3": { at: [4.4, 1.6], turn: 90 } }],
  ["a turn past the whole circle", STUDY, [{ do: "set", id: "p-3", turn: -270 }], { "p-3": { turn: 90 } }],
  ["a tone and a name", STUDY, [{ do: "set", id: "p-3", colour: "sage", name: "Reading\u202e chair " }], { "p-3": { colour: "sage", name: "Reading chair" } }],
  ["a name taken away", LIVING, [{ do: "set", id: "p-4", name: "" }], { "p-4": { name: undefined } }],
  ["a size about the middle", LIVING, [{ do: "set", id: "p-3", size: [0.9, 0.5, 0.35] }], { "p-3": { at: [2.2, 1.85], size: [0.9, 0.5, 0.35] } }],
  ["what stands on a piece goes along and turns with it", STUDY, [{ do: "set", id: "p-1", at: [1.8, 1.4], turn: 180 }], { "p-1": { at: [1.8, 1.4], turn: 180 }, screen: { at: [1.8, 1.55], turn: 180, on: "p-1" } }, ["screen"]],
  ["a taller desk lifts its monitor", STUDY, [{ do: "set", id: "p-1", size: [1.4, 0.7, 0.955] }], { "p-1": { size: [1.4, 0.7, 0.955] }, screen: { on: "p-1", covers: [{ from: 1.055 }] } }, ["screen"]],
  ["another top and other legs for a desk", STUDY, [{ do: "set", id: "p-1", shape: "curved", legs: "wood", legs_colour: "white" }], { "p-1": { shape: "curved", legs: "wood", legs_colour: "white" } }],
  ["a desk of a corner as large as one has to be", LIVING, [{ do: "put", kind: "desk", at: [3.4, 2.8], shape: "cornerLeft", turn: 180 }], { $0: { shape: "cornerLeft", turn: 180 } }],
  ["a thing on another by the name in the same call", STUDY, [{ do: "put", kind: "side_table", as: "table", at: [2.55, 0.25] }, { do: "put", kind: "speaker", at: [2.55, 0.2], on: "table" }], { $0: { kind: "side_table" }, $1: { kind: "speaker", on: "$0", covers: [{ from: 0.55, to: 0.82 }] } }],
  ["a thing beside what it is to stand on comes over it", LIVING, [{ do: "put", kind: "speaker", at: [4.5, 0.2], on: "p-2" }], { $0: { on: "p-2", at: [3.125, 0.2] } }],
  ["a computer under the desk", STUDY, [{ do: "put", kind: "computer", at: [1, 0.3], under: "p-1" }], { $0: { under: "p-1", covers: [{ from: 0, to: 0.46 }] } }],
  ["a second monitor beside the first", STUDY, [{ do: "put", kind: "monitor", on: "p-1", shape: "16:10", legs: "arm" }], { $0: { kind: "monitor", on: "p-1", shape: "16:10", legs: "arm", colour: undefined } }],
  ["a rug, whose height nothing sets", LIVING, [{ do: "put", kind: "round_rug", at: [1, 1], size: [1, 1, 0.5] }], { $0: { size: [1, 1, 0.012] } }],
  ["a column up to the ceiling", LIVING, [{ do: "put", kind: "column", at: [0.1, 1], shape: "round" }], { $0: { at: [0.2, 1], size: [0.4, 0.4, 2.6], shape: "round" } }],
  ["a beam under the ceiling, moved then", LIVING, [{ do: "put", kind: "beam", as: "beam", at: [2, 2], size: [3, 0.2, 0.3], turn: 90 }, { do: "set", id: "beam", at: [3, 2] }], { $0: { at: [3, 2], size: [3, 0.2, 0.3], turn: 90, covers: [{ from: 2.3, to: 2.6 }] } }],
  ["a piece taken out", LIVING, [{ do: "take_out", id: "p-3" }], { "p-3": undefined as never }],
  ["all taken out but what is locked, the screen and the lights", LIVING, [{ do: "clear" }], { "p-1": undefined as never, "p-2": { locked: true }, "p-3": undefined as never, "p-4": undefined as never, "p-5": undefined as never, "o-1": undefined as never, "o-2": undefined as never, "l-ceiling": undefined as never, screen: {}, "s-back": {}, [LAMP]: {} }],

  // A window, a door, a picture, a niche
  ["a window with curtains", STUDY, [{ do: "put", kind: "window", wall: 1, from: 0.5, to: 1.8, bottom: 0.9, top: 2, curtains: "closed", colour: "slate" }], { $0: { wall: 1, from: 0.5, to: 1.8, bottom: 0.9, top: 2, curtains: "closed", colour: "slate" } }],
  ["a door by the wall alone", STUDY, [{ do: "put", kind: "door", wall: 5, from: 1, to: 1.9, opens: "out", hinge: "right" }], { $0: { wall: 5, from: 1, to: 1.9, bottom: 0, top: 2.05, opens: "out", hinge: "right", clear: undefined } }],
  ["two that are nearer than the editor keeps them", LIVING, [{ do: "put", kind: "window", wall: 3, from: 2.72, to: 3.4 }], { $0: { from: 2.8, to: 3.48 } }],
  ["a window drawn along and narrower", LIVING, [{ do: "set", id: "o-1", from: 1, to: 2 }], { "o-1": { wall: 3, from: 1, to: 2, bottom: 0.1, top: 2.2, curtains: "open" } }],
  ["a window on another wall, its curtains down", LIVING, [{ do: "set", id: "o-1", wall: 1, curtains: "none" }], { "o-1": { wall: 1, from: 0.9, to: 2.7, curtains: undefined } }],
  ["a picture that a window comes before hangs elsewhere", LIVING, [{ do: "put", kind: "picture", wall: 1, from: 1, to: 1.6, bottom: 1.2, top: 1.8, colour: "black" }, { do: "put", kind: "window", wall: 1, from: 0.9, to: 1.7 }], { $0: { kind: "picture", colour: "black" }, $1: { kind: "window", from: 0.9, to: 1.7 } }],
  ["a niche", STUDY, [{ do: "put", kind: "niche", wall: 5, from: 0.5, to: 1.5, bottom: 1, top: 1.4 }], { $0: { from: 0.5, to: 1.5, bottom: 1, top: 1.4 } }],

  // The screen
  ["a larger TV stands on its unit still", LIVING, [{ do: "screen", inches: 65 }], { screen: { inches: 65, on: "p-2", covers: [{ from: 0.52 }] } }, ["s-back"]],
  ["a TV hung on the wall", LIVING, [{ do: "screen", held_by: "frame", bottom: 1.1 }], { screen: { held_by: "frame", on: undefined, covers: [{ from: 1.1 }] } }, ["s-back"]],
  ["a monitor of another shape", STUDY, [{ do: "screen", inches: 34, aspect: "21:9" }], { screen: { inches: 34, aspect: "21:9", on: "p-1" } }],
  ["a screen put on another piece", STUDY, [{ do: "put", kind: "tv_unit", as: "unit", at: [1.5, 1.8], turn: 180 }, { do: "screen", kind: "tv", inches: 50, on: "unit" }], { screen: { kind: "tv", inches: 50, on: "$0", turn: 180 } }],
  ["another screen where there is none", STUDY, [{ do: "take_out", id: "screen" }, { do: "screen", as: "tv", kind: "tv", inches: 55, at: [2.5, 0.1] }, { do: "strip", light: STRIP, behind: "tv" }], { screen: { kind: "tv", inches: 55, at: [2.5, 0.1], turn: 0 } }],

  ["a monitor put where no screen is becomes it", STUDY, [{ do: "take_out", id: "screen" }, { do: "put", kind: "monitor", as: "mine", on: "p-1", size: [0.797, 0.2, 0.436], shape: "21:9", legs: "arm" }, { do: "put", kind: "speaker", at: [0.95, 0.3], on: "p-1" }, { do: "strip", light: STRIP, behind: "mine" }], { screen: { kind: "monitor", aspect: "21:9", held_by: "arm", on: "p-1", inches: 34.1, turn: 0 }, $0: { kind: "monitor" }, $1: { kind: "speaker" } }],
  // The lights
  ["a Hue lamp", LIVING, [{ do: "lamp", light: LAMP, looks: "table_lamp", at: [1, 1], height: 0.8 }], { [LAMP]: { looks: "table_lamp", at: [1, 1], height: 0.8, turn: undefined } }],
  ["a Hue lamp that shines one way", LIVING, [{ do: "lamp", light: LAMP, looks: "play_bar", at: [1, 1], height: 0.8, turn: 90 }], { [LAMP]: { looks: "play_bar", turn: 90 } }],
  ["a Hue lamp by the id it has in the room", LIVING, [{ do: "lamp", id: LAMP, looks: "ceiling", at: [2, 2], height: 1 }], { [LAMP]: { looks: "ceiling", height: 2.6 } }],
  ["a square panel, which hangs under the ceiling too", LIVING, [{ do: "lamp", id: LAMP, looks: "ceiling_panel", at: [2, 2], height: 1 }], { [LAMP]: { looks: "ceiling_panel", height: 2.6 } }],
  ["a lamp of a room that was never open", STUDY, [{ do: "lamp", light: LAMP, looks: "go", at: [1, 3], height: 0.7 }], { [LAMP]: { looks: "go", at: [1, 3], height: 0.7 } }],
  ["a light of the house", STUDY, [{ do: "lamp", looks: "pendant", at: [1.5, 2.2], height: 1.9 }], { $0: { looks: "pendant", at: [1.5, 2.2], height: 1.9, light: undefined } }],
  ["a light of the house that is there", LIVING, [{ do: "lamp", id: "l-ceiling", looks: "pendant", at: [1, 1], height: 1.8 }], { "l-ceiling": { looks: "pendant", at: [1, 1], height: 1.8 } }],
  ["a strip along two walls", LIVING, [{ do: "strip", light: STRIP, points: [[0.1, 0.1, 0.2], [4.5, 0.1, 0.2], [4.5, 3, 0.4]] }], { "s-back": { light: STRIP, points: [[0.1, 0.1, 0.2], [4.5, 0.1, 0.2], [4.5, 3, 0.4]], behind: undefined } }],

  // The room
  ["a finish", LIVING, [{ do: "finish", floor: "walnut", walls: "navy" }], {}],
];

const NOT: [what: string, room: string, changes: object[], no: Refusal][] = [
  ["what is locked", LIVING, [{ do: "take_out", id: "p-2" }], { code: "locked", about: "p-2" }],
  ["what is locked, by a set", LIVING, [{ do: "set", id: "p-2", colour: "oak" }], { code: "locked", about: "p-2" }],
  ["what is not there", LIVING, [{ do: "take_out", id: "p-9" }], { code: "not_found", about: "p-9" }],
  ["a middle outside the walls", LIVING, [{ do: "finish", walls: "sage" }, { do: "set", id: "p-3", at: [9, 1] }], { code: "does_not_fit", about: "changes.1" }],
  ["a middle where an L has no floor", STUDY, [{ do: "put", kind: "box", at: [4.5, 3.8] }], { code: "does_not_fit", about: "changes.0" }],
  ["a piece longer than the room", LIVING, [{ do: "put", kind: "sofa", at: [2, 2], size: [8, 0.9, 0.8] }], { code: "does_not_fit", about: "changes.0" }],
  ["a size beyond any", LIVING, [{ do: "put", kind: "sofa", at: [2, 2], size: [31, 0.9, 0.8] }], { code: "does_not_fit", about: "changes.0", most: 30 }],
  ["a kind there is not", LIVING, [{ do: "put", kind: "piano", at: [2, 2] }], { code: "does_not_fit", about: "changes.0" }],
  ["a colour the piece does not come in", STUDY, [{ do: "set", id: "p-3", colour: "oak" }], { code: "does_not_fit", about: "changes.0" }],
  ["a shape for what has none", STUDY, [{ do: "set", id: "p-3", shape: "curved" }], { code: "does_not_fit", about: "changes.0" }],
  ["a wardrobe on a table", STUDY, [{ do: "put", kind: "wardrobe", at: [1, 1], on: "p-1" }], { code: "does_not_fit", about: "changes.0" }],
  ["on and under at once", STUDY, [{ do: "put", kind: "computer", on: "p-1", under: "p-1" }], { code: "not_understood", about: "changes.0.under" }],
  ["a field nobody knows", STUDY, [{ do: "set", id: "p-3", shine: 1 }], { code: "not_understood", about: "changes.0.shine" }],
  ["a field of something else", STUDY, [{ do: "set", id: "p-3", wall: 1 }], { code: "not_understood", about: "changes.0.wall" }],
  ["a piece without a place", STUDY, [{ do: "put", kind: "box" }], { code: "not_understood", about: "changes.0.at" }],
  ["a number that is a word", STUDY, [{ do: "set", id: "p-3", at: ["1", 2] }], { code: "not_understood", about: "changes.0.at.0" }],
  ["a change there is not", STUDY, [{ do: "paint" }], { code: "not_understood", about: "changes.0.do" }],
  ["a name given twice", STUDY, [{ do: "put", kind: "box", as: "a", at: [1, 1] }, { do: "put", kind: "box", as: "a", at: [2, 1] }], { code: "not_understood", about: "changes.1.as" }],
  ["a screen by set", LIVING, [{ do: "set", id: "screen", turn: 90 }], { code: "not_understood", about: "changes.0.id" }],
  ["a window over a door", STUDY, [{ do: "put", kind: "window", wall: 2, from: 0.5, to: 1.8 }], { code: "does_not_fit", about: "changes.0" }],
  ["a wall there is not", STUDY, [{ do: "put", kind: "door", wall: 6, from: 0.5, to: 1.4 }], { code: "does_not_fit", about: "changes.0" }],
  ["a window past the end of its wall", STUDY, [{ do: "put", kind: "window", wall: 1, from: 1, to: 3 }], { code: "does_not_fit", about: "changes.0", most: 2.6 }],
  ["a door above the floor", STUDY, [{ do: "put", kind: "door", wall: 1, from: 1, to: 1.9, bottom: 0.4 }], { code: "does_not_fit", about: "changes.0" }],
  ["a window through the ceiling", STUDY, [{ do: "put", kind: "window", wall: 1, from: 1, to: 1.9, bottom: 1, top: 2.7 }], { code: "does_not_fit", about: "changes.0", most: 2.5 }],
  ["a TV wider than anybody makes", LIVING, [{ do: "screen", inches: 200 }], { code: "does_not_fit", about: "changes.0", most: 150 }],
  ["a TV on a stand of a monitor", LIVING, [{ do: "screen", held_by: "arm" }], { code: "does_not_fit", about: "changes.0" }],
  ["a screen on a chair's lap past its edge", STUDY, [{ do: "screen", on: "nothing" }], { code: "not_found", about: "nothing" }],
  ["a lamp of no bridge", LIVING, [{ do: "lamp", light: "lamp-x", looks: "go", at: [1, 1], height: 1 }], { code: "not_found", about: "lamp-x" }],
  ["a lamp of the house that only Hue makes", LIVING, [{ do: "lamp", looks: "play_bar", at: [1, 1], height: 1 }], { code: "does_not_fit", about: "changes.0" }],
  ["a lamp over the ceiling", LIVING, [{ do: "lamp", looks: "pendant", at: [1, 1], height: 2.8 }], { code: "does_not_fit", about: "changes.0", most: 2.6 }],
  ["a Hue lamp taken out", LIVING, [{ do: "take_out", id: LAMP }], { code: "does_not_fit", about: LAMP }],
  ["a strip on the network, which no room shows", LIVING, [{ do: "strip", light: WLED, points: [[1, 1, 0], [2, 1, 0]] }], { code: "does_not_fit", about: "changes.0" }],
  ["a strip through a wall", STUDY, [{ do: "strip", light: STRIP, points: [[5, 2.4, 0], [2.4, 4.2, 0]] }], { code: "does_not_fit", about: "changes.0" }],
  ["a strip of no length", LIVING, [{ do: "strip", light: STRIP, points: [[1, 1, 0], [1.005, 1, 0]] }], { code: "does_not_fit", about: "changes.0" }],
  ["a strip that turns on the spot", LIVING, [{ do: "strip", light: STRIP, points: [[1, 1, 0], [1, 1, 0.004], [2, 1, 0]] }], { code: "does_not_fit", about: "changes.0" }],
  ["a name for the followed screen", STUDY, [{ do: "take_out", id: "screen" }, { do: "put", kind: "monitor", on: "p-1", name: "Mine" }], { code: "not_understood", about: "changes.1.name" }],
  ["a strip nowhere and one in two ways", LIVING, [{ do: "strip", light: STRIP }], { code: "not_understood", about: "changes.0" }],
  ["an outline that is no room", LIVING, [{ do: "size", corners: [[0, 0], [3, 1], [3, 3], [0, 3]], height: 2.5 }], { code: "does_not_fit", about: "changes.0" }],
  ["a ceiling too low to stand under", LIVING, [{ do: "size", corners: [[0, 0], [3, 0], [3, 3], [0, 3]], height: 1 }], { code: "does_not_fit", about: "changes.0" }],
  ["a floor there is not", LIVING, [{ do: "finish", floor: "lava" }], { code: "does_not_fit", about: "changes.0" }],
];

/** The ids that the call made in place of `$0`. */
const named = (value: unknown, real: (id: string) => string): unknown => {
  if (typeof value === "string") return real(value);
  if (Array.isArray(value)) return value.map((one) => named(one, real));
  return typeof value === "object" && value !== null ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, named(one, real)])) : value;
};

describe("the table of changes", () => {
  it.each(DONE)("does: %s", async (_what, roomId, changes, after, along = []) => {
    const before = await readRoom(roomId);
    const trial = okOf(await change(roomId, changes, { trial: true }));
    const done = okOf(await change(roomId, changes));
    expect(done).toEqual(trial);
    expect(await readRoom(roomId)).toEqual(done.room);
    const { room, made } = done;
    const real = (id: string) => (id.startsWith("$") ? made[Number(id.slice(1))]! : id);
    const now = new Map(all(room).map((thing) => [thing.id, thing]));
    for (const [id, wanted] of Object.entries(after)) {
      const thing = now.get(real(id));
      if (wanted === undefined) expect(thing).toBeUndefined();
      else {
        const said = Object.entries(named(wanted, real) as object);
        expect(thing).toMatchObject(Object.fromEntries(said.filter(([, value]) => value !== undefined)));
        for (const [key, value] of said) if (value === undefined) expect(thing).not.toHaveProperty(key);
      }
    }
    expect(done.along).toEqual(along);
    // What was neither named nor said to have gone along is where it was.
    const touched = new Set([...Object.keys(after).map(real), ...along]);
    for (const thing of all(before)) if (!touched.has(thing.id)) expect(now.get(thing.id)).toBeDefined();
  });

  it.each(NOT)("refuses: %s", async (_what, roomId, changes, no) => {
    const before = await readRoom(roomId);
    expect(await change(roomId, changes, { trial: true })).toEqual({ no });
    expect(await change(roomId, changes)).toEqual({ no });
    expect(await readRoom(roomId)).toEqual(before);
  });
});

it("a desk is as large and as high as the catalogue says of its shape and its legs", async () => {
  const desk = catalogue().kinds.find(({ kind }) => kind === "desk")!;
  const put = (more: object) => change(LIVING, [{ do: "clear" }, { do: "put", kind: "desk", at: [2.3, 2.4], ...more }], { trial: true });
  for (const shape of desk.shapes!) {
    const { room, made } = okOf(await put({ shape }));
    expect(room.pieces.find(({ id }) => id === made[0])?.size.slice(0, 2)).toEqual(desk.shapes_usual![shape]);
  }
  const [low, high] = desk.legs_heights!.lift!;
  for (const height of [low, high]) expect(okOf(await put({ legs: "lift", size: [1.4, 0.7, height] })).room.pieces[1]?.size[2]).toBe(height);
  expect((await put({ legs: "lift", size: [1.4, 0.7, low - 0.05] })).no?.code).toBe("does_not_fit");
  expect((await put({ legs: "lift", size: [1.4, 0.7, high + 0.05] })).no).toMatchObject({ code: "does_not_fit", most: high });
});

describe("a strip that is laid", () => {
  const layout = { counts: { top: 34, right: 18, bottom: 34, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 104 } as const;
  const run = [{ do: "strip", light: STRIP, points: [[0.1, 0.1, 0.2], [3, 0.1, 0.2]] }];

  it.each([
    [{ leds: 180, ledsPerMeter: 60 }, { ledCount: 180, ledsPerMeter: 60 }],
    // Nothing is known of the density: the word that a hand has laid it.
    [undefined, { ledCount: 104, ledsPerMeter: null }],
  ])("has the LEDs and the density of the strip itself, not the older copy of its place: %o", async (tape, has) => {
    for (const room of [LIVING, STUDY]) {
      put({ ...stored(), ledStrips: strips.map((strip) => (strip.id === STRIP ? { ...strip, layout, tape } : strip)) });
      okOf(await change(room, run));
      expect(onFile(room).usbStrips.map(({ ledCount, ledsPerMeter }) => ({ ledCount, ledsPerMeter }))).toEqual([has]);
    }
  });
});

describe("a room of another size", () => {
  it("takes what stood past the new walls in with it", async () => {
    const { room, along } = okOf(await change(LIVING, [{ do: "size", corners: [[0, 0], [3.4, 0], [3.4, 3], [0, 3]], height: 2.2 }]));
    expect(room).toMatchObject({ height: 2.2, corners: [[0, 0], [3.4, 0], [3.4, 3], [0, 3]] });
    for (const { outline } of room.pieces.flatMap(({ covers }) => covers)) {
      for (const [x, y] of outline) expect(x >= -0.001 && x <= 3.401 && y >= -0.001 && y <= 3.001).toBe(true);
    }
    expect(along).toContain("p-1");
    expect(room.openings.every(({ top }) => top <= 2.2)).toBe(true);
  });

  it("can be an L, and a plain one again", async () => {
    const corners = [[0, 0], [5, 0], [5, 2], [3, 2], [3, 3.9], [0, 3.9]];
    expect(okOf(await change(LIVING, [{ do: "size", corners, height: 2.6 }])).room.corners).toEqual(corners);
    const plain = [[0, 0], [5, 0], [5, 3.9], [0, 3.9]];
    expect(okOf(await change(LIVING, [{ do: "size", corners: plain, height: 2.6 }])).room.corners).toEqual(plain);
  });
});

describe("what is no thing of its own any more", () => {
  it("is said of a monitor that the screen's place went to", async () => {
    const { made } = okOf(await change(STUDY, [{ do: "put", kind: "monitor", on: "p-1" }]));
    const { room, gone } = okOf(await change(STUDY, [{ do: "take_out", id: "screen" }]));
    expect(room.screens).toHaveLength(1);
    expect(gone).toEqual(made);
  });

  it("is said of a desk that became the wing of another, and of one the call itself put", async () => {
    const side = { do: "put", kind: "desk", at: [2.5, 0.75], turn: 0, size: [0.6, 1.5, 0.755] };
    const [first] = okOf(await change(STUDY, [side])).made;
    const joined = okOf(await change(STUDY, [{ do: "set", id: "p-1", shape: "cornerRight" }]));
    expect(joined.gone).toEqual([first]);
    expect(joined.room.pieces.map(({ id }) => id)).not.toContain(first);
  });

  it("is not said where nothing went, or a change took it out", async () => {
    expect(okOf(await change(LIVING, [{ do: "take_out", id: "p-3" }]))).not.toHaveProperty("gone");
    expect(okOf(await change(LIVING, [{ do: "clear" }]))).not.toHaveProperty("gone");
  });
});

describe("a new screen on a piece by a side wall", () => {
  // Its front to the wall, or out of it: nobody sees a screen from between the two.
  it.each([
    ["monitor", "desk", [1.4, 0.6, 0.74], 90],
    ["monitor", "desk", [1.4, 0.6, 0.74], 270],
    ["tv", "tv_unit", [1.4, 0.4, 0.5], 90],
    ["tv", "tv_unit", [1.4, 0.4, 0.5], 270],
  ])("faces out of it, on it or at a place over it: %s, %s", async (kind, host, size, turn) => {
    const empty = [{ do: "take_out", id: "screen" }, { do: "clear" }];
    const piece = { do: "put", kind: host, as: "host", at: [0.3, 2.6], size, turn };
    const screenOf = async (screen: object) => okOf(await change(LIVING, [...empty, piece, { do: "screen", kind, ...screen }], { trial: true })).room.screens[0]!;
    expect((await screenOf({ on: "host" })).turn).toBe(270);
    expect((await screenOf({ at: [0.3, 2.6] })).turn).toBe(270);
    expect((await screenOf({ at: [0.3, 2.6], on: "host" })).turn).toBe(270);
    // What is asked for is asked for.
    if (kind === "monitor") expect((await screenOf({ on: "host", turn: 0 })).turn).toBe(0);
  });
});

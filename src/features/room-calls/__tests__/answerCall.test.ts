import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import { createRoomMap, type RoomMap } from "@/features/room-map/state/roomWriter";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import { ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import { file, put } from "@/test/storedFile";

import { answerCall } from "../answerCall";
import type { ChangedRoom, CalledRooms } from "../model/wire";
import { ask, change, okOf, onFile, readRoom, readRooms, seenOf } from "./asking";
import { stored } from "./fixtures/rooms";

vi.mock("@/features/persistence/shellStore", async () => ({ shellStore: (await import("@/test/storedFile")).shellStore }));
vi.mock("@/features/hue/hueOnboardingApi", async (load) => ({ ...(await load<object>()), getHueAreaChannels: () => Promise.reject(new Error("no bridge here")) }));

let map: RoomMap | null = null;
let close = () => {};
const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
async function openMap(): Promise<RoomMap> {
  map = createRoomMap();
  close = map.open(() => {});
  await settle();
  return map;
}

beforeAll(() => initI18n("en"));
beforeEach(() => {
  put(stored());
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(async () => {
  vi.useRealTimers();
  file.full = false;
  close();
  close = () => {};
  map = null;
  await settle();
  vi.restoreAllMocks();
});

const moved = [{ do: "set", id: "p-1", at: [1.45, 3] }];
const sofa = (config = onFile()) => config.furniture.find(({ id }) => id === "1")!;

describe("what comes in", () => {
  it.each([["no JSON", "{"], ["nothing", ""], ["a list", "[]"], ["null", "null"], ["another message", '{"type":"answer","id":1}'], ["no number to answer to", '{"type":"ask","call":"rooms"}'], ["a number that is none", '{"type":"ask","id":1e400,"call":"rooms"}'], ["too much", JSON.stringify({ type: "ask", id: 1, call: "rooms", with: "ü".repeat(140_000) })], ["a word deeper than any call", "[".repeat(100_000)]])("is no call: %s", async (_what, text) => {
    expect(await answerCall(text)).toBeNull();
  });

  it.each([
    ["a call there is not", "picture", {}, { code: "unknown_call" }],
    ["one that every object has", "constructor", {}, { code: "unknown_call" }],
    ["fields that are no fields", "room", [], { code: "not_understood", about: "" }],
    ["a room by a number", "room", { room: 1 }, { code: "not_understood", about: "room" }],
    ["a room there is not", "room", { room: "room-9" }, { code: "not_found", about: "room-9" }],
    ["lights to be set", "lights", { set: { brightness: 1 } }, { code: "not_understood", about: "set" }],
    ["a change without a word on whether it is one", "change", { room: "room-1", seen: "x", changes: [] }, { code: "not_understood", about: "trial" }],
    ["a change of a room nobody read", "change", { room: "room-1", trial: false, changes: [] }, { code: "not_understood", about: "seen" }],
    ["a new room without its word", "change", { room: "new", trial: false, changes: [] }, { code: "not_understood", about: "once" }],
    ["a word too short to be one of its own", "change", { room: "new", once: "short", trial: false, changes: [] }, { code: "not_understood", about: "once" }],
    ["too many changes", "change", { room: "room-1", seen: "x", trial: false, changes: Array.from({ length: 101 }, () => ({ do: "clear" })) }, { code: "not_understood", about: "changes", most: 100 }],
    ["a change of the list there is not", "list", { do: "burn", room: "room-1" }, { code: "not_understood", about: "do" }],
    ["a name of no letters", "list", { do: "rename", room: "room-1", name: " \u200b" }, { code: "not_understood", about: "name" }],
    ["a name too long", "list", { do: "rename", room: "room-1", name: "x".repeat(41) }, { code: "not_understood", about: "name" }],
  ])("is refused by its place: %s", async (_what, call, given, no) => {
    expect(await ask(call, given)).toEqual({ no });
    expect(file.writes).toBe(0);
  });

  it("is passed over where it is not known, but for inside a change", async () => {
    expect(okOf(await ask("rooms", { later: 1 }))).toBeTruthy();
    expect(await ask("change", { room: "room-1", seen: seenOf(), trial: true, later: 1, changes: [{ do: "clear", later: 1 }] })).toEqual({ no: { code: "not_understood", about: "changes.0.later" } });
  });

  it("is answered with a failure when the file cannot be read, and says nothing of it", async () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => {});
    file.state = null as never;
    expect(await ask("rooms")).toEqual({ no: { code: "failed" } });
    expect(said).toHaveBeenCalled();
  });
});

describe("a text that comes in", () => {
  const HALF = "\ud83d";
  const named = async (name: string) => okOf(await change("room-1", [{ do: "set", id: "p-3", name }])).room.pieces.find(({ id }) => id === "p-3")?.name;

  it.each([
    ["half a character", `Low table ${HALF}`, "Low table"],
    ["what turns letters round, and what breaks a line", "\u202eMy\n\u200btable\u2028two", "My table two"],
    ["an emoji joined of several, whole", "Us 👨‍👩‍👧 ❤️‍🔥", "Us 👨‍👩‍👧 ❤️‍🔥"],
    ["a joiner that joins nothing", "Low ta\u200dble", "Low table"],
  ])("is a name without what cannot stand in one: %s", async (_what, sent, kept) => {
    expect(await named(sent)).toBe(kept);
    expect(onFile().furniture.find(({ id }) => id === "3")?.label).toBe(kept);
  });

  it.each([["\u200b"], [" \n "], [HALF], ["\u3164"], ["\u2800\u2800"]])("is no name when nothing of it would be seen", async (name) => {
    expect(await change("room-1", [{ do: "set", id: "p-3", name }])).toEqual({ no: { code: "not_understood", about: "changes.0.name" } });
    expect(await ask("list", { do: "rename", room: "room-1", name })).toEqual({ no: { code: "not_understood", about: "name" } });
  });

  it("is refused as an id or a word with half a character in it, and never said back with one", async () => {
    expect(await ask("room", { room: `room${HALF}` })).toEqual({ no: { code: "not_understood", about: "room" } });
    expect(await ask("change", { room: "new", once: `a-word-of-its-own${HALF}`, trial: true, changes: [] })).toEqual({ no: { code: "not_understood", about: "once" } });
    const odd = `${"a".repeat(39)}😀${HALF}`;
    expect(await change("room-1", [{ do: "clear", [odd]: 1 }])).toEqual({ no: { code: "not_understood", about: `changes.0.${"a".repeat(39)}😀` } });
  });
});

describe("a call that takes long", () => {
  afterEach(() => vi.restoreAllMocks());
  /** Every look at the clock is that much later. */
  const slow = (ms: number) => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => (now += ms));
  };
  const many = Array.from({ length: 100 }, (_, i) => ({ do: "set", id: "p-3", at: [2 + i / 1000, 1.85] }));

  it("lets the page in between its changes, and is done like any other", async () => {
    let turns = 0;
    vi.stubGlobal("scheduler", { postTask: async (run: () => void) => void (turns++, run()) });
    slow(9);
    okOf(await change("room-1", many));
    vi.unstubAllGlobals();
    expect(turns).toBeGreaterThanOrEqual(100);
    expect(file.writes).toBe(1);
  });

  it("is given up whole once it has worked too long, and writes nothing", async () => {
    slow(100);
    expect(await change("room-1", many)).toEqual({ no: { code: "failed" } });
    expect(file.writes).toBe(0);
  });
});

it("writes nothing when the time ran out while the write was looked at", async () => {
  let now = 1000;
  vi.spyOn(Date, "now").mockImplementation(() => now);
  const asText = JSON.stringify;
  let rooms = 0;
  // The room is put into words twice: once the work on it is done, and at the write's turn.
  vi.spyOn(JSON, "stringify").mockImplementation(((value: unknown, ...rest: []) => {
    if (typeof value === "object" && value !== null && "dimensions" in value && ++rooms === 2) now += 60_000;
    return asText(value, ...rest);
  }) as typeof JSON.stringify);
  const said = await ask("change", { room: "room-1", seen: seenOf(), trial: false, changes: moved });
  vi.restoreAllMocks();
  expect(rooms).toBeGreaterThanOrEqual(2);
  expect(said).toEqual({ no: { code: "busy" } });
  expect(file.writes).toBe(0);
});

it("writes nothing for a room whose answer would not fit a message", async () => {
  file.state.roomMap = { ...file.state.roomMap!, furniture: Array.from({ length: 900 }, (_, i) => ({ id: `f${i}`, type: "chair" as const, x: 1, y: 1, width: 0.5, height: 0.5, label: "🪑".repeat(40) })) };
  for (const trial of [true, false]) {
    expect(await change("room-1", [{ do: "set", id: "p-f1", at: [2, 2] }], { trial })).toEqual({ no: { code: "full", about: "room-1" } });
  }
  expect(file.writes).toBe(0);
});

describe("reading", () => {
  it("writes nothing, whatever is read", async () => {
    await readRooms();
    await readRoom();
    await readRoom("room-2");
    await ask("catalogue");
    expect(file.writes).toBe(0);
  });

  it("says nothing of ports, addresses or the bridge's ids", async () => {
    const all = JSON.stringify([await readRooms(), await readRoom(), await readRoom("room-2")]);
    for (const secret of ["COM3", "10.0.0", "service-1", "area-1", "bridge"]) expect(all).not.toContain(secret);
  });

  it("leaves out a stored name of which nothing would be seen, and cleans the others", async () => {
    const [first, second, ...rest] = file.state.roomMap!.furniture;
    file.state.roomMap = { ...file.state.roomMap!, furniture: [{ ...first!, label: "\u200b" }, { ...second!, label: "Low\u202e unit" }, ...rest] };
    const { pieces } = await readRoom();
    expect(pieces[0]).not.toHaveProperty("name");
    expect(pieces[1]?.name).toBe("Low unit");
    file.state.roomLayouts!.rooms[1]!.name = "\u200b";
    expect((await readRooms()).rooms[1]).toEqual({ id: "room-2", name: "Room 2" });
    expect((await readRoom("room-2")).name).toBe("Room 2");
  });

  it("has the room on screen as it is there, with an edit that is not saved yet", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const open = await openMap();
    file.full = true;
    open.apply("room-1", { furniture: [] });
    expect((await readRoom()).pieces).toEqual([]);
  });
});

describe.each([["on screen", true], ["with the editor closed", false]])("a change of the open room, %s", (_how, isOpen) => {
  beforeEach(async () => {
    if (isOpen) await openMap();
  });

  it("is tried without a trace, then made as the trial said, and never twice for one reading", async () => {
    const [before, seen] = [onFile(), seenOf()];
    const trial = okOf(await change("room-1", moved, { trial: true }));
    expect(onFile()).toEqual(before);
    expect(file.writes).toBe(0);
    if (map) expect(map.view().map.past).toHaveLength(0);

    expect(okOf(await change("room-1", moved))).toEqual(trial);
    expect(sofa()).toMatchObject({ x: 0.05, y: 2.15 });
    expect(await readRoom()).toEqual(trial.room);
    expect(await change("room-1", moved, { seen })).toEqual({ no: { code: "changed", about: "room-1" } });
    expect(file.writes).toBe(1);
  });

  it("does all of a call or nothing", async () => {
    const before = onFile();
    expect(await change("room-1", [...moved, { do: "take_out", id: "p-2" }])).toEqual({ no: { code: "locked", about: "p-2" } });
    expect(onFile()).toEqual(before);
    expect(file.writes).toBe(0);
  });

  it("writes nothing for one that changes nothing", async () => {
    const { room } = okOf(await change("room-1", [{ do: "set", id: "p-1", at: [1.75, 3], colour: "sage", turn: 180 }]));
    expect(room).toEqual(await readRoom());
    expect(file.writes).toBe(0);
  });

  it("is put back by the list, and not over an edit by hand", async () => {
    const before = await readRoom();
    okOf(await change("room-1", moved));
    okOf(await ask("list", { do: "put_back", room: "room-1", seen: seenOf() }));
    expect((await readRoom()).pieces).toEqual(before.pieces);
    expect(await ask("list", { do: "put_back", room: "room-1", seen: seenOf() })).toEqual({ no: { code: "not_found", about: "room-1" } });
    okOf(await change("room-1", moved));
    if (map) map.apply("room-1", { furniture: [] });
    else file.state.roomMap = { ...file.state.roomMap!, furniture: [] };
    await settle();
    expect(await ask("list", { do: "put_back", room: "room-1", seen: seenOf() })).toEqual({ no: { code: "changed", about: "room-1" } });
  });
});

describe.each([["on screen", true], ["with the editor closed", false]])("the last change undone, %s", (_how, isOpen) => {
  const undo = (room = "room-1", trial = false) => ask<CalledRooms>("list", { do: "undo", room, ...(trial && { trial }) });
  const gone = [{ do: "take_out", id: "p-3" }];
  beforeEach(async () => {
    if (isOpen) await openMap();
  });

  it.each(["room-1", "room-2"])("is that one alone, once, and all of them can be put back after it: %s", async (room) => {
    const first = room === "room-1" ? moved : [{ do: "set", id: "p-3", at: [4, 1.5] }];
    const before = await readRoom(room);
    const one = okOf(await change(room, first)).room;
    okOf(await change(room, gone.map((take) => ({ ...take, id: "p-1" }))));
    const [writes, now] = [file.writes, await readRoom(room)];
    const trial = okOf(await undo(room, true));
    expect([file.writes, await readRoom(room)]).toEqual([writes, now]);

    expect(okOf(await undo(room))).toEqual(trial);
    expect(await readRoom(room)).toEqual(one);
    expect(await undo(room)).toEqual({ no: { code: "not_found", about: room } });
    okOf(await ask("list", { do: "put_back", room, seen: seenOf(room) }));
    expect((await readRoom(room)).pieces).toEqual(before.pieces);
  });

  it("leaves nothing to put back when it was the only one, and nothing to undo once all was put back", async () => {
    okOf(await change("room-1", moved));
    okOf(await undo());
    expect(file.state.roomCopies?.changed ?? []).toEqual([]);
    expect(await ask("list", { do: "put_back", room: "room-1", seen: seenOf() })).toEqual({ no: { code: "not_found", about: "room-1" } });
    okOf(await change("room-1", moved));
    okOf(await ask("list", { do: "put_back", room: "room-1", seen: seenOf() }));
    expect(await undo()).toEqual({ no: { code: "not_found", about: "room-1" } });
  });

  it("is not done over an edit by hand, nor where nothing was changed", async () => {
    expect(await undo("room-2")).toEqual({ no: { code: "not_found", about: "room-2" } });
    expect(await undo("room-9")).toEqual({ no: { code: "not_found", about: "room-9" } });
    okOf(await change("room-1", moved));
    if (map) map.apply("room-1", { furniture: [] });
    else file.state.roomMap = { ...file.state.roomMap!, furniture: [] };
    await settle();
    expect(await undo("room-1", true)).toEqual({ no: { code: "edited", about: "room-1" } });
    expect(await undo()).toEqual({ no: { code: "edited", about: "room-1" } });
    expect(onFile().furniture).toEqual([]);
  });

  it("takes a strip out again that the change itself put there", async () => {
    file.state.roomMap = { ...file.state.roomMap!, usbStrips: [], tvAnchor: { ...file.state.roomMap!.tvAnchor!, backlightStripId: undefined } };
    if (isOpen) {
      close();
      await settle();
      await openMap();
    }
    okOf(await change("room-1", [{ do: "strip", light: "strip-a41", behind: "screen" }]));
    expect((await readRoom()).strips).toHaveLength(1);
    okOf(await undo());
    expect((await readRoom()).strips).toEqual([]);
  });

  it("can be asked for again when the disk was full", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    okOf(await change("room-2", [{ do: "clear" }]));
    file.full = true;
    expect(await undo("room-2")).toEqual({ no: { code: "failed" } });
    file.full = false;
    okOf(await undo("room-2"));
    expect((await readRoom("room-2")).pieces).toHaveLength(3);
  });
});

describe("the last change undone in the room on screen", () => {
  const undo = () => ask<CalledRooms>("list", { do: "undo", room: "room-1" });

  it("is the user's own undo, and theirs to redo", async () => {
    const open = await openMap();
    const before = open.view().map;
    okOf(await change("room-1", moved));
    const after = open.view().map.config;
    okOf(await undo());
    expect(open.view().map.config).toBe(before.config);
    expect(open.view().map.past).toHaveLength(0);
    open.redo();
    expect(open.view().map.config).toEqual(after);
  });

  it("was undone by the user already: then it is not undone again over them", async () => {
    const open = await openMap();
    okOf(await change("room-1", moved));
    open.undo();
    await settle();
    expect(await undo()).toEqual({ no: { code: "edited", about: "room-1" } });
  });

  it("is a step of its own when the change was made before the editor opened", async () => {
    okOf(await change("room-1", moved));
    const open = await openMap();
    okOf(await undo());
    expect(sofa(open.view().map.config).x).toBeCloseTo(0.35);
    expect(open.view().map.past).toHaveLength(1);
    open.undo();
    expect(sofa(open.view().map.config).x).toBeCloseTo(0.05);
  });

  it("waits until they let go of what they hold", async () => {
    const open = await openMap();
    okOf(await change("room-1", moved));
    open.apply("room-1", (now) => ({ furniture: now.furniture.map((one) => (one.id === "3" ? { ...one, x: one.x + 0.2 } : one)) }), { gesture: "drag" });
    expect(await undo()).toEqual({ no: { code: "edited", about: "room-1" } });
    expect(sofa().x).toBeCloseTo(0.05);
  });
});

describe("with a person in the room", () => {
  const drag = () => map!.apply("room-1", (now) => ({ furniture: now.furniture.map((one) => (one.id === "3" ? { ...one, x: one.x + 0.2 } : one)) }), { gesture: "drag" });

  it("one call is one step to undo", async () => {
    const open = await openMap();
    const before = onFile();
    okOf(await change("room-1", [...moved, { do: "finish", walls: "sage" }, { do: "put", kind: "armchair", at: [3.9, 2.6], turn: 270 }]));
    expect(open.view().map.past).toHaveLength(1);
    open.undo();
    await settle();
    expect(open.view().map.config.furniture).toEqual(before.furniture);
    expect(open.view().map.config.surfaces).toEqual(before.surfaces);
  });

  it("waits until they let go, and is refused then for the room it was read as", async () => {
    await openMap();
    const seen = seenOf();
    drag();
    expect(await change("room-1", moved, { seen })).toEqual({ no: { code: "changed", about: "room-1" } });
    expect(sofa().x).toBeCloseTo(0.35);
  });

  it("is busy after half a minute of holding, and is not made later either", async () => {
    await openMap();
    const seen = seenOf();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    drag();
    const said = change("room-1", moved, { seen });
    for (let i = 0; i < 100; i++) {
      await vi.advanceTimersByTimeAsync(300);
      drag();
    }
    expect(await said).toEqual({ no: { code: "busy" } });
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    await settle();
    expect(sofa().x).toBeCloseTo(0.35);
  });

  it("is said to be made when it is on screen and the disk is full: the editor saves it again", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const open = await openMap();
    file.full = true;
    expect(okOf(await change("room-1", moved)).room.pieces[0]?.at).toEqual([1.45, 3]);
    expect(sofa(open.view().map.config).x).toBe(0.05);
  });
});

it("fails, and is not made later, when the disk is full and no editor holds it", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  file.full = true;
  expect(await change("room-1", moved)).toEqual({ no: { code: "failed" } });
  file.full = false;
  expect((await readRoom()).pieces[0]?.at).toEqual([1.75, 3]);
});

describe("a new room", () => {
  const word = "a-word-of-its-own";
  const bedroom = {
    room: "new",
    once: word,
    name: "Bedroom",
    changes: [
      { do: "size", corners: [[0, 0], [3.2, 0], [3.2, 3.6], [0, 3.6]], height: 2.6 },
      { do: "finish", floor: "ash", walls: "sage" },
      { do: "put", kind: "door", wall: 1, from: 2.4, to: 3.25, bottom: 0, top: 2.05, hinge: "left", opens: "out" },
      { do: "put", kind: "bed", at: [1.6, 2.57], turn: 180, colour: "slate" },
    ],
  };
  const make = (more: object = {}) => ask<ChangedRoom>("change", { ...bedroom, trial: false, ...more });

  it.each([true, false])("is tried, made once and opened, with the editor open: %s", async (isOpen) => {
    if (isOpen) await openMap();
    const trial = okOf(await make({ trial: true }));
    expect(file.writes).toBe(0);
    const made = okOf(await make());
    expect(made).toEqual(trial);
    expect(made.room).toMatchObject({ name: "Bedroom", height: 2.6, floor: "ash", walls: "sage", pieces: [{ kind: "bed", at: [1.6, 2.57], turn: 180, colour: "slate" }], openings: [{ kind: "door", wall: 1, from: 2.4, to: 3.25 }], screens: [] });
    expect(made.made).toEqual([made.room.openings[0]!.id, made.room.pieces[0]!.id]);
    expect(await readRooms()).toMatchObject({ open: made.room.id, rooms: [{ id: "room-1" }, { id: "room-2" }, { id: made.room.id, name: "Bedroom" }] });
    // Asked again, for want of the answer: the room as it is, and no second one.
    expect(okOf(await make())).toEqual(made);
    expect((await readRooms()).rooms).toHaveLength(3);
    expect(okOf(await make({ trial: true }))).toEqual(made);
  });

  it("is not made again once it was set aside", async () => {
    const { room } = okOf(await make());
    okOf(await ask("list", { do: "set_aside", room: room.id, seen: room.seen }));
    expect(await make()).toEqual({ no: { code: "not_found", about: room.id } });
  });

  it("is refused whole for one change that does not fit, and where there is no place for a room", async () => {
    expect(await make({ changes: [...bedroom.changes, { do: "put", kind: "bed", at: [9, 9] }] })).toEqual({ no: { code: "does_not_fit", about: "changes.4" } });
    const rooms = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => ({ id: `room-${i + 1}`, ...(i > 0 && { config: DEFAULT_ROOM_MAP }) }));
    file.state.roomLayouts = { activeId: "room-1", rooms };
    expect(await make()).toEqual({ no: { code: "full", about: undefined, most: ROOM_LAYOUTS_MAX } });
    expect(file.writes).toBe(0);
  });
});

describe("the list", () => {
  const list = (given: object) => ask<CalledRooms>("list", given);
  const both = async (given: object): Promise<CalledRooms> => {
    const [writes, before] = [file.writes, structuredClone(file.state)];
    const trial = await list({ ...given, trial: true });
    expect([file.writes, file.state]).toEqual([writes, before]);
    const done = await list(given);
    expect(done).toEqual(trial);
    return okOf(done);
  };

  it.each([true, false])("is opened, named, copied and set aside, each as its trial said, with the editor open: %s", async (isOpen) => {
    if (isOpen) await openMap();
    expect(await both({ do: "open", room: "room-2" })).toMatchObject({ open: "room-2" });
    if (map) expect(map.view().map.roomId).toBe("room-2");
    expect((await both({ do: "rename", room: "room-2", name: "Office" })).rooms).toEqual([{ id: "room-1", name: "Living room" }, { id: "room-2", name: "Office" }]);
    const copied = await both({ do: "copy", room: "room-2", once: "copy-of-the-office" });
    expect(copied).toMatchObject({ open: "room-2", rooms: [{}, {}, { id: copied.made, name: "Office 2" }] });
    expect(okOf(await list({ do: "copy", room: "room-2", once: "copy-of-the-office" }))).toEqual(copied);
    expect((await readRoom(copied.made)).pieces).toEqual((await readRoom("room-2")).pieces);
    const left = await both({ do: "set_aside", room: copied.made, seen: seenOf(copied.made) });
    expect(left.rooms).toHaveLength(2);
    expect(left.removed).toEqual([{ id: "room-5", name: "Old living room" }, { id: copied.made, name: "Office 2" }]);
    const alone = await both({ do: "set_aside", room: "room-2", seen: seenOf("room-2") });
    expect(alone).toMatchObject({ open: "room-1", rooms: [{ id: "room-1" }] });
    expect(await list({ do: "set_aside", room: "room-1", seen: seenOf() })).toEqual({ no: { code: "last_room", about: "room-1" } });
  });

  it("puts a room back alike in the trial and for good, open or not", async () => {
    for (const room of ["room-1", "room-2"]) {
      okOf(await change(room, [{ do: "clear" }]));
      await both({ do: "put_back", room, seen: seenOf(room) });
      expect((await readRoom(room)).pieces.length).toBeGreaterThan(2);
    }
  });

  it("refuses a room that is not there, one that was changed since, and a seventh to set aside", async () => {
    for (const given of [{ do: "open" }, { do: "rename", name: "Mine" }, { do: "copy", once: "copy-of-the-office" }, { do: "set_aside", seen: "x" }, { do: "put_back", seen: "x" }]) {
      expect(await list({ ...given, room: "room-9" })).toEqual({ no: { code: "not_found", about: "room-9" } });
      expect(await list({ ...given, room: "room-9", trial: true })).toEqual({ no: { code: "not_found", about: "room-9" } });
    }
    expect(await list({ do: "set_aside", room: "room-2", seen: "old" })).toEqual({ no: { code: "changed", about: "room-2" } });
    file.state.roomCopies!.removed = Array.from({ length: 6 }, (_, i) => ({ id: `gone-${i}`, place: 0, config: DEFAULT_ROOM_MAP, at: 0 }));
    expect(await list({ do: "set_aside", room: "room-2", seen: seenOf("room-2") })).toEqual({ no: { code: "full", most: 6 } });
    expect(file.writes).toBe(0);
  });
});

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { initI18n } from "@/features/i18n/i18n";
import { createRoomMap, type RoomMap } from "@/features/room-map/state/roomWriter";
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

describe("what comes in", () => {
  it.each([["no JSON", "{"], ["nothing", ""], ["a list", "[]"], ["null", "null"], ["another message", '{"type":"answer","id":1}'], ["no number to answer to", '{"type":"ask","call":"rooms"}'], ["a number that is none", '{"type":"ask","id":1e400,"call":"rooms"}'], ["too much", JSON.stringify({ type: "ask", id: 1, call: "rooms", with: "ü".repeat(140_000) })], ["a word deeper than any call", "[".repeat(100_000)]])("is no call: %s", async (_what, text) => {
    expect(await answerCall(text)).toBeNull();
  });

  it("is passed over where it is not known, but for inside a change", async () => {
    expect(okOf(await ask("rooms", { later: 1 }))).toBeTruthy();
    expect(await ask("change", { room: "room-1", seen: seenOf(), trial: true, later: 1, changes: [{ do: "clear", later: 1 }] })).toEqual({ no: { code: "not_understood", about: "changes.0.later" } });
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

describe("reading", () => {
  it("writes nothing, whatever is read", async () => {
    await readRooms();
    await readRoom();
    await readRoom("room-2");
    await ask("catalogue");
    expect(file.writes).toBe(0);
  });
});

describe.each([["on screen", true], ["with the editor closed", false]])("a change of the open room, %s", (_how, isOpen) => {
  beforeEach(async () => {
    if (isOpen) await openMap();
  });

  it("does all of a call or nothing", async () => {
    const before = onFile();
    expect(await change("room-1", [...moved, { do: "take_out", id: "p-2" }])).toEqual({ no: { code: "locked", about: "p-2" } });
    expect(onFile()).toEqual(before);
    expect(file.writes).toBe(0);
  });
});

describe.each([["on screen", true], ["with the editor closed", false]])("the last change undone, %s", (_how, isOpen) => {
  const undo = (room = "room-1", trial = false) => ask<CalledRooms>("list", { do: "undo", room, ...(trial && { trial }) });
  beforeEach(async () => {
    if (isOpen) await openMap();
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
});

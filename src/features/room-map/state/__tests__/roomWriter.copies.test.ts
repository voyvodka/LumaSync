import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { REMOVED_ROOMS_MAX } from "@/shared/contracts/roomCopies";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import type { StoredRooms } from "../../model/storedRooms";
import { roomCopiesOf } from "../../model/roomCopies";
import { deleteOpenRoom, deleteRoom, switchRoom } from "../../model/roomLayouts";
import type { RoomMap } from "../roomWriter";

const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: 0,
  full: false,
  /** While there is one, a read or a write waits for it. */
  reading: null as Promise<void> | null,
  writing: null as Promise<void> | null,
  saved: new Set<() => void>(),
}));
/** Holds the next reads or writes until it is called. */
function hold(what: "reading" | "writing") {
  let release = () => {};
  file[what] = new Promise((resolve) => (release = resolve));
  return () => {
    file[what] = null;
    release();
  };
}

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => {
      if (file.reading) await file.reading;
      return structuredClone(file.state);
    },
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.writing) await file.writing;
      const partial = fn(structuredClone(file.state));
      if (partial === null) return file.state;
      if (file.full) throw new Error("disk full");
      file.writes += 1;
      file.state = asRustReads({ ...file.state, ...partial });
      return file.state;
    },
    onSaved: (listener: () => void) => {
      file.saved.add(listener);
      return () => file.saved.delete(listener);
    },
  },
}));

const onDisk = () => file.state as unknown as StoredRooms;
const plan = { id: "plan", path: "C:/data/room-map-backgrounds/plan.png", label: "Plan", offsetX: 0, offsetY: 0, scale: 1 };
const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (...ids: string[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: ids.map(piece), imageLayers: [plan] });
const add = (id: string) => (now: RoomMapConfig) => ({ furniture: [...now.furniture, piece(id)] });
const idsIn = (config: RoomMapConfig | undefined) => config?.furniture.map((one) => one.id);
const idsOnDisk = (id: string) => {
  const { roomMap, roomLayouts } = onDisk();
  return idsIn(roomLayouts!.activeId === id ? roomMap : roomLayouts!.rooms.find((one) => one.id === id)?.config);
};
const copies = () => roomCopiesOf(onDisk());
const copied = (id: string) => idsIn(copies().changed.find((copy) => copy.roomId === id)?.config);

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

let app: typeof import("../roomWriter");
let closing: (() => void)[] = [];
async function openMap(): Promise<RoomMap> {
  const map = app.createRoomMap();
  closing.push(map.open(() => {}));
  await settle();
  return map;
}
/** Everything in memory is gone, and what is on file is all there is. */
async function restart() {
  for (const close of closing) close();
  closing = [];
  await settle();
  vi.resetModules();
  app = await import("../roomWriter");
}
const outside = (id: string, roomId = "a") => app.writeFromOutside({ roomId, edit: add(id), until: Date.now() + 60_000 });
const remove = (roomId: string) => app.removeFromOutside({ roomId, until: Date.now() + 60_000 });

beforeEach(async () => {
  Object.assign(file, {
    state: { roomMap: room("a-sofa"), roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room("b-sofa") }] }, ledStrips: [], lastSection: "lights" } satisfies Partial<ShellState>,
    writes: 0,
    full: false,
    reading: null,
    writing: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  await restart();
});
afterEach(async () => {
  file.full = false;
  for (const close of closing) close();
  closing = [];
  await settle();
  vi.restoreAllMocks();
});

describe.each([["with the map open", true], ["with the map closed", false]])("a room changed from outside, %s", (_how, isOpen) => {
  beforeEach(async () => {
    if (isOpen) await openMap();
  });

  it.each(["a", "b"])("is copied in the write of the first change alone, and put back after a restart: room %s", async (id) => {
    expect(await outside("out", id)).toBe("written");
    expect(file.writes).toBe(1);
    await outside("out-2", id);
    expect(copied(id)).toEqual([`${id}-sofa`]);
    expect(copies().changed).toMatchObject([{ roomId: id, edited: false }]);

    await restart();
    if (isOpen) await openMap();
    expect(await app.putRoomBack({ roomId: id, unlessEdited: true })).toBe("back");
    expect(idsOnDisk(id)).toEqual([`${id}-sofa`]);
    expect(file.state).not.toHaveProperty("roomCopies");
    expect(await app.putRoomBack({ roomId: id })).toBe("none");
  });

  it("is not put back over the user's own edits by anybody else", async () => {
    await outside("out");
    const map = isOpen ? null : await openMap();
    if (map) map.apply("a", add("mine"));
    else file.state = { ...file.state, roomMap: { ...onDisk().roomMap!, dimensions: { ...DEFAULT_ROOM_MAP.dimensions, widthMeters: 7 } } };
    await settle();
    expect(copies().changed).toMatchObject([{ edited: true }]);
    expect(await app.putRoomBack({ roomId: "a", unlessEdited: true })).toBe("edited");
    expect(await app.putRoomBack({ roomId: "a" })).toBe("back");
    expect(idsOnDisk("a")).toEqual(["a-sofa"]);
  });

  it("is removed whole, open or not, and brought back after a restart", async () => {
    await outside("out");
    expect(await remove("a")).toBe("removed");
    expect(onDisk().roomLayouts).toMatchObject({ activeId: "b", rooms: [{ id: "b" }] });
    expect(idsIn(onDisk().roomMap)).toEqual(["b-sofa"]);
    expect(await remove("b")).toBe("last");

    await restart();
    const map = isOpen ? await openMap() : null;
    expect(await app.bringRoomBack("a")).toBe("back");
    // Beside the open room: the lights stay with the one they follow.
    expect(onDisk().roomLayouts).toMatchObject({ activeId: "b", rooms: [{ id: "a" }, { id: "b" }] });
    if (map) expect(map.view().layouts?.rooms.map((one) => one.id)).toEqual(["a", "b"]);
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out"]);
    expect(onDisk().roomLayouts!.rooms[0]!.config!.imageLayers).toEqual([plan]);
    expect(copied("a")).toEqual(["a-sofa"]);
    expect(copies().removed).toEqual([]);
  });

  it("is kept as it is by the user's word", async () => {
    await outside("out");
    expect(await app.keepRoom("a")).toBe(true);
    expect(file.state).not.toHaveProperty("roomCopies");
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out"]);
    await outside("out-2");
    expect(copied("a")).toEqual(["a-sofa", "out"]);
  });
});

describe("the room on screen", () => {
  it("has no way back while an undo has taken it there, and has it again after the redo", async () => {
    const map = await openMap();
    await outside("out");
    map.undo();
    await settle();
    expect(copies().changed).toEqual([]);
    map.redo();
    await settle();
    expect(copied("a")).toEqual(["a-sofa"]);
    expect(copies().changed).toMatchObject([{ edited: false }]);
    map.undo();
    map.apply("a", add("mine"));
    await settle();
    expect(copies().changed).toEqual([]);
  });

  it("is put back as one step, and undoing that keeps the way back", async () => {
    const map = await openMap();
    await outside("out");
    map.apply("a", add("mine"));
    await settle();
    expect(await app.putRoomBack({ roomId: "a" })).toBe("back");
    expect(idsIn(map.view().map.config)).toEqual(["a-sofa"]);
    map.undo();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out", "mine"]);
    expect(copied("a")).toEqual(["a-sofa"]);
    expect(copies().changed).toMatchObject([{ edited: true }]);
  });

  it("takes its copy to the file with the save that lands, when the first did not", async () => {
    const map = await openMap();
    file.full = true;
    expect(await outside("out")).toBe("unsaved");
    expect(await outside("out-2")).toBe("unsaved");
    map.apply("a", add("mine"));
    await settle();
    file.full = false;
    map.retrySave();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out", "out-2", "mine"]);
    expect(copied("a")).toEqual(["a-sofa"]);
    expect(copies().changed).toMatchObject([{ edited: true }]);
  });

  it("can be put back before any of it was saved", async () => {
    await openMap();
    file.full = true;
    await outside("out");
    expect(await app.putRoomBack({ roomId: "a", unlessEdited: true })).toBe("unsaved");
    file.full = false;
    await outside("out-2");
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out-2"]);
    expect(copied("a")).toEqual(["a-sofa"]);
  });

  it("takes its copy along when the map closes on a failed save, and when another room opens", async () => {
    const map = await openMap();
    file.full = true;
    await outside("out");
    for (const close of closing) close();
    closing = [];
    await settle();
    file.full = false;
    for (const listener of [...file.saved]) listener();
    await settle();
    expect([idsOnDisk("a"), copied("a")]).toEqual([["a-sofa", "out"], ["a-sofa"]]);

    await app.keepRoom("a");
    const again = await openMap();
    file.full = true;
    await outside("out-2");
    file.full = false;
    expect(await again.changeRoom((layouts, now, strips) => switchRoom(layouts, now, "b", strips, () => "new"))).toBe("opened");
    expect([idsOnDisk("a"), copied("a")]).toEqual([["a-sofa", "out", "out-2"], ["a-sofa", "out"]]);
    expect(map.view().map.roomId).toBe("a");
  });

  it("goes with what is not saved of it yet when it is removed", async () => {
    const map = await openMap();
    file.full = true;
    map.apply("a", add("mine"));
    await settle();
    file.full = false;
    expect(await remove("a")).toBe("removed");
    expect(idsIn(copies().removed[0]!.config)).toEqual(["a-sofa", "mine"]);
    expect(map.view().map).toMatchObject({ roomId: "b", past: [] });
    expect(map.view().error).toBeNull();
  });

  it("is not removed while the user holds something, nor when the caller changes its mind or is late", async () => {
    const map = await openMap();
    window.dispatchEvent(new Event("pointerdown"));
    const asked = remove("a");
    await settle();
    expect(file.writes).toBe(0);
    window.dispatchEvent(new Event("pointerup"));
    expect(await asked).toBe("removed");
    expect(map.view().map.roomId).toBe("b");
    await app.bringRoomBack("a");
    const { writes } = file;
    expect(await app.removeFromOutside({ roomId: "b", allow: (now) => now.furniture.length > 5, until: Date.now() + 1000 })).toBe("refused");
    expect(await app.removeFromOutside({ roomId: "a", until: Date.now() - 1 })).toBe("late");
    expect(await remove("nowhere")).toBe("gone");
    expect(file.writes).toBe(writes);
  });
});

describe("what no person did to a room changed from outside", () => {
  const isEdited = () => copies().changed.map((copy) => copy.edited);

  it("is no edit: another room's strip that comes in as it opens", async () => {
    const strip = { stripId: "s", startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60, portName: "COM3" };
    file.state = { ...file.state, roomMap: { ...room("a-sofa"), usbStrips: [strip] } };
    const map = await openMap();
    await outside("out", "b");
    expect(await map.changeRoom((layouts, now, strips) => switchRoom(layouts, now, "b", strips, () => "new"))).toBe("opened");
    expect(onDisk().roomMap!.usbStrips).toMatchObject([{ portName: "COM3" }]);
    expect(isEdited()).toEqual([false]);
  });

  it("is no edit: a light the bridge names, and new numbers reach the copies in the same write", async () => {
    const light = (name: string, index: number) => ({ index, channelId: index, lightKey: `${name}:0`, lightIds: [], positionX: 0.2, positionY: 0.4, positionZ: 0, lightCount: 1, autoRegion: "center" as const });
    const map = await openMap();
    await map.takeLights({ areaId: "area", channels: [light("left", 0), light("right", 1)] });
    await outside("out");
    const { writes } = file;
    await map.takeLights({ areaId: "area", channels: [light("right", 0), light("lamp", 1)] });
    expect(file.writes).toBe(writes + 1);
    expect(isEdited()).toEqual([false]);
    expect(copies().changed[0]!.config.hueChannels).toMatchObject([{ lightKey: "right:0", channelIndex: 0 }]);
    expect(await app.putRoomBack({ roomId: "a", unlessEdited: true })).toBe("back");
    expect(onDisk().roomMap!.hueChannels).toMatchObject([{ lightKey: "right:0", channelIndex: 0 }, { lightKey: "lamp:0", channelIndex: 1 }]);
  });

  it("reaches a copy that is not on file yet", async () => {
    const light = (name: string, index: number) => ({ index, channelId: index, lightKey: `${name}:0`, lightIds: [], positionX: 0.2, positionY: 0.4, positionZ: 0, lightCount: 1, autoRegion: "center" as const });
    const map = await openMap();
    await map.takeLights({ areaId: "area", channels: [light("left", 0), light("right", 1)] });
    file.full = true;
    await outside("out");
    file.full = false;
    await map.takeLights({ areaId: "area", channels: [light("right", 0), light("left", 1)] });
    map.retrySave();
    await settle();
    expect(copied("a")).toEqual(["a-sofa"]);
    expect(copies().changed[0]!.config.hueChannels.map((one) => [one.lightKey, one.channelIndex])).toEqual(onDisk().roomMap!.hueChannels.map((one) => [one.lightKey, one.channelIndex]));
    expect(copies().changed[0]!.config.hueChannels).toHaveLength(2);
  });
});

describe("the way back, through the undo history", () => {
  const wayBack = () => [copied("a"), copies().changed[0]?.edited];

  it("tells an edit by hand between two changes from outside", async () => {
    const map = await openMap();
    await outside("out");
    map.apply("a", add("mine"));
    await outside("out-2");
    expect(wayBack()).toEqual([["a-sofa"], true]);
    expect(await app.putRoomBack({ roomId: "a", unlessEdited: true })).toBe("edited");
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out", "mine", "out-2"]);
    map.undo();
    map.undo();
    await settle();
    expect(wayBack()).toEqual([["a-sofa"], false]);
  });

  it("is not there for a room from before the change, however far back, and the next one starts anew", async () => {
    const map = await openMap();
    map.apply("a", add("mine"));
    await outside("out");
    for (let i = 0; i < 2; i++) {
      map.undo();
      await settle();
      expect(wayBack()).toEqual([undefined, undefined]);
    }
    map.redo();
    await settle();
    expect(wayBack()).toEqual([undefined, undefined]);
    map.redo();
    await settle();
    expect(wayBack()).toEqual([["a-sofa", "mine"], false]);
    map.undo();
    map.undo();
    map.apply("a", add("other"));
    await outside("out-2");
    expect(wayBack()).toEqual([["a-sofa", "other"], false]);
  });

  it("is there again when a put back is undone from under a later edit", async () => {
    const map = await openMap();
    await outside("out");
    await app.putRoomBack({ roomId: "a" });
    map.apply("a", add("mine"));
    await settle();
    expect(wayBack()).toEqual([undefined, undefined]);
    map.undo();
    map.undo();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out"]);
    expect(wayBack()).toEqual([["a-sofa"], false]);
  });

  it("is not made for a change that never reached the file and was undone", async () => {
    const map = await openMap();
    file.full = true;
    await outside("out");
    map.undo();
    map.apply("a", add("mine"));
    await settle();
    file.full = false;
    map.retrySave();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "mine"]);
    expect(file.state).not.toHaveProperty("roomCopies");
  });

  it("goes with the user's own edits back to the room as it was, and an edit from there is none from outside", async () => {
    const map = await openMap();
    await outside("out");
    map.apply("a", (now) => ({ furniture: now.furniture.filter((one) => one.id !== "out") }));
    await settle();
    expect(wayBack()).toEqual([undefined, undefined]);
    map.apply("a", add("mine"));
    await settle();
    expect(wayBack()).toEqual([undefined, undefined]);
  });

  it("comes along when the room opens", async () => {
    const map = await openMap();
    await outside("out", "b");
    await map.changeRoom((layouts, now, strips) => switchRoom(layouts, now, "b", strips, () => "new"));
    map.apply("b", add("mine"));
    await settle();
    expect(copied("b")).toEqual(["b-sofa"]);
    expect(await app.putRoomBack({ roomId: "b" })).toBe("back");
    expect(idsOnDisk("b")).toEqual(["b-sofa"]);
  });

  it("stays gone in every step once the user keeps the room", async () => {
    const map = await openMap();
    await outside("out");
    map.apply("a", add("mine"));
    await settle();
    await app.keepRoom("a");
    map.undo();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out"]);
    expect(file.state).not.toHaveProperty("roomCopies");
  });
});

describe("what the user does while the file is slow", () => {
  it.each([
    ["a held key's step", (map: RoomMap) => map.apply("a", add("mine"), { gesture: "nudge", continued: true })],
    ["a press, and an edit when it is let go", (map: RoomMap) => {
      window.dispatchEvent(new Event("pointerdown"));
      setTimeout(() => {
        map.apply("a", add("mine"));
        window.dispatchEvent(new Event("pointerup"));
      }, 20);
    }],
  ])("comes before the put back that waits for a read: %s", async (_what, act) => {
    const map = await openMap();
    await outside("out");
    const release = hold("reading");
    const asked = app.putRoomBack({ roomId: "a", unlessEdited: true });
    await settle();
    act(map);
    release();
    expect(await asked).toBe("edited");
    await settle();
    expect(idsIn(map.view().map.config)).toEqual(["a-sofa", "out", "mine"]);
    expect(idsOnDisk("a")).toEqual(["a-sofa", "out", "mine"]);
    expect(await app.putRoomBack({ roomId: "a" })).toBe("back");
    expect([idsOnDisk("a"), idsIn(map.view().map.config)]).toEqual([["a-sofa"], ["a-sofa"]]);
  });

  it("goes to the file when the map closes while the put back reads", async () => {
    await openMap();
    await outside("out");
    const release = hold("reading");
    const asked = app.putRoomBack({ roomId: "a" });
    await settle();
    for (const close of closing) close();
    closing = [];
    release();
    expect(await asked).toBe("back");
    expect(idsOnDisk("a")).toEqual(["a-sofa"]);
  });

  it("is in the room that is removed meanwhile, wherever it is kept by then", async () => {
    const map = await openMap();
    await outside("out");
    const release = hold("writing");
    const asked = remove("a");
    await settle();
    map.apply("a", add("mine"));
    release();
    expect(await asked).toBe("removed");
    await settle();
    // A floor plan that was still being copied in.
    map.apply("a", (now) => ({ imageLayers: [...now.imageLayers, { ...plan, id: "plan-2" }] }));
    await settle();
    expect(idsOnDisk("b")).toEqual(["b-sofa"]);
    const [gone] = copies().removed;
    expect(idsIn(gone!.config)).toEqual(["a-sofa", "out", "mine"]);
    expect(gone!.config.imageLayers.map((one) => one.id)).toEqual(["plan", "plan-2"]);
    expect(idsIn(gone!.before!.config)).toEqual(["a-sofa"]);
    // From outside there is no such room any more.
    expect(await outside("out-2")).toBe("gone");
    expect(await app.bringRoomBack("a")).toBe("back");
    expect(copies().changed).toMatchObject([{ roomId: "a", edited: true }]);
  });

  it("stays owed to the removed room when that write fails, and gets there with the next", async () => {
    const map = await openMap();
    await remove("a");
    file.full = true;
    map.apply("a", add("late"));
    await settle();
    expect(map.view().error).toBe("disk full");
    file.full = false;
    expect(await outside("out")).toBe("gone");
    map.retrySave();
    await settle();
    expect(idsIn(copies().removed[0]!.config)).toEqual(["a-sofa", "late"]);
    expect(map.view().error).toBeNull();
  });
});

describe("a removal", () => {
  it("that is refused keeps an edit that was never saved, one from the last visit too", async () => {
    const before = await openMap();
    file.full = true;
    before.apply("a", add("mine"));
    await settle();
    for (const close of closing) close();
    closing = [];
    await settle();
    const map = await openMap();
    expect(map.view().error).toBe("disk full");
    file.full = false;
    expect(await app.removeFromOutside({ roomId: "a", allow: () => false, until: Date.now() + 1000 })).toBe("refused");
    map.retrySave();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "mine"]);
  });

  it("is no edit of the neighbour that opens by it, with the map closed too", async () => {
    const strip = { stripId: "s", startX: 1, startY: 0, endX: 3, endY: 0, ledCount: 60, portName: "COM3" };
    file.state = { ...file.state, roomMap: { ...room("a-sofa"), usbStrips: [strip] } };
    await outside("out", "b");
    expect(await remove("a")).toBe("removed");
    expect(onDisk().roomMap!.usbStrips).toHaveLength(1);
    expect(copies().changed).toMatchObject([{ roomId: "b", edited: false }]);
  });

  it("by hand of the open room takes its copy along, and leaves nothing aside", async () => {
    const map = await openMap();
    await outside("out");
    await outside("out", "b");
    expect(await map.changeRoom((layouts, now, strips) => deleteOpenRoom(layouts, now, strips, () => "new"))).toBe("opened");
    expect(copies().removed).toEqual([]);
    expect((file.state.roomCopies as { changed: { roomId: string }[] }).changed.map((copy) => copy.roomId)).toEqual(["b"]);
  });
});

describe("removed rooms", () => {
  it("are never pushed out: the seventh removal is refused until the user clears one", async () => {
    const rooms = Array.from({ length: 12 }, (_, i) => (i === 0 ? { id: "r0" } : { id: `r${i}`, config: room(`sofa-${i}`) }));
    file.state = { ...file.state, roomLayouts: { activeId: "r0", rooms } };
    for (let i = 1; i <= REMOVED_ROOMS_MAX; i++) expect(await remove(`r${i}`)).toBe("removed");
    expect(await remove("r7")).toBe("full");
    // Work of the user's fills the list again and takes none of them.
    const map = await openMap();
    for (let i = 0; i < 6; i++) await map.changeRoom((layouts, now) => ({ roomMap: now, roomLayouts: { activeId: `n${i}`, rooms: [...layouts.rooms.map((one) => (one.id === layouts.activeId ? { ...one, config: now } : one)), { id: `n${i}` }] } }));
    expect(onDisk().roomLayouts!.rooms).toHaveLength(12);
    expect(await outside("out", "r7")).toBe("written");
    expect(copies().removed.map((one) => idsIn(one.config))).toEqual([1, 2, 3, 4, 5, 6].map((i) => [`sofa-${i}`]));
    expect(await app.bringRoomBack("r1")).toBe("full");
    expect(await app.clearRemovedRoom("r2")).toBe(true);
    expect(await remove("r7")).toBe("removed");
    expect(await app.bringRoomBack("r1")).toBe("back");
    expect(copies().removed.map((one) => one.id)).toEqual(["r3", "r4", "r5", "r6", "r7"]);
  });

  it("stay as they were when the file cannot be written", async () => {
    file.full = true;
    expect(await remove("b")).toBe("failed");
    expect(await app.clearRemovedRoom("b")).toBe(false);
    file.full = false;
    expect(idsOnDisk("b")).toEqual(["b-sofa"]);
    expect(file.state).not.toHaveProperty("roomCopies");
  });

  it("are the user's to delete in the list with the copy of the room", async () => {
    const map = await openMap();
    await outside("out", "b");
    expect(await map.editLayouts((layouts) => deleteRoom(layouts, "b"))).toBe(true);
    expect(file.state).not.toHaveProperty("roomCopies");
  });
});

describe("the copies", () => {
  it("are nothing a room on file is made of: only what was asked for is written", async () => {
    await outside("out", "b");
    const { roomMap, lastSection } = file.state;
    expect(roomMap).toEqual(JSON.parse(JSON.stringify(room("a-sofa"))));
    expect(lastSection).toBe("lights");
    expect(Object.keys(file.state).sort()).toEqual(["lastSection", "ledStrips", "roomCopies", "roomLayouts", "roomMap"]);
  });
});

describe("a gesture that ends where it began", () => {
  // One arrow step back stood on the copy itself, and the step forth read as an edit from there.
  it("keeps the way back, also through the place the room had before the change from outside", async () => {
    const map = await openMap();
    const at = (x: number) => (now: RoomMapConfig) => ({ furniture: now.furniture.map((one) => ({ ...one, x })) });
    await app.writeFromOutside({ roomId: "a", edit: at(1.1), until: Date.now() + 60_000 });
    map.apply("a", at(1), { gesture: "nudge" });
    map.apply("a", at(1.1), { gesture: "nudge" });
    map.retrySave();
    await settle();
    expect(map.view().map.config.furniture[0]!.x).toBe(1.1);
    expect(copies().changed).toMatchObject([{ roomId: "a", edited: false }]);
    await restart();
    expect(await app.putRoomBack({ roomId: "a", unlessEdited: true })).toBe("back");
    expect(onDisk().roomMap!.furniture[0]!.x).toBe(1);
  });
});

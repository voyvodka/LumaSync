import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import type { StoredRooms } from "../../model/storedRooms";
import { roomCopiesOf } from "../../model/roomCopies";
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
});

describe("the room on screen", () => {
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
});

describe("the way back, through the undo history", () => {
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
});


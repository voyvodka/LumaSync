import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import { switchRoom } from "../../model/roomLayouts";
import { createRoomMap, type OutsideWrite, type OutsideWriteResult, type RoomMap, type RoomMapView, writeFromOutside } from "../roomWriter";

type Rooms = Pick<ShellState, "roomMap" | "roomLayouts">;

// The file: `gate` holds the next writes back and `full` refuses them.
const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: 0,
  gate: null as Promise<void> | null,
  full: false,
  /** What another window writes between the read and the write, once. */
  meanwhile: null as (() => void) | null,
  saved: new Set<(saved: object) => void>(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => structuredClone(file.state),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.gate) await file.gate;
      if (file.meanwhile) {
        fn(structuredClone(file.state));
        file.meanwhile();
        file.meanwhile = null;
      }
      const partial = fn(structuredClone(file.state));
      if (partial === null) return file.state;
      if (file.full) throw new Error("disk full");
      file.writes += 1;
      file.state = { ...file.state, ...asRustReads(partial) };
      return file.state;
    },
    onSaved: (listener: (saved: object) => void) => {
      file.saved.add(listener);
      return () => file.saved.delete(listener);
    },
  },
}));

const onDisk = () => file.state as unknown as Rooms;
const idsOnDisk = (id: string) => {
  const { activeId, rooms } = onDisk().roomLayouts!;
  return (activeId === id ? onDisk().roomMap : rooms.find((one) => one.id === id)?.config)?.furniture.map((one) => one.id);
};

const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (...ids: string[]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, furniture: ids.map(piece) });
const TWO: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room("b-sofa") }] };
const wide = { dimensions: { widthMeters: 7, depthMeters: 4, heightMeters: 2.5 } };
const add = (id: string) => (now: RoomMapConfig) => ({ furniture: [...now.furniture, piece(id)] });

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
function hold() {
  let release = () => {};
  file.gate = new Promise((resolve) => {
    release = () => {
      file.gate = null;
      resolve();
    };
  });
  return () => release();
}
const press = () => window.dispatchEvent(new Event("pointerdown"));
const letGo = () => window.dispatchEvent(new Event("pointerup"));

let closing: (() => void)[] = [];
async function openMap(): Promise<{ map: RoomMap; close: () => void }> {
  const map = createRoomMap();
  const close = map.open(() => {});
  closing.push(close);
  await settle();
  return { map, close: () => (closing = closing.filter((one) => one !== close)) && close() };
}
/** What stands on the floor of the room on screen. */
const shown = (map: RoomMap) => map.view().map.config.furniture.map((one) => one.id);

/** The write under way; `said` is its answer once there is one. */
function write(over: Partial<OutsideWrite> = {}) {
  const asked: { said: OutsideWriteResult | null } = { said: null };
  void writeFromOutside({ roomId: "a", edit: add("outside"), until: Date.now() + 60_000, ...over }).then((is) => (asked.said = is));
  return asked;
}

beforeEach(() => {
  Object.assign(file, { state: { roomMap: room("a-sofa"), roomLayouts: TWO }, writes: 0, gate: null, full: false });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
// Closed with the file writable again, or what is still owed lands in the next test.
afterEach(async () => {
  vi.useRealTimers();
  file.full = false;
  for (const close of closing) close();
  closing = [];
  await settle();
  for (const listener of [...file.saved]) listener({});
  await settle();
  vi.restoreAllMocks();
});

describe("where a light looks, set while the map is open", () => {
  const lit = { ...room("a-sofa"), hueChannels: [{ channelIndex: 0, channelId: 0, entertainmentAreaId: "area-1", x: 0, y: 1, z: 0 }] };
  const setLook = async (lookAt: object | null) => {
    const now = onDisk().roomMap!;
    file.state = { ...file.state, roomMap: { ...now, hueChannels: now.hueChannels.map((light) => ({ ...light, lookAt })) } };
    for (const listener of [...file.saved]) listener(file.state);
    await settle();
  };
  const lookOf = (config: RoomMapConfig | undefined) => config?.hueChannels[0]?.lookAt ?? null;

  it("comes in without a step to undo, and no undo or save takes it back", async () => {
    file.state = { roomMap: lit, roomLayouts: TWO };
    const { map } = await openMap();
    map.apply("a", wide);
    await settle();
    const steps = map.view().map.past.length;

    await setLook({ dx: 0.2, dy: 0 });
    expect(lookOf(map.view().map.config)).toEqual({ dx: 0.2, dy: 0 });
    expect(map.view().map.past).toHaveLength(steps);

    map.undo();
    await settle();
    expect(lookOf(map.view().map.config)).toEqual({ dx: 0.2, dy: 0 });
    expect(lookOf(onDisk().roomMap)).toEqual({ dx: 0.2, dy: 0 });

    await setLook(null);
    map.redo();
    await settle();
    expect(map.view().map.config.dimensions.widthMeters).toBe(7);
    expect(lookOf(map.view().map.config)).toBeNull();
    expect(lookOf(onDisk().roomMap)).toBeNull();
  });
});

describe("a save that lands", () => {
  it("shows nothing new, or the room was rendered once more for it", async () => {
    const map = createRoomMap();
    const show = vi.fn<(view: RoomMapView) => void>();
    closing.push(map.open(show));
    await settle();
    show.mockClear();
    map.apply("a", add("mine"));
    await settle();
    expect(file.writes).toBe(1);
    expect(show).toHaveBeenCalledTimes(1);
  });
});

describe("a write from outside the editor, into the room on screen", () => {
  it("is on file and on screen, and one undo step", async () => {
    const { map } = await openMap();
    map.apply("a", add("mine"));
    const asked = write();
    await settle();
    expect(asked.said).toBe("written");
    expect(shown(map)).toEqual(["a-sofa", "mine", "outside"]);
    expect(idsOnDisk("a")).toEqual(["a-sofa", "mine", "outside"]);
    map.undo();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "mine"]);
  });

  it("waits until what is held is let go, sees where it was put, and is a step after it", async () => {
    const { map } = await openMap();
    press();
    const seen = vi.fn(add("outside"));
    const asked = write({ edit: seen });
    await settle();
    expect(seen).not.toHaveBeenCalled();
    expect(file.writes).toBe(0);

    letGo();
    map.apply("a", add("dropped"));
    await settle();
    expect(asked.said).toBe("written");
    expect(seen.mock.calls[0]![0].furniture.map((one) => one.id)).toEqual(["a-sofa", "dropped"]);
    expect(idsOnDisk("a")).toEqual(["a-sofa", "dropped", "outside"]);
    map.undo();
    expect(shown(map)).toEqual(["a-sofa", "dropped"]);
    map.undo();
    expect(shown(map)).toEqual(["a-sofa"]);
  });

  it("waits for a hold begun while it was still behind another write", async () => {
    const { map } = await openMap();
    const release = hold();
    map.apply("a", add("mine"));
    const asked = write();
    press();
    release();
    await settle();
    expect(asked.said).toBeNull();
    expect(shown(map)).toEqual(["a-sofa", "mine"]);
    letGo();
    await settle();
    expect(shown(map)).toEqual(["a-sofa", "mine", "outside"]);
  });

  it("waits for a held key's steps, which stay one", async () => {
    const { map } = await openMap();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const step = (width: number) => map.apply("a", { dimensions: { ...wide.dimensions, widthMeters: width } }, { gesture: "resize", continued: true });
    step(6);
    const asked = write();
    await vi.advanceTimersByTimeAsync(300);
    step(7);
    await vi.advanceTimersByTimeAsync(300);
    expect(asked.said).toBeNull();
    expect(shown(map)).toEqual(["a-sofa"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked.said).toBe("written");
    expect(onDisk().roomMap).toMatchObject({ ...wide, furniture: [{ id: "a-sofa" }, { id: "outside" }] });
    map.undo();
    expect(map.view().map.config).toMatchObject(wide);
    map.undo();
    expect(map.view().map.config.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
  });

  it("goes to the file when the map closes while it waits", async () => {
    const { close } = await openMap();
    press();
    const asked = write();
    await settle();
    close();
    await settle();
    expect(asked.said).toBe("written");
    expect(idsOnDisk("a")).toEqual(["a-sofa", "outside"]);
  });

  it("says that it is not on file, and goes there with the editor's retry", async () => {
    const { map } = await openMap();
    file.full = true;
    const asked = write();
    await settle();
    expect(asked.said).toBe("unsaved");
    expect(shown(map)).toEqual(["a-sofa", "outside"]);
    expect(map.view().error).toBe("disk full");
    // It changes nothing the second time, and is still not on file.
    const same = write({ edit: (now) => ({ furniture: now.furniture }) });
    await settle();
    expect(same.said).toBe("unsaved");
    file.full = false;
    map.retrySave();
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa", "outside"]);
    expect(map.view().error).toBeNull();
  });
});

describe("a write from outside the editor, into a room that is not on screen", () => {
  it("leaves the screen and its undo alone, and the list shows it", async () => {
    const { map } = await openMap();
    press();
    const asked = write({ roomId: "b" });
    await settle();
    // Nothing is held in that room.
    expect(asked.said).toBe("written");
    letGo();
    expect(idsOnDisk("b")).toEqual(["b-sofa", "outside"]);
    expect(map.view().map).toMatchObject({ past: [], config: { furniture: [{ id: "a-sofa" }] } });
    expect(map.view().layouts?.rooms[1]?.config?.furniture.map((one) => one.id)).toEqual(["b-sofa", "outside"]);
  });

  it("needs no map open, and follows the room's own rules", async () => {
    file.state = { roomMap: { ...room(), laidOut: { template: "bedroom" } } };
    const asked = write({ roomId: "room-1" });
    await settle();
    expect(asked.said).toBe("written");
    expect(onDisk().roomMap).toMatchObject({ furniture: [{ id: "outside" }], laidOut: { template: "bedroom", edited: true } });
  });

  it("goes into the room by where it is once a change of rooms before it is through", async () => {
    const { map } = await openMap();
    const release = hold();
    void map.changeRoom((layouts, now) => switchRoom(layouts, now, "b", [], () => "new"));
    const [left, opened] = [write(), write({ roomId: "b" })];
    release();
    await settle();
    expect([left.said, opened.said]).toEqual(["written", "written"]);
    expect(idsOnDisk("a")).toEqual(["a-sofa", "outside"]);
    expect(shown(map)).toEqual(["b-sofa", "outside"]);
    expect(map.view().map.past).toHaveLength(1);
  });

  it("sees and keeps an edit by hand that is still owed to the room", async () => {
    const { map } = await openMap();
    await Promise.all([map.changeRoom((layouts, now) => switchRoom(layouts, now, "b", [], () => "new")), settle()]);
    file.full = true;
    map.apply("a", add("late"));
    await settle();
    expect(map.view().error).toBe("disk full");
    const failed = write();
    await settle();
    expect(failed.said).toBe("failed");
    file.full = false;
    // Refused, it leaves what is owed as it was.
    write({ edit: () => null });
    await settle();
    expect(idsOnDisk("a")).toEqual(["a-sofa"]);
    const landed = write();
    await settle();
    expect(landed.said).toBe("written");
    expect(idsOnDisk("a")).toEqual(["a-sofa", "late", "outside"]);
    expect(map.view().error).toBeNull();
  });

  it("is not made later when it failed", async () => {
    file.full = true;
    const asked = write({ roomId: "b" });
    await settle();
    expect(asked.said).toBe("failed");
    file.full = false;
    for (const listener of [...file.saved]) listener({});
    const { map } = await openMap();
    map.retrySave();
    await settle();
    expect(idsOnDisk("b")).toEqual(["b-sofa"]);
  });

  it("keeps the notice of an edit on screen that is still not on file", async () => {
    const { map } = await openMap();
    file.full = true;
    map.apply("a", add("mine"));
    await settle();
    file.full = false;
    write({ roomId: "b" });
    await settle();
    expect(idsOnDisk("b")).toEqual(["b-sofa", "outside"]);
    expect(map.view().error).toBe("disk full");
  });
});

describe("a write from outside the editor that is not made", () => {
  it.each([["on screen", "a"], ["not on screen", "b"]])("is asked once and writes nothing when the caller says no: a room %s", async (_where, roomId) => {
    const { map } = await openMap();
    const asked = write({ roomId, edit: () => null });
    await settle();
    expect(asked.said).toBe("refused");
    expect(file.writes).toBe(0);
    expect(map.view().map.past).toEqual([]);
  });

  it("writes nothing for a room that is gone, or one that is so already", async () => {
    const { map } = await openMap();
    const shownSame = write({ edit: (now) => ({ furniture: [...now.furniture] }) });
    const gone = write({ roomId: "deleted" });
    const same = write({ roomId: "b", edit: (now) => ({ furniture: [...now.furniture] }) });
    await settle();
    expect([shownSame.said, gone.said, same.said]).toEqual(["written", "gone", "written"]);
    expect(map.view().map.past).toEqual([]);
    expect(file.writes).toBe(0);
  });

  it("says that the room is gone when another window deletes it as it is written", async () => {
    file.meanwhile = () => (file.state = { ...file.state, roomLayouts: { activeId: "a", rooms: [{ id: "a" }] } });
    const asked = write({ roomId: "b" });
    await settle();
    expect(asked.said).toBe("gone");
    expect(file.writes).toBe(0);
  });

  it("comes too late once the user lets go after its time", async () => {
    const { map } = await openMap();
    vi.useFakeTimers({ toFake: ["Date"] });
    press();
    const asked = write({ until: Date.now() + 1000 });
    vi.setSystemTime(Date.now() + 1001);
    letGo();
    await settle();
    expect(asked.said).toBe("late");
    expect(shown(map)).toEqual(["a-sofa"]);
    expect(file.writes).toBe(0);
  });

  it("comes too late while the file is waited for", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const release = hold();
    const asked = write({ roomId: "b", until: Date.now() + 1000 });
    await settle();
    vi.setSystemTime(Date.now() + 1001);
    release();
    await settle();
    expect(asked.said).toBe("late");
    expect(file.writes).toBe(0);
  });

  it.each([["on screen", "a"], ["not on screen", "b"]])("holds up none after it when its edit throws: a room %s", async (_where, roomId) => {
    const { map } = await openMap();
    const broken = () => {
      throw new Error("no such piece");
    };
    const [asked, next] = [write({ roomId, edit: broken }), write({ roomId })];
    await settle();
    expect([asked.said, next.said]).toEqual(["failed", "written"]);
    expect(map.view().error).toBeNull();
  });
});

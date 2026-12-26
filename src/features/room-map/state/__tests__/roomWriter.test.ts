import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import { createRoomMap, type OutsideWrite, type OutsideWriteResult, type RoomMap, writeFromOutside } from "../roomWriter";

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
const add = (id: string) => (now: RoomMapConfig) => ({ furniture: [...now.furniture, piece(id)] });

const settle = async () => {
  for (let i = 0; i < 4; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};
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
});

describe("a write from outside the editor that is not made", () => {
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
});

import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { ShellState } from "@/shared/contracts/shell";
import { asRustReads } from "@/test/illFormedText";

import type { HueAreaRead } from "../../model/hueLightNumbers";
import { addRoom, switchRoom } from "../../model/roomLayouts";
import { isCubeZone } from "../../model/zoneCube";
import { GESTURE_COALESCE_MS } from "../roomMapReducer";
import { type RoomChange, type RoomChangeResult, useRoomMapState } from "../useRoomMapState";

type Rooms = Pick<ShellState, "roomMap" | "roomLayouts">;

// The file: `gate` holds the next reads and writes back, `full` refuses the writes, `unreadable` the reads.
const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: 0,
  gate: null as Promise<void> | null,
  full: false,
  unreadable: false,
  saved: new Set<(saved: object) => void>(),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => {
      if (file.gate) await file.gate;
      if (file.unreadable) throw new Error("unreadable");
      return structuredClone(file.state);
    },
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.gate) await file.gate;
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
const roomOnDisk = (id: string) =>
  onDisk().roomLayouts!.activeId === id ? onDisk().roomMap : onDisk().roomLayouts!.rooms.find((one) => one.id === id)?.config;

const piece = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const light = (patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({ channelIndex: 0, channelId: 0, lightKey: "lamp:0", entertainmentAreaId: "area-1", x: 0, y: 0, z: 0, ...patch });
const strip: UsbStripPlacement = { stripId: "theirs", startX: 0, startY: 1, endX: 2, endY: 1, ledCount: 60 };
const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, ...patch });
const wide = (widthMeters: number) => ({ dimensions: { widthMeters, depthMeters: 4, heightMeters: 2.5 } });
const ONE_LIGHT: HueAreaRead = {
  areaId: "area-1",
  channels: [{ index: 0, channelId: 0, lightKey: "lamp:0", lightIds: ["lamp"], positionX: 0, positionY: 0, positionZ: 0, lightCount: 1, autoRegion: "center" }],
};
const two = (b: Partial<RoomMapConfig> = {}): StoredRoomLayouts => ({ activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room(b) }] });

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
async function mount() {
  const hook = renderHook(() => useRoomMapState());
  await settle();
  return hook;
}
async function open(state: Partial<Rooms>) {
  file.state = state as Record<string, unknown>;
  return mount();
}
type Map = { current: ReturnType<typeof useRoomMapState> };
const edit = async (map: ReturnType<typeof useRoomMapState>, ...args: Parameters<typeof map.apply>) => {
  act(() => map.apply(...args));
  await settle();
};
const change = async (result: Map, next: RoomChange) => {
  let answer: RoomChangeResult | null = null;
  act(() => void result.current.changeRoom(next).then((is) => (answer = is)));
  await settle();
  return answer;
};
const to = (id: string): RoomChange => (layouts, now) => switchRoom(layouts, now, id, [], () => "new");
const another: RoomChange = (layouts, now) => addRoom(layouts, now, { id: "new", config: now });
/** Another page or window writes the open room. */
const writeElsewhere = (patch: (now: RoomMapConfig) => Partial<RoomMapConfig>) => {
  const now = onDisk().roomMap!;
  file.state = { ...file.state, roomMap: { ...now, ...patch(now) } };
};
const saveElsewhere = async () => {
  for (const listener of [...file.saved]) listener({});
  await settle();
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

beforeEach(() => {
  Object.assign(file, { state: {}, writes: 0, gate: null, full: false, unreadable: false });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
// Closed with the file writable again, or what the map still owes lands in the next test.
afterEach(async () => {
  file.full = false;
  window.dispatchEvent(new Event("pointerup"));
  cleanup();
  await settle();
  await saveElsewhere();
  vi.restoreAllMocks();
});

describe("useRoomMapState — before its room is read", () => {
  it("writes no edit and opens no other room over one it could not read", async () => {
    file.unreadable = true;
    const { result } = await open({ roomMap: room({ furniture: [piece("mine")] }) });
    expect(result.current.loadFailed).toBe(true);
    await edit(result.current, wide(7));
    expect(await change(result, another)).toBe("refused");
    expect(file.writes).toBe(0);
  });

  it("opens no other room while it is still being read", async () => {
    const release = hold();
    const { result } = await open({ roomMap: room({ furniture: [piece("mine")] }), roomLayouts: two() });
    expect(result.current.loading).toBe(true);
    expect(await change(result, to("b"))).toBe("refused");
    release();
    await settle();
    expect(file.writes).toBe(0);
    expect(result.current.roomId).toBe("a");
  });

  it("opens zones an older build stored as cubes", async () => {
    const flat: HueZone = { id: "z", name: "Desk", entertainmentAreaId: "area-1", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.9, scaleY: 0.2, scaleZ: 0.5, channelIndices: [], borderColor: "#fff" };
    const { result } = await open({ roomMap: room({ zones: [flat] }) });
    expect(isCubeZone(result.current.config.zones[0]!, result.current.config.dimensions)).toBe(true);
  });
});

// StrictMode closes a map and opens it again as it mounts, which the app does in development.
describe("useRoomMapState — under StrictMode", () => {
  it("reads the room, saves an edit once and undoes it in one step", async () => {
    file.state = { roomMap: room({ furniture: [piece("mine")] }) };
    const { result } = renderHook(() => useRoomMapState(), { wrapper: StrictMode });
    await settle();
    expect(result.current).toMatchObject({ loading: false, config: { furniture: [piece("mine")] } });
    await edit(result.current, (now) => ({ furniture: [...now.furniture, piece("new")] }));
    expect(file.writes).toBe(1);
    act(() => result.current.undo());
    await settle();
    expect(onDisk().roomMap?.furniture).toEqual([piece("mine")]);
    expect(result.current.canUndo).toBe(false);
  });
});

describe("useRoomMapState — what a failed save leaves", () => {
  it("writes the open room once on a retry, and nothing more as it closes", async () => {
    const { result, unmount } = await open({ roomMap: room() });
    file.full = true;
    await edit(result.current, wide(7));
    file.full = false;
    act(() => result.current.retrySave());
    await settle();
    unmount();
    await settle();
    expect(file.writes).toBe(1);
    expect(onDisk().roomMap).toMatchObject(wide(7));
  });

  it("writes what it owed the open room once, after a map that opened with it", async () => {
    const first = await open({ roomMap: room(), roomLayouts: two() });
    file.full = true;
    await edit(first.result.current, wide(7));
    first.unmount();
    await settle();
    const { result } = await mount();
    expect(result.current.config).toMatchObject(wide(7));
    file.full = false;
    act(() => result.current.retrySave());
    await settle();
    expect(file.writes).toBe(1);
  });

  it("keeps the edit through a second map that could not save it either", async () => {
    const first = await open({ roomMap: room(), roomLayouts: two() });
    file.full = true;
    await edit(first.result.current, wide(7));
    first.unmount();
    await settle();
    const second = await mount();
    second.unmount();
    await settle();
    file.full = false;
    await saveElsewhere();
    expect(onDisk().roomMap).toMatchObject(wide(7));
  });

  it("keeps the edit through a map closed before it was read", async () => {
    const first = await open({ roomMap: room({ furniture: [piece("mine")] }), roomLayouts: two() });
    file.full = true;
    await edit(first.result.current, wide(7));
    first.unmount();
    await settle();
    const release = hold();
    const second = renderHook(() => useRoomMapState());
    second.unmount();
    release();
    await settle();
    file.full = false;
    await saveElsewhere();
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), furniture: [piece("mine")] });
  });

  it("is written into a room already left before a later edit there", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: two() });
    const old = result.current;
    await change(result, to("b"));
    file.full = true;
    await edit(old, { furniture: [piece("late")] });
    file.full = false;
    await edit(old, wide(7));
    expect(roomOnDisk("a")).toMatchObject({ ...wide(7), furniture: [piece("late")] });
    expect(result.current.error).toBeNull();
  });

  it("waits for the open map's own retry, whatever else is saved", async () => {
    const { result, unmount } = await open({ roomMap: room(), roomLayouts: two() });
    const old = result.current;
    await change(result, to("b"));
    file.full = true;
    await edit(old, wide(7));
    unmount();
    await settle();
    const again = await mount();
    expect(again.result.current.error).toBe("disk full");
    file.full = false;
    await saveElsewhere();
    expect(roomOnDisk("a")).not.toMatchObject(wide(7));
    act(() => again.result.current.retrySave());
    await settle();
    expect(roomOnDisk("a")).toMatchObject(wide(7));
    expect(again.result.current.error).toBeNull();
  });

  it.each<[string, (result: Map) => Promise<void>]>([
    ["two saves failed", (result) => edit(result.current, { furniture: [piece("late")] })],
    ["a step was still waiting to be saved", async (result) => act(() => result.current.apply({ furniture: [piece("late")] }, { gesture: "add" }))],
  ])("leaves a strip another page stored meanwhile, when %s and the map closed", async (_when, second) => {
    const { result, unmount } = await open({ roomMap: room() });
    file.full = true;
    await edit(result.current, wide(7));
    await second(result);
    unmount();
    await settle();
    writeElsewhere(() => ({ usbStrips: [strip] }));
    file.full = false;
    await saveElsewhere();
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), furniture: [piece("late")], usbStrips: [{ stripId: "theirs" }] });
  });

  it("goes with the room it was made in when that is left, not into it with the next room's", async () => {
    const { result, unmount } = await open({ roomMap: room({ furniture: [piece("a")] }), roomLayouts: two({ furniture: [piece("b")] }) });
    file.full = true;
    await edit(result.current, wide(7));
    file.full = false;
    expect(await change(result, to("b"))).toBe("opened");
    unmount();
    await settle();
    expect(roomOnDisk("a")).toMatchObject({ ...wide(7), furniture: [piece("a")] });
  });
});

describe("useRoomMapState — a change of rooms", () => {
  const full: StoredRoomLayouts = { activeId: "a", rooms: Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => (i === 0 ? { id: "a" } : { id: `r${i}`, config: room() })) };

  it("refuses the second press though the first one then fails", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: two() });
    const release = hold();
    const answers: RoomChangeResult[] = [];
    file.full = true;
    act(() => {
      void result.current.changeRoom(to("b")).then((is) => answers.push(is));
      void result.current.changeRoom((...args) => {
        file.full = false;
        return to("b")(...args);
      }).then((is) => answers.push(is));
    });
    release();
    await settle();
    expect(answers.sort()).toEqual(["failed", "refused"]);
    expect(result.current.roomId).toBe("a");
  });

  it("is refused when another window has opened another room", async () => {
    const { result } = await open({ roomMap: room({ furniture: [piece("a")] }), roomLayouts: two() });
    file.state = { roomMap: room({ furniture: [piece("b")] }), roomLayouts: { activeId: "b", rooms: [{ id: "a", config: room({ furniture: [piece("a")] }) }, { id: "b" }] } };
    expect(await change(result, another)).toBe("refused");
    expect(file.writes).toBe(0);
  });

  it("saves an edit whose own save failed though it is refused", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: full });
    file.full = true;
    await edit(result.current, wide(7));
    file.full = false;
    expect(await change(result, another)).toBe("refused");
    expect(onDisk().roomMap).toMatchObject(wide(7));
  });

  it("saves the waiting edit once, though it is refused, and leaves what another page makes of it", async () => {
    const { result } = await open({ roomMap: room({ hueChannels: [light()] }), roomLayouts: full });
    act(() => result.current.apply({ hueChannels: [light({ x: 0.5 })] }, { gesture: "drag" }));
    expect(await change(result, another)).toBe("refused");
    expect(onDisk().roomMap?.hueChannels[0]?.x).toBe(0.5);
    writeElsewhere(() => ({ hueChannels: [light({ x: 0.9 })] }));
    await edit(result.current, wide(7));
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), hueChannels: [{ x: 0.9 }] });
  });

  it("that fails leaves the waiting edit to be written as the map closes", async () => {
    const { result, unmount } = await open({ roomMap: room(), roomLayouts: two() });
    act(() => result.current.apply(wide(7), { gesture: "resize" }));
    file.full = true;
    expect(await change(result, to("b"))).toBe("failed");
    file.full = false;
    unmount();
    await settle();
    expect(onDisk().roomMap).toMatchObject(wide(7));
  });

  it("saves a step begun while it was written into the room left, once", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const flushed = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
    try {
      file.state = { roomMap: room(), roomLayouts: two() } as Record<string, unknown>;
      const { result } = renderHook(() => useRoomMapState());
      await flushed();
      const release = hold();
      act(() => void result.current.changeRoom(to("b")));
      act(() => result.current.apply(wide(7), { gesture: "resize" }));
      release();
      await flushed();
      await act(async () => void (await vi.advanceTimersByTimeAsync(GESTURE_COALESCE_MS * 2)));
      expect(result.current.roomId).toBe("b");
      expect(roomOnDisk("a")).toMatchObject(wide(7));
      expect(file.writes).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("useRoomMapState — the lights read, and what another page makes of them", () => {
  const nameElsewhere = () => writeElsewhere((now) => ({ hueChannels: now.hueChannels.map((one) => ({ ...one, label: "Reading lamp" })) }));

  it("leaves a light's new name with the next edit", async () => {
    const { result } = await open({ roomMap: room() });
    await act(async () => void (await result.current.takeLights(ONE_LIGHT)));
    nameElsewhere();
    await edit(result.current, wide(7));
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), hueChannels: [{ label: "Reading lamp" }] });
  });

  it("leaves it with an edit that failed before the read and is written as the map closes", async () => {
    const { result, unmount } = await open({ roomMap: room() });
    file.full = true;
    await edit(result.current, wide(7));
    file.full = false;
    await act(async () => void (await result.current.takeLights(ONE_LIGHT)));
    nameElsewhere();
    unmount();
    await settle();
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), hueChannels: [{ label: "Reading lamp" }] });
  });

  it("asks for them again once, and only when the file had refused them", async () => {
    const { result } = await open({ roomMap: room() });
    await edit(result.current, wide(6));
    expect(result.current.takeAgain).toBe(0);
    file.full = true;
    await act(async () => void (await result.current.takeLights(ONE_LIGHT)));
    file.full = false;
    await edit(result.current, wide(7));
    await edit(result.current, wide(8));
    expect(result.current.takeAgain).toBe(1);
  });
});

describe("useRoomMapState — a press begins a new gesture", () => {
  afterEach(() => void vi.useRealTimers());

  it("and the steps after its first join it however long they take", async () => {
    const { result } = await open({ roomMap: room() });
    vi.useFakeTimers({ toFake: ["Date"] });
    const step = (width: number) => {
      vi.setSystemTime(Date.now() + GESTURE_COALESCE_MS + 1);
      act(() => result.current.apply(wide(width), { gesture: "resize", continued: true }));
    };
    for (const widths of [[6, 7], [8, 9]]) {
      act(() => void window.dispatchEvent(new Event("pointerdown")));
      widths.forEach(step);
      act(() => void window.dispatchEvent(new Event("pointerup")));
    }
    act(() => result.current.undo());
    expect(result.current.config).toMatchObject(wide(7));
    act(() => result.current.undo());
    expect(result.current.config.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
    vi.useRealTimers();
    await settle();
  });
});

describe("useRoomMapState — a closed map", () => {
  it("does nothing by what is called on it, and a late edit still reaches the file", async () => {
    const { result, unmount } = await open({ roomMap: room({ furniture: [piece("mine")] }), roomLayouts: two() });
    await edit(result.current, wide(7));
    const old = result.current;
    unmount();
    await settle();
    file.writes = 0;
    old.replace(DEFAULT_ROOM_MAP);
    old.undo();
    old.reload();
    void old.changeRoom(to("b"));
    await settle();
    expect(file.writes).toBe(0);
    await edit(old, wide(8));
    expect(onDisk().roomMap).toMatchObject({ ...wide(8), furniture: [piece("mine")] });
  });

  it("leaves the screen to a map opened before it closed", async () => {
    const first = await open({ roomMap: room() });
    const second = await mount();
    const old = first.result.current;
    first.unmount();
    await edit(old, { furniture: [piece("late")] });
    expect(second.result.current.config.furniture).toEqual([piece("late")]);
  });
});

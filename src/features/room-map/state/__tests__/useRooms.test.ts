import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIRST_ROOM_ID, ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { useRoomMapState } from "../useRoomMapState";
import { useRooms } from "../useRooms";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(",")}` : key) }),
}));

type Rooms = Pick<ShellState, "roomMap" | "roomLayouts">;

// The file. A write is derived from it and swapped in whole, as the real store does it; `gate`
// holds one back and `fail` refuses the next.
const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: [] as Record<string, unknown>[],
  gate: null as Promise<void> | null,
  fail: 0,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => structuredClone(file.state),
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.gate) await file.gate;
      const partial = fn(structuredClone(file.state));
      if (partial === null) return file.state;
      if (file.fail > 0) {
        file.fail -= 1;
        throw new Error("disk full");
      }
      const written = JSON.parse(JSON.stringify(partial)) as Record<string, unknown>;
      file.writes.push(written);
      file.state = { ...file.state, ...written };
      return file.state;
    },
  },
}));

const onDisk = () => file.state as unknown as Rooms;
const kept = (id: string) => onDisk().roomLayouts?.rooms.find((room) => room.id === id);

const sofa = (id: string) => ({ id, type: "sofa" as const, x: 1, y: 2, width: 2, height: 1 });
const room = (patch: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, ...patch });
const wide = (widthMeters: number) => ({ dimensions: { widthMeters, depthMeters: 4, heightMeters: 2.5 } });

const TWO: StoredRoomLayouts = {
  activeId: "a",
  rooms: [{ id: "a", name: "Salon" }, { id: "b", config: room({ furniture: [sofa("b-sofa")] }) }],
};

function hold(): () => void {
  let release = () => {};
  file.gate = new Promise((resolve) => {
    release = () => {
      file.gate = null;
      resolve();
    };
  });
  return () => release();
}

async function open(state: Rooms) {
  file.state = state as Record<string, unknown>;
  const hook = renderHook(() => {
    const map = useRoomMapState();
    return { map, rooms: useRooms(map) };
  });
  await waitFor(() => expect(hook.result.current.map.loading).toBe(false));
  return hook;
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

beforeEach(() => {
  file.writes = [];
  file.gate = null;
  file.fail = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("useRooms — a file from before rooms", () => {
  it("is its one unnamed room, and an edit writes the map alone", async () => {
    const { result } = await open({ roomMap: room() });
    expect(result.current.rooms).toMatchObject({ kept: false, activeId: FIRST_ROOM_ID, busy: false, failed: false });
    expect(result.current.rooms.rooms).toEqual([{ id: FIRST_ROOM_ID, name: "roomMap:rooms.defaultName 1", named: false }]);

    act(() => result.current.map.apply(wide(7)));
    await settle();
    expect(file.writes).toHaveLength(1);
    expect(Object.keys(file.writes[0]!)).toEqual(["roomMap"]);
  });

  it("gets its list with its first new room", async () => {
    const { result } = await open({ roomMap: room({ furniture: [sofa("f")] }) });
    act(() => result.current.rooms.onCopy());
    await settle();
    expect(onDisk().roomLayouts?.rooms.map((r) => r.id)).toEqual([FIRST_ROOM_ID, result.current.map.roomId]);
    expect(result.current.map.roomId).not.toBe(FIRST_ROOM_ID);
    expect(kept(FIRST_ROOM_ID)?.config?.furniture).toEqual([sofa("f")]);
    expect(onDisk().roomMap?.furniture).toEqual([sofa("f")]);
    expect(result.current.rooms.kept).toBe(true);
  });
});

describe("useRooms — a switch", () => {
  it("is one write holding both keys, and opens the other room", async () => {
    const { result } = await open({ roomMap: room({ furniture: [sofa("a-sofa")] }), roomLayouts: TWO });
    act(() => result.current.rooms.onSwitch("b"));
    expect(result.current.rooms.busy).toBe(true);
    await settle();

    expect(file.writes).toHaveLength(1);
    expect(Object.keys(file.writes[0]!).sort()).toEqual(["roomLayouts", "roomMap"]);
    expect(onDisk().roomLayouts?.activeId).toBe("b");
    expect(kept("b")).toEqual({ id: "b" });
    expect(kept("a")?.config?.furniture).toEqual([sofa("a-sofa")]);
    expect(result.current.map.config.furniture).toEqual([sofa("b-sofa")]);
    expect(result.current.map).toMatchObject({ roomId: "b", roomSeq: 1 });
    expect(result.current.rooms).toMatchObject({ busy: false, failed: false, announce: "roomMap:rooms.trigger roomMap:rooms.defaultName 2" });
  });

  it("saves an edit made in the same press into the room it was made in", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => {
      result.current.map.apply(wide(7));
      result.current.rooms.onSwitch("b");
    });
    await settle();
    expect(kept("a")?.config?.dimensions.widthMeters).toBe(7);
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(DEFAULT_ROOM_MAP.dimensions.widthMeters);
  });

  it("takes an edit still waiting for its gesture to go quiet with it, and never writes it again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      file.state = { roomMap: room(), roomLayouts: TWO };
      const { result } = renderHook(() => {
        const map = useRoomMapState();
        return { map, rooms: useRooms(map) };
      });
      await settle();
      act(() => result.current.map.apply(wide(7), { gesture: "resize" }));
      act(() => result.current.rooms.onSwitch("b"));
      await settle();
      await act(async () => {
        vi.advanceTimersByTime(5000);
      });
      await settle();
      expect(file.writes).toHaveLength(1);
      expect(kept("a")?.config?.dimensions.widthMeters).toBe(7);
      expect(onDisk().roomMap?.dimensions.widthMeters).toBe(DEFAULT_ROOM_MAP.dimensions.widthMeters);
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves an edit made while the switch is being written into the old room", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const release = hold();
    act(() => result.current.rooms.onSwitch("b"));
    act(() => result.current.map.apply(wide(7)));
    act(() => result.current.map.apply(wide(8), { gesture: "resize" }));
    release();
    await settle();
    expect(result.current.map.roomId).toBe("b");
    expect(result.current.map.config.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
    expect(kept("a")?.config?.dimensions.widthMeters).toBe(8);
    expect(onDisk().roomMap?.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
    expect(kept("b")).toEqual({ id: "b" });
  });

  it("sends a late edit made through the old room's callback to the old room", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const old = result.current.map;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    // An image copied in, and a refused zone's lights put back, after the room was left.
    act(() => {
      old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] }));
      old.adopt({ hueChannels: [{ channelIndex: 5, x: 0, y: 0, z: 0 }] });
      old.select("furniture-late");
    });
    await settle();
    expect(kept("a")?.config?.furniture).toEqual([sofa("late")]);
    expect(kept("a")?.config?.hueChannels).toHaveLength(1);
    expect(onDisk().roomMap?.hueChannels).toEqual([]);
    expect(result.current.map.config.hueChannels).toEqual([]);
    expect(onDisk().roomMap?.furniture).toEqual([sofa("b-sofa")]);
    expect(result.current.map.config.furniture).toEqual([sofa("b-sofa")]);
    expect(result.current.map).toMatchObject({ selectedId: null, canUndo: false });
  });

  it("leaves the history and the selection behind", async () => {
    const { result } = await open({ roomMap: room({ furniture: [sofa("a-sofa")] }), roomLayouts: TWO });
    act(() => result.current.map.apply(wide(7)));
    act(() => result.current.map.apply(wide(8)));
    act(() => result.current.map.undo());
    act(() => result.current.map.select("furniture-a-sofa"));
    expect(result.current.map).toMatchObject({ canUndo: true, canRedo: true, selectedId: "furniture-a-sofa" });

    act(() => result.current.rooms.onCopy());
    await settle();
    expect(result.current.map).toMatchObject({ canUndo: false, canRedo: false, selectedId: null });
    act(() => result.current.map.undo());
    act(() => result.current.map.redo());
    expect(result.current.map.config.dimensions.widthMeters).toBe(7);
  });

  it("refuses a second one until the first is written", async () => {
    const three: StoredRoomLayouts = { ...TWO, rooms: [...TWO.rooms, { id: "c", config: room(wide(9)) }] };
    const { result } = await open({ roomMap: room(), roomLayouts: three });
    const release = hold();
    act(() => {
      result.current.rooms.onSwitch("b");
      result.current.rooms.onSwitch("c");
    });
    act(() => result.current.rooms.onCopy());
    release();
    await settle();
    expect(file.writes).toHaveLength(1);
    expect(onDisk().roomLayouts?.activeId).toBe("b");
    expect(onDisk().roomLayouts?.rooms).toHaveLength(3);

    act(() => result.current.rooms.onSwitch("c"));
    await settle();
    expect(result.current.map.roomId).toBe("c");
  });

  it("keeps a strip another writer added to the room meanwhile", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const strip = { stripId: "s", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60, portName: "COM3" };
    file.state = { ...file.state, roomMap: room({ usbStrips: [strip] }) };
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(kept("a")?.config?.usbStrips).toEqual([strip]);
    expect(onDisk().roomMap?.usbStrips.map((s) => s.portName)).toEqual(["COM3"]);
  });

  it("saves edits after it into the new room", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    act(() => result.current.map.apply(wide(6)));
    await settle();
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(6);
    expect(kept("a")?.config?.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
  });

  it("is waited for by a map opened while it is still being written", async () => {
    const first = await open({ roomMap: room(), roomLayouts: TWO });
    const release = hold();
    act(() => first.result.current.rooms.onSwitch("b"));
    first.unmount();
    const again = renderHook(() => useRoomMapState());
    release();
    await waitFor(() => expect(again.result.current.loading).toBe(false));
    expect(again.result.current.roomId).toBe("b");
  });
});

describe("useRooms — a write that fails", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("keeps the old room open with its edit, says so, and a retry saves it there", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    file.fail = 1;
    act(() => {
      result.current.map.apply(wide(7), { gesture: "resize" });
      result.current.rooms.onSwitch("b");
    });
    await settle();
    expect(result.current.map).toMatchObject({ roomId: "a", roomSeq: 0, canUndo: true });
    expect(result.current.map.config.dimensions.widthMeters).toBe(7);
    expect(result.current.rooms).toMatchObject({ busy: false, failed: true, announce: "roomMap:rooms.saveFailed" });
    expect(result.current.map.error).toContain("disk full");
    expect(onDisk().roomLayouts).toEqual(TWO);

    act(() => result.current.map.retrySave());
    await settle();
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(7);
    expect(result.current.map.error).toBeNull();
  });

  it("does not call an unedited room unsaved", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    file.fail = 1;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(result.current.map.error).toBeNull();
    expect(result.current.rooms.failed).toBe(true);

    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(result.current.map.roomId).toBe("b");
    expect(result.current.rooms.failed).toBe(false);
  });

  it("carries an edit whose own save failed into the switch", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    file.fail = 1;
    act(() => result.current.map.apply(wide(7)));
    await settle();
    expect(result.current.rooms.failed).toBe(true);
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(kept("a")?.config?.dimensions.widthMeters).toBe(7);
    expect(result.current.map.error).toBeNull();
  });

  it("keeps an edit owed to a room already left until a retry lands it", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const old = result.current.map;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    file.fail = 1;
    act(() => old.apply(wide(7)));
    await settle();
    expect(result.current.map.error).toContain("disk full");
    // A save of the open room does not settle what is owed to the other.
    act(() => result.current.map.apply(wide(6)));
    await settle();
    expect(result.current.map.error).toContain("disk full");

    act(() => result.current.map.retrySave());
    await settle();
    expect(kept("a")?.config?.dimensions.widthMeters).toBe(7);
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(6);
    expect(result.current.map.error).toBeNull();
  });
});

describe("useRooms — the list", () => {
  it("renames a room, and puts the default back for an empty name", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => result.current.rooms.onRename("b", "  Study "));
    await settle();
    expect(result.current.rooms.rooms[1]).toEqual({ id: "b", name: "Study", named: true });
    expect(Object.keys(file.writes[0]!)).toEqual(["roomLayouts"]);

    act(() => result.current.rooms.onRename("a", " "));
    await settle();
    expect(result.current.rooms.rooms[0]).toEqual({ id: "a", name: "roomMap:rooms.defaultName 1", named: false });
  });

  it("deletes another room, never the open or the last one", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(file.writes).toHaveLength(0);

    act(() => result.current.rooms.onDelete("b"));
    await settle();
    expect(result.current.rooms.rooms.map((r) => r.id)).toEqual(["a"]);

    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(onDisk().roomLayouts?.rooms.map((r) => r.id)).toEqual(["a"]);
  });

  it("refuses a delete of the room a switch still being written opens", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const release = hold();
    act(() => result.current.rooms.onSwitch("b"));
    act(() => result.current.rooms.onDelete("b"));
    release();
    await settle();
    expect(onDisk().roomLayouts).toMatchObject({ activeId: "b" });
    expect(onDisk().roomLayouts?.rooms).toHaveLength(2);
    expect(result.current.rooms.busy).toBe(false);
  });

  it("adds none past the limit, and still saves the edit that came with the press", async () => {
    const rooms = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => ({ id: `r${i}`, ...(i === 0 ? {} : { config: room() }) }));
    const { result } = await open({ roomMap: room(), roomLayouts: { activeId: "r0", rooms } });
    act(() => {
      result.current.map.apply(wide(7), { gesture: "resize" });
      result.current.rooms.onCopy();
    });
    await settle();
    expect(onDisk().roomLayouts?.rooms).toHaveLength(ROOM_LAYOUTS_MAX);
    expect(result.current.map.roomId).toBe("r0");
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(7);
  });
});

describe("useRooms — a room from a template", () => {
  const light = (channelIndex: number, patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
    channelIndex,
    entertainmentAreaId: "area-1",
    channelId: channelIndex,
    x: 0.9,
    y: 0.9,
    z: 0.9,
    zOrigin: "bridge",
    ...patch,
  });
  const tv55 = ROOM_TEMPLATES.find((template) => template.id === "tv55")!;

  it("leaves every light where it is, in the new room as in the old", async () => {
    const hueChannels = [light(0), light(1), light(0, { entertainmentAreaId: "area-2" })];
    const { result } = await open({ roomMap: room({ hueChannels }) });
    act(() => result.current.rooms.onAddFromTemplate(tv55));
    await settle();
    expect(onDisk().roomMap?.furniture.length).toBeGreaterThan(0);
    expect(onDisk().roomMap?.hueChannels).toEqual(hueChannels);
    expect(kept(FIRST_ROOM_ID)?.config?.hueChannels).toEqual(hueChannels);
  });

  it("brings a light moved since back to where it stood on the way back", async () => {
    const { result } = await open({ roomMap: room({ hueChannels: [light(0)] }) });
    act(() => result.current.rooms.onAddFromTemplate(tv55));
    await settle();
    act(() => result.current.map.apply({ hueChannels: [light(0, { x: -0.4 })] }));
    await settle();
    act(() => result.current.rooms.onSwitch(FIRST_ROOM_ID));
    await settle();
    expect(onDisk().roomMap?.hueChannels[0]).toEqual(light(0));
    expect(kept(result.current.map.layouts!.rooms[1]!.id)?.config?.hueChannels[0]?.x).toBe(-0.4);
  });
});

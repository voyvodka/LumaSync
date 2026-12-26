import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIRST_ROOM_ID, ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { asRustReads } from "@/test/illFormedText";

import type { HueAreaRead } from "../../model/hueLightNumbers";
import { resizeRoom } from "../../model/roomResize";
import { applyRoomTemplate } from "../../model/roomTemplate";
import { ROOM_TEMPLATES } from "../../model/roomTemplates";
import { useRoomMapState } from "../useRoomMapState";
import { type RoomNoticeControls, useRoomNotice } from "../useRoomNotice";
import { useRooms } from "../useRooms";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string, values?: Record<string, unknown>) => (values ? `${key} ${Object.values(values).join(",")}` : key) }),
}));

type Rooms = Pick<ShellState, "roomMap" | "roomLayouts" | "ledStrips">;

// The file. A write is derived from it and swapped in whole, as the real store does it; `gate`
// holds one back and `fail` refuses the next.
const file = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  writes: [] as Record<string, unknown>[],
  gate: null as Promise<void> | null,
  fail: 0,
  pass: 0,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => structuredClone(file.state),
    onSaved: () => () => {},
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      if (file.gate) await file.gate;
      const partial = fn(structuredClone(file.state));
      if (partial === null) return file.state;
      if (file.pass > 0) file.pass -= 1;
      else if (file.fail > 0) {
        file.fail -= 1;
        throw new Error("disk full");
      }
      const written = asRustReads(partial);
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
    const notice = useRoomNotice(map);
    return { map, notice, rooms: useRooms(map, notice) };
  });
  await waitFor(() => expect(hook.result.current.map.loading).toBe(false));
  return hook;
}

type Opened = Awaited<ReturnType<typeof open>>["result"];
/** Lets `writes` through and refuses the next ones. */
function failAfter(writes: number, refused: number) {
  file.pass = writes;
  file.fail = refused;
}

const settle = () =>
  act(async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
  });

beforeEach(() => {
  file.writes = [];
  file.gate = null;
  file.fail = 0;
  file.pass = 0;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

// The file refuses all of a write for half a character, and the list that has it is written whole every time after.
it("takes a name whose limit falls inside a character, and can be saved from then on", async () => {
  const { result } = await open({ roomMap: room(), roomLayouts: TWO });
  act(() => result.current.rooms.onRename("b", `a${"😀".repeat(60)}`));
  await settle();
  expect(kept("b")?.name).toBe(`a${"😀".repeat(39)}`);
  act(() => result.current.rooms.onRename("a", "Office"));
  await settle();
  expect(kept("a")?.name).toBe("Office");
  expect(result.current.rooms.failed).toBe(false);
});

describe("useRooms — a file from before rooms", () => {
  it("is its one unnamed room, and an edit writes the map alone", async () => {
    const { result } = await open({ roomMap: room() });
    expect(result.current.rooms).toMatchObject({ kept: false, activeId: FIRST_ROOM_ID, busy: false, failed: false });
    expect(result.current.rooms.rooms).toEqual([{ id: FIRST_ROOM_ID, name: "roomMap:rooms.defaultName 1" }]);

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
        const notice = useRoomNotice(map);
        return { map, notice, rooms: useRooms(map, notice) };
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
      old.apply({ hueChannels: [{ channelIndex: 5, x: 0, y: 0, z: 0 }] });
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

  it("shows a late edit that lands once its room is open again", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const old = result.current.map;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    const release = hold();
    act(() => result.current.rooms.onSwitch("a"));
    act(() => old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
    release();
    await settle();
    expect(result.current.map.roomId).toBe("a");
    expect(result.current.map.config.furniture).toEqual([sofa("late")]);
    expect(onDisk().roomMap?.furniture).toEqual([sofa("late")]);
  });

  // An image still being copied in as the map is closed: its edit went to a reducer nobody saves from.
  it.each<[string, (hook: Awaited<ReturnType<typeof open>>, late: () => void) => Promise<void>]>([
    ["whose turn comes once its room is open again and the map closed", async ({ result, unmount }, late) => {
      act(() => result.current.rooms.onSwitch("b"));
      await settle();
      const release = hold();
      act(() => result.current.rooms.onSwitch("a"));
      late();
      unmount();
      release();
    }],
    ["made in the open room after the map was closed", async ({ unmount }, late) => {
      unmount();
      late();
    }],
  ])("writes a late edit %s", async (_when, run) => {
    const hook = await open({ roomMap: room(), roomLayouts: TWO });
    const old = hook.result.current.map;
    await run(hook, () => old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
    await settle();
    expect(onDisk().roomLayouts?.activeId).toBe("a");
    expect(onDisk().roomMap?.furniture).toEqual([sofa("late")]);
  });

  it("shows a late edit of a closed map in the one opened since, whose next edit keeps it", async () => {
    const first = await open({ roomMap: room(), roomLayouts: TWO });
    const old = first.result.current.map;
    first.unmount();
    const { result } = await open(onDisk());
    act(() => old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
    await settle();
    expect(result.current.map.config.furniture).toEqual([sofa("late")]);
    act(() => result.current.map.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("next")] })));
    await settle();
    expect(onDisk().roomMap?.furniture).toEqual([sofa("late"), sofa("next")]);
  });

  it("writes nothing but a late edit from a closed map, whose failed name was typed again since", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const first = await open({ roomMap: room(), roomLayouts: TWO });
    const old = first.result.current.map;
    file.fail = 1;
    act(() => first.result.current.rooms.onRename("b", "Ofis"));
    await settle();
    first.unmount();
    const { result } = await open(onDisk());
    act(() => result.current.rooms.onRename("b", "Kiler"));
    await settle();
    act(() => old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
    await settle();
    expect(kept("b")?.name).toBe("Kiler");
    expect(onDisk().roomMap?.furniture).toEqual([sofa("late")]);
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
    expect(result.current.rooms).toMatchObject({ busy: false, failed: true, announce: "" });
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
    expect(result.current.map.error).toContain("disk full");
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

  it.each<[string, (result: Opened, old: Opened["current"]["map"]) => Promise<void>]>([
    ["through the old room's callback", async (result, old) => {
      act(() => result.current.rooms.onSwitch("b"));
      await settle();
      file.fail = 1;
      act(() => old.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
      await settle();
    }],
    ["while the switch was being written", async (result) => {
      const release = hold();
      act(() => result.current.rooms.onSwitch("b"));
      act(() => result.current.map.apply((cfg) => ({ furniture: [...cfg.furniture, sofa("late")] })));
      // The edit's own save and the one its room is left with.
      failAfter(1, 2);
      release();
      await settle();
    }],
  ])("opens a room again with the edit it was owed, made %s", async (_how, lose) => {
    const { result } = await open({ roomMap: room({ furniture: [sofa("a-sofa")] }), roomLayouts: TWO });
    await lose(result, result.current.map);
    expect(result.current.map.error).toContain("disk full");
    expect(kept("a")?.config?.furniture).toEqual([sofa("a-sofa")]);

    act(() => result.current.rooms.onSwitch("a"));
    await settle();
    expect(result.current.map.config.furniture.map((piece) => piece.id)).toEqual(["a-sofa", "late"]);
    expect(result.current.map.error).toBeNull();
    act(() => result.current.map.apply(wide(7)));
    await settle();
    act(() => result.current.map.retrySave());
    await settle();
    expect(result.current.map.config).toMatchObject(wide(7));
    expect(onDisk().roomMap).toMatchObject({ ...wide(7), furniture: [sofa("a-sofa"), sofa("late")] });
    expect(result.current.map.config.furniture).toEqual(onDisk().roomMap?.furniture);
  });

  it("still owes the edit when the way back fails too", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const old = result.current.map;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    file.fail = 2;
    act(() => old.apply({ furniture: [sofa("late")] }));
    await settle();
    act(() => result.current.rooms.onSwitch("a"));
    await settle();
    expect(result.current.map.roomId).toBe("b");
    act(() => result.current.map.retrySave());
    await settle();
    expect(kept("a")?.config?.furniture).toEqual([sofa("late")]);
    expect(result.current.map.error).toBeNull();
  });

  it("lands two edits owed to a room in the order they were made", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    const old = result.current.map;
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    file.fail = 1;
    act(() => old.apply(wide(7)));
    act(() => old.apply(wide(8)));
    await settle();
    act(() => result.current.map.retrySave());
    await settle();
    expect(kept("a")?.config?.dimensions.widthMeters).toBe(8);
  });
});

describe("useRooms — the list", () => {
  it("renames a room, and puts the default back for an empty name", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => result.current.rooms.onRename("b", "  Study "));
    await settle();
    expect(result.current.rooms.rooms[1]).toEqual({ id: "b", name: "Study", typed: "Study" });
    expect(Object.keys(file.writes[0]!)).toEqual(["roomLayouts"]);

    act(() => result.current.rooms.onRename("a", " "));
    await settle();
    expect(result.current.rooms.rooms[0]).toEqual({ id: "a", name: "roomMap:rooms.defaultName 1" });
  });

  it("deletes another room, never the last one", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: TWO });
    act(() => result.current.rooms.onDelete("b"));
    await settle();
    expect(result.current.rooms.rooms.map((r) => r.id)).toEqual(["a"]);

    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(onDisk().roomLayouts?.rooms.map((r) => r.id)).toEqual(["a"]);
    expect(result.current.map.roomId).toBe("a");
  });

  it("deletes the open room in one write, and opens the one before it, else the one after", async () => {
    const three: StoredRoomLayouts = { activeId: "b", rooms: [{ id: "a", config: room(wide(9)) }, { id: "b" }, { id: "c", config: room(wide(11)) }] };
    const { result } = await open({ roomMap: room({ furniture: [sofa("f")] }), roomLayouts: three });
    act(() => result.current.rooms.onDelete("b"));
    await settle();
    expect(file.writes).toHaveLength(1);
    expect(onDisk().roomLayouts).toEqual({ activeId: "a", rooms: [{ id: "a" }, { id: "c", number: { of: "room", n: 3 }, config: room(wide(11)) }] });
    expect(onDisk().roomMap?.dimensions.widthMeters).toBe(9);
    expect(result.current.map).toMatchObject({ roomId: "a", canUndo: false });

    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(onDisk().roomLayouts).toEqual({ activeId: "c", rooms: [{ id: "c", number: { of: "room", n: 3 } }] });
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

/** The bridge's own list, each light where `light` has it. */
const bridge = (...numbers: number[]): HueAreaRead => ({
  areaId: "area-1",
  channels: numbers.map((n) => ({ index: n, channelId: n, lightKey: `lamp-${n}:0`, lightIds: [`lamp-${n}`], positionX: light(n).x, positionY: light(n).y, positionZ: light(n).z, lightCount: 1, autoRegion: "center" })),
});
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
const zone = (channelIndices: number[]): HueZone => ({ id: "z", name: "Desk", entertainmentAreaId: "area-1", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices, borderColor: "#fff" });
const strip = (patch: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "s", startX: 1, startY: 1, endX: 4, endY: 1, ledCount: 60, ...patch });
const saved = (...ports: string[]): LedStrip[] => ports.map((portName) => ({ id: portName, enabled: true, transport: { kind: "serial", portName }, hardware: {} }));
const template = (id: string) => ROOM_TEMPLATES.find((one) => one.id === id)!.config();
const line = (result: { current: { notice: RoomNoticeControls } }) => result.current.notice.line;
/** Presses the line's button as `RoomNotice` does. */
const press = async (result: { current: { notice: RoomNoticeControls } }) => {
  act(() => result.current.notice.press());
  await settle();
};
const WORKED: Partial<RoomMapConfig> = { furniture: [sofa("mine")] };

describe("useRooms — names", () => {
  it("are the typed one, the template's or the room's number, and a second of the same is numbered, the open one after the others", async () => {
    const laid = (id: string, edited?: true) => room({ laidOut: { template: id, ...(edited ? { edited } : {}) } });
    const rooms: StoredRoomLayouts["rooms"] = [
      { id: "a" },
      { id: "b", name: "Salon", config: laid("tv55") },
      { id: "c", config: laid("bedroom", true) },
      { id: "d", config: laid("empty") },
      { id: "e", config: laid("one-from-a-newer-build") },
      { id: "f", name: "Salon", config: room() },
      { id: "g", config: laid("toString") },
      { id: "h", config: laid("showroom") },
    ];
    const { result } = await open({ roomMap: laid("bedroom"), roomLayouts: { activeId: "a", rooms } });
    const names = result.current.rooms.rooms.map((r) => [r.name.replace("roomMap:", ""), r.typed]);
    expect(names).toEqual([
      ["templates.bedroom.name 2", undefined],
      ["Salon", "Salon"],
      ["templates.bedroom.name", undefined],
      ["rooms.defaultName 4", undefined],
      ["rooms.defaultName 5", undefined],
      ["Salon 2", "Salon"],
      ["rooms.defaultName 7", undefined],
      ["templates.showroom.name", undefined],
    ]);
  });
});

describe("useRooms — a name stays while its room does", () => {
  const laid = (id: string) => room({ laidOut: { template: id, edited: true } });
  const list = (result: Opened) => result.current.rooms.rooms.map((r) => r.name.replace("roomMap:rooms.defaultName", "Room").replace(/roomMap:templates\.(\w+)\.name/, "$1"));
  const three = (config?: RoomMapConfig, name?: string): StoredRoomLayouts => ({
    activeId: "c",
    rooms: [{ id: "a", name, config: config ?? room() }, { id: "b", name, config: config ?? room() }, { id: "c", name }],
  });

  it.each<[string, Rooms, string[]]>([
    ["with no name", { roomMap: room(), roomLayouts: three() }, ["Room 1", "Room 2", "Room 3"]],
    ["from one template", { roomMap: laid("bedroom"), roomLayouts: three(laid("bedroom")) }, ["bedroom", "bedroom 2", "bedroom 3"]],
    ["with one typed name", { roomMap: room(), roomLayouts: three(room(), "Salon") }, ["Salon", "Salon 2", "Salon 3"]],
  ])("when another of three %s goes, or takes another name, and in a file read again", async (_what, state, names) => {
    const { result } = await open(state);
    expect(list(result)).toEqual(names);
    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(list(result)).toEqual(names.slice(1));
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(list(result)).toEqual(names.slice(1));
    act(() => result.current.rooms.onRename("b", "Ofis"));
    await settle();
    expect(list(result)).toEqual(["Ofis", names[2]]);
    act(() => result.current.rooms.onDelete("b"));
    await settle();
    expect(list(result)).toEqual([names[2]]);
    cleanup();
    const again = await open(onDisk());
    expect(list(again.result)).toEqual([names[2]]);
  });

  it("and a new room never takes one that is in use", async () => {
    const { result } = await open({ roomMap: room(), roomLayouts: three() });
    act(() => result.current.rooms.onDelete("a"));
    await settle();
    act(() => result.current.rooms.onCopy());
    await settle();
    expect(list(result)).toEqual(["Room 2", "Room 3", "Room 4"]);
    expect(line(result)?.text).toBe("roomMap:rooms.opened roomMap:rooms.defaultName 4,roomMap:rooms.defaultName 3");
  });

  it("when a template takes the open room's place, whose old number comes back with an undo", async () => {
    const { result } = await open({ roomMap: laid("empty"), roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: laid("bedroom") }] } });
    act(() => void result.current.rooms.onPick(template("bedroom")));
    await settle();
    expect(list(result)).toEqual(["bedroom 2", "bedroom"]);
    expect(line(result)?.text).toBe("roomMap:rooms.replaced roomMap:templates.bedroom.name 2");
    act(() => result.current.rooms.onRename("b", "Ofis"));
    await settle();
    expect(list(result)).toEqual(["bedroom 2", "Ofis"]);
    act(() => result.current.map.undo());
    await settle();
    expect(list(result)).toEqual(["Room 1", "Ofis"]);
  });

  it("and the line about a blank room put in its place says the name beside it", async () => {
    const { result } = await open({ roomMap: template("bedroom"), roomLayouts: { activeId: "b", rooms: [{ id: "a", config: laid("ldesk") }, { id: "b" }] } });
    act(() => void result.current.rooms.onPick(template("empty")));
    await settle();
    expect(line(result)?.text).toBe("roomMap:rooms.replaced roomMap:rooms.defaultName 2");
  });
});

describe("useRooms — a pick of a template", () => {
  it.each<[string, Partial<RoomMapConfig>]>([
    ["the first map, sized, with a strip and the bridge's lights", { ...wide(7), usbStrips: [strip({ portName: "COM3" })], hueChannels: [light(0)] }],
    ["a blank room with a zone drawn", { laidOut: { template: "empty", edited: true }, zones: [zone([])] }],
    ["an untouched template", { ...template("bedroom"), hueChannels: [light(0)] }],
    ["one only sized and painted", { ...template("bedroom"), ...wide(6), surfaces: { floor: "walnut" } }],
  ])("takes the place of %s, in one undo step", async (_what, over) => {
    const { result } = await open({ roomMap: room(over), ledStrips: saved("COM3") });
    // As the editor holds it, the screen's strip behind it.
    const before = result.current.map.config;
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(onDisk().roomLayouts).toBeUndefined();
    expect(onDisk().roomMap).toMatchObject({ laidOut: { template: "ldesk" }, hueChannels: before.hueChannels, dimensions: template("ldesk").dimensions });
    expect(onDisk().roomMap?.zones.map((z) => z.id)).toEqual(before.zones.map((z) => z.id));
    expect(onDisk().roomMap?.surfaces).toEqual(before.surfaces);
    expect(onDisk().roomMap?.usbStrips.map((s) => s.portName)).toEqual([before.usbStrips[0]?.portName]);
    expect(line(result)).toMatchObject({ text: "roomMap:rooms.replaced roomMap:templates.ldesk.name", action: { label: "roomMap:rooms.undo" } });
    await press(result);
    expect(onDisk().roomMap).toEqual(JSON.parse(JSON.stringify(before)));
    expect(line(result)).toBeNull();
  });

  it("leaves a room worked on where it is, and opens beside it with its lights, zones, finish and strip", async () => {
    const before = room({ ...WORKED, hueChannels: [light(0, { zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }), light(0, { entertainmentAreaId: "area-2" })], zones: [zone([0])], surfaces: { floor: "walnut" }, usbStrips: [strip({ portName: "COM3" })] });
    const { result } = await open({ roomMap: before, ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("bedroom")));
    await settle();
    expect(file.writes).toHaveLength(1);
    expect(kept(FIRST_ROOM_ID)?.config).toEqual(before);
    const now = onDisk().roomMap!;
    expect(now).toMatchObject({ laidOut: { template: "bedroom" }, hueChannels: before.hueChannels, surfaces: before.surfaces });
    expect(now.zones[0]).toMatchObject({ id: "z", channelIndices: [0] });
    expect(now.usbStrips.map((s) => s.portName)).toEqual(["COM3"]);
    expect(line(result)).toMatchObject({
      text: "roomMap:rooms.opened roomMap:templates.bedroom.name,roomMap:rooms.defaultName 1",
      action: { label: "roomMap:rooms.back" },
    });
  });

  it("keeps a blank room whose connected strip was put along its walls, that strip field by field", async () => {
    const connected = strip({ portName: "COM3" });
    const { result } = await open({ roomMap: room({ usbStrips: [connected] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("empty"), { to: "here" }));
    const along = { ...connected, startX: 0.1, startY: 3.9, endX: 0.1, endY: 0.1, corners: [{ x: 4.9, y: 3.9 }, { x: 4.9, y: 0.1 }], mountHeightMeters: 2.3, locked: true };
    act(() => result.current.map.apply({ usbStrips: [along] }));
    await settle();
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(kept(FIRST_ROOM_ID)?.config?.usbStrips).toEqual([{ ...along, ledsPerMeter: null }]);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "ldesk" });
  });

  const bent = strip({ portName: "COM3", startX: 0.1, startY: 3.9, endX: 0.1, endY: 0.1, corners: [{ x: 4.9, y: 3.9 }, { x: 4.9, y: 0.1 }], mountHeightMeters: 2.3, locked: true });

  it("keeps an untouched blank room once it alone holds a strip put along the walls, that strip field by field", async () => {
    const { result } = await open({ roomMap: room({ usbStrips: [bent] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("empty")));
    await settle();
    const blank = result.current.map.roomId;
    expect(blank).not.toBe(FIRST_ROOM_ID);
    act(() => result.current.rooms.onDelete(FIRST_ROOM_ID));
    await settle();
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(kept(blank)?.config?.usbStrips).toEqual([bent]);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "ldesk" });
  });

  it.each<[string, number, boolean]>([
    ["is still being written", 0, true],
    ["failed, and the room is still there", 1, false],
  ])("picks by the rooms there are once the delete before it %s", async (_how, refused, beside) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await open({ roomMap: room({ usbStrips: [bent] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("empty")));
    await settle();
    const blank = result.current.map.roomId;
    const release = hold();
    file.fail = refused;
    act(() => result.current.rooms.onDelete(FIRST_ROOM_ID));
    act(() => void result.current.rooms.onPick(template("ldesk")));
    release();
    await settle();
    expect(kept(beside ? blank : FIRST_ROOM_ID)?.config?.usbStrips).toEqual([bent]);
    expect(onDisk().roomLayouts?.rooms).toHaveLength(2);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "ldesk" });
  });

  it.each([5, 7])("lets a template take that blank room's place while the room %i m wide it came from holds the strip", async (width) => {
    const { result } = await open({ roomMap: room({ ...wide(width), usbStrips: [{ ...bent, startX: width - 0.1, endX: width - 0.1 }] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("empty")));
    await settle();
    act(() => result.current.map.apply((cfg) => resizeRoom(cfg, { ...cfg.dimensions, widthMeters: 6 }, 100), { keepsLaidOut: true }));
    await settle();
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(result.current.rooms.rooms).toHaveLength(2);
    expect(kept(FIRST_ROOM_ID)?.config?.usbStrips).toHaveLength(1);
  });

  // The strip was where the template before it had its screen: nobody put it there.
  it.each<[string, string[], Partial<RoomMapConfig>]>([
    ["a strip connected", ["ldesk", "empty", "bedroom"], { usbStrips: [strip({ portName: "COM3" })] }],
    ["two connected", ["ldesk", "empty", "bedroom"], { usbStrips: [strip({ portName: "COM3" }), strip({ stripId: "s2", portName: "COM4", startY: 1.3, endY: 1.3 })] }],
    ["two on one line and a room cut into an L among them", ["studio", "empty", "bedroom"], { usbStrips: [strip({ portName: "COM3" }), strip({ stripId: "s2", portName: "COM4" })] }],
    ["a strip connected in a wider room", ["empty", "bedroom"], { ...wide(7), usbStrips: [strip({ portName: "COM3", endX: 6 })] }],
  ])("keeps one room when the blank one is tried before another template, with %s", async (_what, tried, patch) => {
    const { result } = await open({ roomMap: room(patch), ledStrips: saved("COM3", "COM4") });
    for (const id of tried) {
      act(() => void result.current.rooms.onPick(template(id)));
      await settle();
    }
    expect(result.current.rooms.kept).toBe(false);
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "bedroom" });
  });

  it("keeps one room through three templates tried with a size typed in each", async () => {
    const { result } = await open({});
    for (const id of ["tv55", "ldesk", "bedroom"]) {
      act(() => void result.current.rooms.onPick(template(id)));
      act(() => result.current.map.apply(wide(6), { gesture: "room-size", keepsLaidOut: true }));
      await settle();
    }
    expect(result.current.rooms).toMatchObject({ kept: false, rooms: [{ name: "roomMap:templates.bedroom.name" }] });
    expect(onDisk().roomLayouts).toBeUndefined();
  });

  it("keeps two when a zone is drawn in the first of them, which the others carry unasked, and one when it was there before", async () => {
    const draw = (map: ReturnType<typeof useRoomMapState>) => map.apply({ zones: [zone([])] });
    const { result } = await open({});
    act(() => void result.current.rooms.onPick(template("tv55")));
    await settle();
    act(() => draw(result.current.map));
    for (const id of ["ldesk", "bedroom"]) {
      act(() => void result.current.rooms.onPick(template(id)));
      await settle();
    }
    expect(result.current.rooms.rooms.map((r) => r.name)).toEqual(["roomMap:templates.tv55.name", "roomMap:templates.bedroom.name"]);
    expect(onDisk().roomMap?.zones).toHaveLength(1);
    cleanup();

    const again = await open({});
    act(() => draw(again.result.current.map));
    for (const id of ["tv55", "ldesk", "bedroom"]) {
      act(() => void again.result.current.rooms.onPick(template(id)));
      await settle();
    }
    expect(again.result.current.rooms.kept).toBe(false);
  });

  it("is refused in a full list, and still replaces a room nothing was done to", async () => {
    const rooms = Array.from({ length: ROOM_LAYOUTS_MAX }, (_, i) => ({ id: `r${i}`, ...(i === 0 ? {} : { config: room() }) }));
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: { activeId: "r0", rooms } });
    expect(result.current.rooms).toMatchObject({ full: true, noSpace: true });
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(file.writes).toHaveLength(0);
    expect(result.current.map.config.furniture).toEqual([sofa("mine")]);
    cleanup();

    const spare = await open({ roomMap: room(template("bedroom")), roomLayouts: { activeId: "r0", rooms } });
    expect(spare.result.current.rooms.noSpace).toBe(false);
    act(() => void spare.result.current.rooms.onPick(template("ldesk")));
    await settle();
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "ldesk" });
  });

  it("is always a new room when it was asked for from the list, and never on the first screen", async () => {
    const { result } = await open({ roomMap: room(template("bedroom")) });
    act(() => void result.current.rooms.onPick(template("bedroom"), { to: "beside" }));
    await settle();
    expect(result.current.rooms.rooms.map((r) => r.name)).toEqual(["roomMap:templates.bedroom.name", "roomMap:templates.bedroom.name 2"]);
    expect(line(result)?.text).toBe("roomMap:rooms.opened roomMap:templates.bedroom.name 2,roomMap:templates.bedroom.name");
    cleanup();

    const first = await open({ roomMap: room(), roomLayouts: { activeId: "a", rooms: [{ id: "a", name: "Salon" }] } });
    act(() => void first.result.current.rooms.onPick(template("bedroom"), { to: "here" }));
    await settle();
    expect(first.result.current.rooms.rooms).toEqual([{ id: "a", name: "Salon", typed: "Salon" }]);
  });

  it("offers no undo for the blank room over the first map, which has none, and keeps it as picked", async () => {
    const { result } = await open({});
    act(() => void result.current.rooms.onPick(template("empty")));
    await settle();
    expect(line(result)).toEqual({ text: "roomMap:rooms.replaced roomMap:templates.empty.name" });
    expect(onDisk().roomMap?.laidOut).toEqual({ template: "empty" });
  });

  it("opens the very room that was on show, so nothing is built twice", async () => {
    const { result } = await open({ roomMap: room(WORKED) });
    const shown = applyRoomTemplate(result.current.map.config, template("bedroom"));
    act(() => void result.current.rooms.onPick(template("bedroom"), { shown }));
    await settle();
    expect(result.current.map.config.furniture).toBe(shown.furniture);
  });
});

describe("useRooms — going back", () => {
  const before = room({ ...WORKED, usbStrips: [strip({ stripId: "drawn", startY: 3, endY: 3 }), strip({ portName: "COM3" })], hueChannels: [light(0), light(1, { zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } })], zones: [zone([1])] });

  it("leaves the file as it was before the pick, in one write", async () => {
    const { result } = await open({ roomMap: before, ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    file.writes = [];
    await press(result);
    expect(file.writes).toHaveLength(1);
    expect(onDisk().roomMap).toEqual(before);
    expect(onDisk().roomLayouts).toEqual({ activeId: FIRST_ROOM_ID, rooms: [{ id: FIRST_ROOM_ID }] });
    expect(result.current.rooms.kept).toBe(false);
    expect(line(result)).toBeNull();
  });

  it("holds through the bridge's answer, whose lights come along", async () => {
    const { result } = await open({ roomMap: before, ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    await act(async () => void (await result.current.map.takeLights(bridge(0, 1, 2))));
    await settle();
    expect(line(result)?.action?.label).toBe("roomMap:rooms.back");
    await press(result);
    expect(onDisk().roomMap).toEqual({ ...before, hueChannels: [...before.hueChannels, light(2)].map((one) => ({ ...one, lightKey: `lamp-${one.channelIndex}:0` })) });
    expect(result.current.rooms.kept).toBe(false);
  });

  it("is offered until something else is done, and the new room then stays", async () => {
    const { result } = await open({ roomMap: before });
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    act(() => result.current.map.apply((cfg) => ({ furniture: cfg.furniture.slice(1) })));
    await settle();
    expect(line(result)).toBeNull();
    act(() => result.current.rooms.onSwitch(FIRST_ROOM_ID));
    await settle();
    expect(result.current.rooms.rooms).toHaveLength(2);
  });

  it("takes a copy away with it, which takes the typed name and counts as worked on", async () => {
    const { result } = await open({ roomMap: room({ ...template("bedroom"), hueChannels: [light(0)] }), roomLayouts: { activeId: "a", rooms: [{ id: "a", name: "Salon" }] } });
    const laid = result.current.map.config;
    act(() => result.current.rooms.onCopy());
    await settle();
    expect(result.current.rooms.rooms.map((r) => [r.name, r.typed])).toEqual([["Salon", "Salon"], ["Salon 2", "Salon"]]);
    expect(onDisk().roomMap).toEqual({ ...laid, laidOut: { template: "bedroom", edited: true } });
    expect(line(result)?.text).toBe("roomMap:rooms.opened Salon 2,Salon");
    await press(result);
    expect(onDisk().roomLayouts?.rooms).toEqual([{ id: "a", name: "Salon" }]);
    expect(onDisk().roomMap).toEqual(laid);
  });

  it("copies a room from before the mark without one", async () => {
    const { result } = await open({ roomMap: room(WORKED) });
    act(() => result.current.rooms.onCopy());
    await settle();
    expect(onDisk().roomMap).not.toHaveProperty("laidOut");
    expect(result.current.rooms.rooms[1]!.name).toBe("roomMap:rooms.defaultName 2");
  });
});

describe("useRooms — a change that fails says so, changes nothing and can be tried again", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  const layouts: StoredRoomLayouts = { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", config: room({ furniture: [sofa("b-sofa")] }) }] };
  type Result = Awaited<ReturnType<typeof open>>["result"];

  it.each<[string, (result: Result) => void, string, (rooms: StoredRoomLayouts) => unknown, unknown]>([
    ["a pick", (r) => void r.current.rooms.onPick(template("ldesk")), "openFailed", (l) => l.rooms.length, 3],
    ["a copy", (r) => r.current.rooms.onCopy(), "openFailed", (l) => l.rooms.length, 3],
    ["a switch", (r) => r.current.rooms.onSwitch("b"), "changeFailed", (l) => l.activeId, "b"],
    ["a delete of the open room", (r) => r.current.rooms.onDelete("a"), "changeFailed", (l) => l.rooms, [{ id: "b", number: { of: "room", n: 2 } }]],
    ["a delete of another", (r) => r.current.rooms.onDelete("b"), "changeFailed", (l) => l.rooms.length, 1],
    ["a rename", (r) => r.current.rooms.onRename("b", "Ofis"), "changeFailed", (l) => l.rooms[1]!.name, "Ofis"],
  ])("%s", async (_what, run, said, read, after) => {
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: layouts });
    act(() => result.current.map.apply(wide(7), { gesture: "resize" }));
    file.fail = 9;
    act(() => run(result));
    await settle();
    expect(onDisk().roomLayouts).toEqual(layouts);
    expect(result.current.map).toMatchObject({ roomId: "a", roomSeq: 0, canUndo: true });
    expect(result.current.map.config.dimensions.widthMeters).toBe(7);
    expect(result.current.rooms.rooms.map((r) => r.id)).toEqual(["a", "b"]);
    expect(line(result)).toMatchObject({ text: `roomMap:rooms.${said}`, action: { label: "roomMap:persistRetry" } });

    file.fail = 0;
    await press(result);
    expect(read(onDisk().roomLayouts!)).toEqual(after);
    expect(result.current.rooms.failed).toBe(false);
  });

  it("a typed name, kept over the line of the copy that got through after it", async () => {
    const { result } = await open({ roomMap: room(WORKED) });
    file.fail = 1;
    act(() => {
      result.current.rooms.onRename(FIRST_ROOM_ID, "Ofis");
      result.current.rooms.onCopy();
    });
    await settle();
    expect(result.current.rooms.rooms.map((r) => r.name)).toEqual(["roomMap:rooms.defaultName 1", "roomMap:rooms.defaultName 2"]);
    expect(line(result)).toMatchObject({ text: "roomMap:rooms.changeFailed", action: { label: "roomMap:persistRetry" } });
    expect(result.current.rooms.failed).toBe(true);
    await press(result);
    expect(onDisk().roomLayouts?.rooms.map((r) => r.name)).toEqual(["Ofis", undefined]);
    expect(result.current.rooms.failed).toBe(false);
    // The copy's own line had waited, and says the names as they are now.
    expect(line(result)).toMatchObject({ text: "roomMap:rooms.opened roomMap:rooms.defaultName 2,Ofis", action: { label: "roomMap:rooms.back" } });
  });

  it("two names that failed, and the copy after them", async () => {
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: layouts });
    file.fail = 3;
    act(() => {
      result.current.rooms.onRename("a", "Ofis");
      result.current.rooms.onRename("b", "Kiler");
      result.current.rooms.onCopy();
    });
    await settle();
    await press(result);
    expect(onDisk().roomLayouts?.rooms.map((r) => r.name)).toEqual(["Ofis", "Kiler"]);
    expect(line(result)?.text).toBe("roomMap:rooms.openFailed");
    await press(result);
    expect(onDisk().roomLayouts?.rooms.map((r) => r.name)).toEqual(["Ofis", "Kiler", "Ofis"]);
    expect(line(result)?.text).toBe("roomMap:rooms.opened Ofis 2,Ofis");
  });

  it("a name, but not once a later one for the same room is in", async () => {
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: layouts });
    file.fail = 1;
    act(() => {
      result.current.rooms.onRename("b", "Ofis");
      result.current.rooms.onRename("b", "Kiler");
    });
    await settle();
    expect(kept("b")?.name).toBe("Kiler");
    expect(line(result)).toBeNull();
    expect(result.current.rooms.failed).toBe(false);
  });

  it("a name, but not of a room deleted since", async () => {
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: layouts });
    file.fail = 1;
    act(() => result.current.rooms.onRename("a", "Ofis"));
    await settle();
    act(() => result.current.rooms.onDelete("a"));
    await settle();
    expect(result.current.map.roomId).toBe("b");
    expect(line(result)).toBeNull();
  });

  it("a delete, which nothing but its own retry makes, and not once the user goes to that room", async () => {
    const { result } = await open({ roomMap: room(WORKED), roomLayouts: layouts });
    file.fail = 2;
    act(() => result.current.rooms.onDelete("b"));
    await settle();
    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(line(result)?.text).toBe("roomMap:rooms.changeFailed");
    await act(async () => void (await result.current.map.takeLights(bridge(0))));
    await settle();
    expect(onDisk().roomMap?.hueChannels).toHaveLength(1);
    expect(onDisk().roomLayouts?.rooms.map((r) => r.id)).toEqual(["a", "b"]);
    await press(result);
    expect(result.current.map.roomId).toBe("b");
    expect(onDisk().roomLayouts?.rooms.map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("a way back, whose old room is still there to go to", async () => {
    const { result } = await open({ roomMap: room(WORKED) });
    act(() => void result.current.rooms.onPick(template("ldesk")));
    await settle();
    file.fail = 1;
    await press(result);
    expect(result.current.map.config.laidOut).toEqual({ template: "ldesk" });
    expect(kept(FIRST_ROOM_ID)?.config?.furniture).toEqual([sofa("mine")]);
    expect(line(result)?.text).toBe("roomMap:rooms.changeFailed");
    await press(result);
    expect(result.current.rooms.kept).toBe(false);
    expect(onDisk().roomMap?.furniture).toEqual([sofa("mine")]);
  });
});

describe("useRooms — strips and lights across rooms", () => {
  it("brings a strip deleted in one room back where the other had it, and leaves that room its own", async () => {
    const theirs = strip({ stripId: "s-a", portName: "COM3", startY: 2, endY: 2 });
    const { result } = await open({ roomMap: room({ ...WORKED, usbStrips: [theirs] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("bedroom")));
    await settle();
    act(() => result.current.map.apply({ usbStrips: [] }));
    await settle();
    expect(kept(FIRST_ROOM_ID)?.config?.usbStrips).toEqual([theirs]);
    act(() => result.current.rooms.onSwitch(FIRST_ROOM_ID));
    await settle();
    expect(onDisk().roomMap?.usbStrips).toEqual([theirs]);
  });

  it("gives a strip connected in another room to the one drawn here", async () => {
    const drawn = strip({ stripId: "drawn", startY: 2.5, endY: 2.5 });
    const { result } = await open({ roomMap: room({ ...WORKED, usbStrips: [drawn] }), ledStrips: saved("COM3") });
    act(() => void result.current.rooms.onPick(template("empty"), { to: "beside" }));
    await settle();
    file.state = { ...file.state, roomMap: { ...(file.state.roomMap as RoomMapConfig), usbStrips: [strip({ stripId: "new", portName: "COM3", ledCount: 90 })] } };
    act(() => result.current.rooms.onSwitch(FIRST_ROOM_ID));
    await settle();
    expect(onDisk().roomMap?.usbStrips).toEqual([{ ...drawn, stripId: "new", portName: "COM3", ledCount: 90, ledsPerMeter: null }]);
  });

  // A 1.5.4 save spreads the whole stored state and replaces `roomMap`; its Reset and its templates write
  // a map with no light, no zone and no port in it.
  const save154 = (partial: Partial<ShellState>) => {
    file.state = { ...file.state, ...partial, roomMapVersion: 4 };
  };
  const RESET_154: RoomMapConfig = { ...DEFAULT_ROOM_MAP };
  const TEMPLATE_154: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    tvAnchor: { x: 1.75, y: 0.2, width: 1.2, height: 0.08 },
    usbStrips: [{ stripId: "usb-tv", startX: 1.85, startY: 0.15, endX: 2.85, endY: 0.15, ledCount: 60 }],
    furniture: [{ id: "sofa-1", type: "sofa", x: 1.5, y: 2.8, width: 2, height: 0.8, label: "Sofa" }],
  };

  it.each([["reset", RESET_154], ["laid out from a template", TEMPLATE_154]])("keeps every room's lights, zones and strip when an older build has %s the open one", async (_what, written) => {
    const keptRoom = (id: string, y: number) =>
      room({ furniture: [sofa(id)], usbStrips: [strip({ stripId: `s-${id}`, portName: "COM3", startY: y, endY: y })], hueChannels: [light(0, { x: -0.5, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }), light(1, { x: y / 10 }), light(0, { entertainmentAreaId: "area-2", x: 0.7 })], zones: [zone([0])] });
    const [b, c] = [keptRoom("b", 2), keptRoom("c", 3)];
    file.state = { roomMap: keptRoom("a", 1), roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: b }, { id: "c", config: c }] }, ledStrips: saved("COM3") } as Record<string, unknown>;
    save154({ roomMap: written });
    expect(onDisk().roomLayouts?.rooms).toHaveLength(3);
    const { result } = await open(file.state as Rooms);
    for (const [id, was] of [["b", b], ["c", c], ["b", b]] as const) {
      act(() => result.current.rooms.onSwitch(id));
      await settle();
      expect(onDisk().roomMap).toMatchObject({ furniture: was.furniture, zones: was.zones });
      const sortLights = (lights: HueChannelPlacement[]) => [...lights].sort((x, y) => `${x.entertainmentAreaId}${x.channelIndex}`.localeCompare(`${y.entertainmentAreaId}${y.channelIndex}`));
      expect(sortLights(onDisk().roomMap!.hueChannels)).toEqual(sortLights(was.hueChannels));
      const [own, ...more] = onDisk().roomMap!.usbStrips;
      expect(more).toEqual([]);
      expect(own).toMatchObject({ portName: "COM3", startY: was.usbStrips[0]!.startY });
    }
  });
});

describe("the bridge numbers its lights anew", () => {
  const named = (n: number, patch: Partial<HueChannelPlacement> = {}) => light(n, { lightKey: `lamp-${n}:0`, label: `lamp-${n}`, zOrigin: "user", ...patch });
  /** The bridge's list without the light that was `gone`, the rest moved up. */
  const without = (gone: number, ...numbers: number[]): HueAreaRead => {
    const { areaId, channels } = bridge(...numbers);
    return { areaId, channels: channels.filter((ch) => ch.index !== gone).map((ch, index) => ({ ...ch, index, channelId: index })) };
  };
  const byName = (config: RoomMapConfig | undefined) => Object.fromEntries((config?.hueChannels ?? []).map((one) => [one.label, [one.channelIndex, one.x]]));
  const start = (): Rooms => ({
    roomMap: room({ hueChannels: [named(0, { x: -0.8 }), named(1, { x: 0.8 }), named(2, { x: 0.1 })] }),
    roomLayouts: { activeId: "a", rooms: [{ id: "a" }, { id: "b", config: room({ furniture: [sofa("b")], hueChannels: [named(0, { x: -0.2 }), named(1, { x: 0.3 }), named(2, { x: 0.6 })] }) }] },
  });
  const take = (result: Opened, lights: HueAreaRead) => act(async () => void (await result.current.map.takeLights(lights)));
  afterEach(() => {
    window.dispatchEvent(new Event("pointerup"));
  });

  it("in one write for all the rooms, and the next one opens with its lights in their places", async () => {
    const { result } = await open(start());
    await take(result, without(0, 0, 1, 2));
    expect(file.writes).toHaveLength(1);
    expect(byName(result.current.map.config)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.1] });
    expect(byName(kept("b")?.config)).toEqual({ "lamp-1": [0, 0.3], "lamp-2": [1, 0.6] });
    // What the list on screen draws its previews from.
    expect(byName(result.current.map.layouts?.rooms[1]?.config)).toEqual(byName(kept("b")?.config));

    act(() => result.current.rooms.onSwitch("b"));
    await settle();
    expect(byName(result.current.map.config)).toEqual({ "lamp-1": [0, 0.3], "lamp-2": [1, 0.6] });
    expect(byName(kept("a")?.config)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.1] });
    expect(kept("a")?.config?.hueLightsAside).toEqual([named(0, { x: -0.8 })]);
    expect(result.current.map.config.hueLightsAside).toEqual([named(0, { x: -0.2 })]);
  });

  it("takes a drag still waiting to be saved along, on the light it was made on", async () => {
    const { result } = await open(start());
    act(() => result.current.map.select("hue-2"));
    act(() => result.current.map.apply((cfg) => ({ hueChannels: cfg.hueChannels.map((one) => (one.channelIndex === 2 ? { ...one, x: 0.5 } : one)) }), { gesture: "drag" }));
    expect(file.writes).toHaveLength(0);
    await take(result, without(0, 0, 1, 2));
    await settle();
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.5] });
    expect(byName(result.current.map.config)).toEqual(byName(onDisk().roomMap));
    expect(result.current.map).toMatchObject({ selectedId: null, canUndo: false, canRedo: false, lightsSeq: 1 });
    // And an edit after it is saved under the new numbers.
    act(() => result.current.map.apply((cfg) => ({ hueChannels: cfg.hueChannels.map((one) => (one.channelIndex === 0 ? { ...one, x: 0.2 } : one)) })));
    await settle();
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.2], "lamp-2": [1, 0.5] });
    expect(onDisk().roomMap?.hueLightsAside).toEqual([named(0, { x: -0.8 })]);
  });

  // The pointer holds its light by number: renumbered under it, the drop moved the next light.
  it("waits for a drag to let go", async () => {
    const { result } = await open(start());
    window.dispatchEvent(new Event("pointerdown"));
    let taken = false;
    act(() => void result.current.map.takeLights(without(0, 0, 1, 2)).then(() => (taken = true)));
    await settle();
    expect(file.writes).toHaveLength(0);
    expect(byName(result.current.map.config)["lamp-2"]).toEqual([2, 0.1]);

    act(() => {
      window.dispatchEvent(new Event("pointerup"));
      result.current.map.apply((cfg) => ({ hueChannels: cfg.hueChannels.map((one) => (one.channelIndex === 2 ? { ...one, x: 0.5 } : one)) }));
    });
    await waitFor(() => expect(taken).toBe(true));
    await settle();
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.5] });
  });

  it("waits for a drag begun while the file was written", async () => {
    const { result } = await open(start());
    const release = hold();
    let taken = false;
    act(() => void result.current.map.takeLights(without(0, 0, 1, 2)).then(() => (taken = true)));
    window.dispatchEvent(new Event("pointerdown"));
    release();
    await settle();
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.1] });
    expect(taken).toBe(false);
    act(() => {
      window.dispatchEvent(new Event("pointerup"));
      result.current.map.apply((cfg) => ({ hueChannels: cfg.hueChannels.map((one) => (one.channelIndex === 2 ? { ...one, x: 0.5 } : one)) }));
    });
    await waitFor(() => expect(taken).toBe(true));
    await settle();
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.5] });
    expect(byName(result.current.map.config)).toEqual(byName(onDisk().roomMap));
  });

  it("while a room is being opened, and every light is still in its own place", async () => {
    const { result } = await open(start());
    const release = hold();
    let taken: Promise<boolean> | null = null;
    act(() => {
      taken = result.current.map.takeLights(without(0, 0, 1, 2));
      result.current.rooms.onSwitch("b");
    });
    release();
    await act(async () => void (await taken));
    await settle();
    expect(result.current.map.roomId).toBe("b");
    expect(byName(result.current.map.config)).toEqual({ "lamp-1": [0, 0.3], "lamp-2": [1, 0.6] });
    expect(byName(onDisk().roomMap)).toEqual(byName(result.current.map.config));
    expect(byName(kept("a")?.config)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.1] });
  });

  it("not at all when the file refuses it, and says so", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await open(start());
    file.fail = 1;
    let ok = true;
    await act(async () => void (ok = await result.current.map.takeLights(without(0, 0, 1, 2))));
    expect(ok).toBe(false);
    expect(byName(result.current.map.config)["lamp-0"]).toEqual([0, -0.8]);
    expect(result.current.map.error).toContain("disk full");
    await take(result, without(0, 0, 1, 2));
    expect(byName(onDisk().roomMap)).toEqual({ "lamp-1": [0, 0.8], "lamp-2": [1, 0.1] });
    consoleError.mockRestore();
  });
});

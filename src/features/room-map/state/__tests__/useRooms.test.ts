import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FIRST_ROOM_ID, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import type { LedStrip } from "@/shared/contracts/strips";
import { asRustReads } from "@/test/illFormedText";

import type { HueAreaRead } from "../../model/hueLightNumbers";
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
});

describe("useRooms — the list", () => {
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
});

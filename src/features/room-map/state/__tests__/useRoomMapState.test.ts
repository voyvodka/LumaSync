import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { ShellState } from "@/shared/contracts/shell";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import { hueAreaMoves } from "@/features/hue/hueAreaMoves";
import type { HueAreaRead } from "../../model/hueLightNumbers";
import { applyRoomTemplate } from "../../model/roomTemplate";
import { isCubeZone } from "../../model/zoneCube";
import { GESTURE_COALESCE_MS } from "../roomMapReducer";
import { useRoomMapHueChannels } from "../useRoomMapHueChannels";
import { useRoomMapState } from "../useRoomMapState";
import type * as hueOnboardingApiModule from "@/features/hue/hueOnboardingApi";

const mockLoad = vi.fn();
const mockSave = vi.fn();
// What the store holds: the last load, with every write the hook makes laid over it. `update` runs
// the hook's updater against it and hands the partial to `mockSave`, as the real store writes it.
let stored: ShellState = {} as ShellState;
const savedListeners = vi.hoisted(() => new Set<(saved: Record<string, unknown>) => void>());

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => {
      const state = await mockLoad();
      stored = { ...(state ?? {}) };
      return state;
    },
    save: (partial: Partial<ShellState>) => mockSave(partial),
    onSaved: (listener: (saved: Record<string, unknown>) => void) => {
      savedListeners.add(listener);
      return () => savedListeners.delete(listener);
    },
    update: async (fn: (current: ShellState) => Partial<ShellState> | null) => {
      const partial = fn(stored);
      if (partial === null) return stored;
      await mockSave(partial);
      stored = { ...stored, ...partial };
      return stored;
    },
  },
}));

const getAreaChannelsMock = vi.fn<typeof hueOnboardingApiModule.getHueAreaChannels>();
vi.mock("@/features/hue/hueOnboardingApi", () => ({
  getHueAreaChannels: (...args: Parameters<typeof getAreaChannelsMock>) => getAreaChannelsMock(...args),
}));

function makePersistedConfig(): RoomMapConfig {
  return {
    dimensions: { widthMeters: 6, depthMeters: 5, heightMeters: 3 },
    hueChannels: [],
    usbStrips: [],
    furniture: [{ id: "f1", type: "sofa", x: 1, y: 2, width: 2, height: 1 }],
    zones: [],
    imageLayers: [],
    tvAnchor: { x: 3, y: 0.5, width: 1.5, height: 0.9 },
  };
}

const ONE_LIGHT: HueAreaRead = {
  areaId: "area-1",
  channels: [{ index: 0, channelId: 0, lightKey: "lamp:0", lightIds: ["lamp"], positionX: 0, positionY: 0, positionZ: 0, lightCount: 1, autoRegion: "center" }],
};

function roomMapSaves() {
  return mockSave.mock.calls.filter(([partial]) => "roomMap" in (partial as object));
}

beforeEach(() => {
  mockLoad.mockReset();
  mockSave.mockReset();
  mockSave.mockResolvedValue(undefined);
});

// The room held the area under the id it had been deleted under, and its next save wrote that back beside
// the new one.
describe("useRoomMapState — an area made again while the map is open", () => {
  it("saves the next edit under the new id, once", async () => {
    const lamp = { channelIndex: 0, channelId: 0, lightKey: "lamp:0", entertainmentAreaId: "old", x: 0, y: 0, z: 0 };
    mockLoad.mockResolvedValue({ roomMap: { ...makePersistedConfig(), hueChannels: [lamp] } } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    // Rust has moved the file, and the page says so.
    stored = { ...stored, roomMap: { ...makePersistedConfig(), hueChannels: [{ ...lamp, entertainmentAreaId: "new" }] } };
    await act(async () => hueAreaMoves.emit({ from: "old", to: "new" }));
    expect(result.current.config.hueChannels[0]?.entertainmentAreaId).toBe("new");
    expect(mockSave).not.toHaveBeenCalled();

    await act(async () => result.current.apply((room) => ({ hueChannels: room.hueChannels.map((light) => ({ ...light, x: 0.5 })) })));
    await waitFor(() => expect(roomMapSaves()).toHaveLength(1));
    expect(stored.roomMap?.hueChannels).toEqual([{ ...lamp, entertainmentAreaId: "new", x: 0.5 }]);
  });
});

describe("useRoomMapState — load", () => {
  it("returns DEFAULT_ROOM_MAP when shellStore has no roomMap", async () => {
    mockLoad.mockResolvedValue({} as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toEqual(DEFAULT_ROOM_MAP);
    expect(result.current.error).toBeNull();
  });

  it("loads the persisted roomMap without writing it back or making it undoable", async () => {
    const persisted = makePersistedConfig();
    mockLoad.mockResolvedValue({ roomMap: persisted } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toEqual(persisted);
    expect(result.current.canUndo).toBe(false);
    expect(mockSave).not.toHaveBeenCalled();
  });

  // The builds that stored one background copied it under its own name.
  it.each([
    ["C:\\Users\\Deniz\\AppData\\Roaming\\com.lumasync.app\\room-map-backgrounds\\Ground floor.png"],
    ["/Users/deniz/Library/Application Support/com.lumasync.app/room-map-backgrounds/Ground floor.png"],
  ])("names the layer made of an old single background after its file: %s", async (backgroundImagePath) => {
    mockLoad.mockResolvedValue({ roomMap: { ...makePersistedConfig(), backgroundImagePath } } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config.imageLayers).toEqual([expect.objectContaining({ path: backgroundImagePath, label: "Ground floor" })]);
  });

  it("logs and reports a failed load, and reads the map again on a reload", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockRejectedValueOnce(new Error("store unavailable"));
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.loadFailed).toBe(true);
    expect(result.current.config).toEqual(DEFAULT_ROOM_MAP);
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] Room map load failed: store unavailable"),
    );
    consoleError.mockRestore();

    mockLoad.mockResolvedValueOnce({ roomMap: { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 7, depthMeters: 4, heightMeters: 2.6 } } });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.config.dimensions.widthMeters).toBe(7));
    expect(result.current.loadFailed).toBe(false);
  });

  // The bridge names its lights whether or not the map could be read: the empty stand-in went to the
  // file with them, over the user's room.
  it("writes nothing over a room it could not read, and saves again once it has", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockRejectedValueOnce(new Error("store unavailable"));
    const { result, unmount } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loadFailed).toBe(true));
    await act(async () => expect(await result.current.takeLights(ONE_LIGHT)).toBe(false));
    mockLoad.mockResolvedValueOnce({ roomMap: { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 7, depthMeters: 4, heightMeters: 2.6 } } });
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.config.dimensions.widthMeters).toBe(7));
    expect(roomMapSaves()).toHaveLength(0);
    await act(async () => expect(await result.current.takeLights(ONE_LIGHT)).toBe(true));
    expect(roomMapSaves()).toHaveLength(1);
    unmount();
    consoleError.mockRestore();
  });
});

describe("useRoomMapState — another writer", () => {
  // The USB roster adds a strip on a connect while the editor is open; the editor's next save
  // used to write its own copy of the whole map and take that strip away again.
  it("keeps a strip another writer stored while the editor was open", async () => {
    const own = { stripId: "own", startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 60 };
    const added = { ...own, stripId: "added", portName: "/dev/cu.usbserial-1" };
    mockLoad.mockResolvedValue({ roomMap: { ...makePersistedConfig(), usbStrips: [own] } } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    stored = { ...stored, roomMap: { ...stored.roomMap!, usbStrips: [own, added] } };

    act(() => result.current.apply({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }));

    await waitFor(() => expect(roomMapSaves()).toHaveLength(1));
    const saved = roomMapSaves()[0][0].roomMap as RoomMapConfig;
    expect(saved.usbStrips.map((strip) => strip.stripId)).toEqual(["own", "added"]);
    expect(saved.dimensions.widthMeters).toBe(8);
  });
});

describe("useRoomMapState — a failed save", () => {
  // A save queued behind one that fails used to write only its own change, against a baseline that
  // never reached the file — the failed edit was lost for good.
  it("makes the next save write the whole map", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig() } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    mockSave.mockRejectedValueOnce(new Error("disk full"));

    act(() => result.current.apply({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }));
    act(() => result.current.apply({ furniture: [] }));

    await waitFor(() => expect(roomMapSaves()).toHaveLength(2));
    const second = roomMapSaves()[1][0].roomMap as RoomMapConfig;
    expect(second.dimensions.widthMeters).toBe(8);
    expect(second.furniture).toEqual([]);
    consoleError.mockRestore();
  });
});

describe("useRoomMapState — an edit whose save failed, and the map closed", () => {
  const SOFA = makePersistedConfig().furniture;
  const LAMP = { id: "f2", type: "other" as const, x: 4, y: 4, width: 0.3, height: 0.3 };
  const other: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 7, depthMeters: 4, heightMeters: 2.6 } };
  const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  const furnitureOf = (id: string) => {
    const open = stored.roomLayouts?.activeId ?? id;
    return (open === id ? stored.roomMap : stored.roomLayouts?.rooms.find((room) => room.id === id)?.config)?.furniture;
  };
  /** The file as the last write left it, read again by a map opened now. */
  const openMap = async () => {
    mockLoad.mockImplementation(async () => stored);
    const view = renderHook(() => useRoomMapState());
    await waitFor(() => expect(view.result.current.loading).toBe(false));
    return view;
  };
  /** Another page's save, which goes through. */
  const saveElsewhere = async () => {
    for (const listener of [...savedListeners]) listener({ lastSection: "lights" });
    await settle();
  };

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    stored = {
      roomMap: makePersistedConfig(),
      roomLayouts: { activeId: "a", rooms: [{ id: "a", name: "Salon" }, { id: "b", name: "Study", config: other }] },
    } as unknown as ShellState;
  });
  afterEach(() => vi.restoreAllMocks());

  /** An edit from a callback of room `a` that outlived it, the disk full, and the map closed on that. */
  async function closeOwingALeftRoom() {
    const { result, unmount } = await openMap();
    const { apply } = result.current;
    act(() => {
      void result.current.changeRoom((layouts, room) => ({
        roomMap: other,
        roomLayouts: { activeId: "b", rooms: layouts.rooms.map((one) => (one.id === "a" ? { ...one, config: room } : { id: one.id, name: one.name })) },
      }));
    });
    await waitFor(() => expect(result.current.roomId).toBe("b"));
    mockSave.mockRejectedValue(new Error("disk full"));
    act(() => apply({ furniture: [...SOFA, LAMP] }));
    await waitFor(() => expect(result.current.error).toBe("disk full"));
    unmount();
    await settle();
    expect(furnitureOf("a")).toEqual(SOFA);
  }

  /** The same in the room that is open, `whenClosed` for a save still on its way as the map goes. */
  async function closeOwingTheOpenRoom(whenClosed = false) {
    const { result, unmount } = await openMap();
    mockSave.mockRejectedValue(new Error("disk full"));
    act(() => result.current.apply({ furniture: [...SOFA, LAMP] }));
    if (!whenClosed) await waitFor(() => expect(result.current.error).toBe("disk full"));
    unmount();
    await settle();
    expect(furnitureOf("a")).toEqual(SOFA);
  }

  const WAYS: [string, () => Promise<void>][] = [
    ["a room already left", closeOwingALeftRoom],
    ["the open room", closeOwingTheOpenRoom],
    ["the open room, as the map closed", () => closeOwingTheOpenRoom(true)],
  ];

  it.each(WAYS)("goes into %s with the next save anywhere that lands", async (_room, close) => {
    await close();
    // The disk still full: kept for the one after.
    await saveElsewhere();
    expect(furnitureOf("a")).toEqual(SOFA);
    mockSave.mockResolvedValue(undefined);
    await saveElsewhere();
    expect(furnitureOf("a")).toEqual([...SOFA, LAMP]);
    expect(savedListeners.size).toBe(0);
  });

  it.each(WAYS)("goes into %s as the map opens again", async (_room, close) => {
    await close();
    mockSave.mockResolvedValue(undefined);
    const { result } = await openMap();
    expect(furnitureOf("a")).toEqual([...SOFA, LAMP]);
    expect(result.current.error).toBeNull();
  });

  it("is on screen again, and said, when the map opens and still cannot save it", async () => {
    await closeOwingTheOpenRoom();
    const { result } = await openMap();
    expect(result.current.config.furniture).toEqual([...SOFA, LAMP]);
    expect(result.current.error).toBe("disk full");
    mockSave.mockResolvedValue(undefined);
    act(() => result.current.retrySave());
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(furnitureOf("a")).toEqual([...SOFA, LAMP]);
  });

  it("leaves what another page stored in the room meanwhile", async () => {
    const strip = { stripId: "s1", startX: 0, startY: 0, endX: 2, endY: 0, ledCount: 60 };
    await closeOwingTheOpenRoom();
    stored = { ...stored, roomMap: { ...stored.roomMap!, usbStrips: [strip] } };
    mockSave.mockResolvedValue(undefined);
    await saveElsewhere();
    expect(stored.roomMap).toMatchObject({ furniture: [...SOFA, LAMP], usbStrips: [strip] });
  });
});

describe("useRoomMapState — saving", () => {
  it("saves a plain apply at once", async () => {
    mockLoad.mockResolvedValue({} as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.apply({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }));

    await waitFor(() => expect(roomMapSaves()).toHaveLength(1));
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({
        roomMap: expect.objectContaining({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }),
      }),
    );
  });

  it("replace puts another map in its place, dropping the TV rather than merging over it", async () => {
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig() } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.replace(DEFAULT_ROOM_MAP));

    expect(result.current.config).toEqual(DEFAULT_ROOM_MAP);
    await waitFor(() =>
      expect(mockSave).toHaveBeenCalledWith(expect.objectContaining({ roomMap: DEFAULT_ROOM_MAP })),
    );
  });

  it("logs and reports a failed save", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockResolvedValue({} as ShellState);
    mockSave.mockRejectedValue(new Error("disk full"));
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.apply({ furniture: [{ id: "bed", type: "bed", x: 0, y: 0, width: 1.6, height: 2 }] }));

    await waitFor(() => expect(result.current.error).toContain("disk full"));
    expect(consoleError).toHaveBeenCalledWith(
      expect.stringContaining("[LumaSync] Room map save failed: disk full"),
    );
    consoleError.mockRestore();
  });

  // The alert said the map was not saved and offered nothing to do about it.
  it("writes the map again on a retry, and clears the error when it lands", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig() } as ShellState);
    mockSave.mockRejectedValueOnce(new Error("disk full"));
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    act(() => result.current.replace(DEFAULT_ROOM_MAP));
    await waitFor(() => expect(result.current.error).toContain("disk full"));

    act(() => result.current.retrySave());
    await waitFor(() => expect(result.current.error).toBeNull());
    expect(roomMapSaves()[roomMapSaves().length - 1]?.[0]).toMatchObject({ roomMap: result.current.config });
    consoleError.mockRestore();
  });

  it("saves the bridge's lights once and leaves nothing to undo", async () => {
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig() } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => void (await result.current.takeLights(ONE_LIGHT)));

    expect(roomMapSaves()).toHaveLength(1);
    expect(result.current.canUndo).toBe(false);
    act(() => result.current.undo());
    expect(result.current.config.hueChannels).toHaveLength(1);
  });
});

describe("useRoomMapState — the lights read, and a file that refuses them", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    getAreaChannelsMock.mockResolvedValue({ status: { code: "HUE_AREA_CHANNELS_OK", message: "", details: null }, channels: ONE_LIGHT.channels as HueAreaChannelInfo[] });
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig(), lastHueBridge: { id: "b", ip: "192.168.1.20", name: "Bridge" } } as ShellState);
    mockSave.mockRejectedValueOnce(new Error("locked"));
  });
  // Closed with the file writable again, or what the map still owes lands in the next test.
  afterEach(async () => {
    mockSave.mockResolvedValue(undefined);
    cleanup();
    await new Promise((resolve) => setTimeout(resolve));
    vi.restoreAllMocks();
  });

  async function openRefused() {
    const hook = renderHook(() => {
      const map = useRoomMapState();
      const hue = useRoomMapHueChannels({ roomId: map.roomId, takeLights: map.takeLights, takeAgain: map.takeAgain, hueAreaId: "area-1", hueBridgeConfigured: true, ready: !map.loading });
      return { map, hue };
    });
    await waitFor(() => expect(hook.result.current.map.error).toBe("locked"));
    expect(hook.result.current.hue.liveChannelIds).toBeNull();
    return hook.result;
  }

  // The retry wrote the room as it was and cleared the error, and every light counted as unread.
  it("takes them again with the retry", async () => {
    const result = await openRefused();
    act(() => result.current.map.retrySave());
    await waitFor(() => expect(result.current.hue.liveChannelIds?.size).toBe(1));
    expect(result.current.map.config.hueChannels).toEqual([expect.objectContaining({ lightKey: "lamp:0" })]);
    expect(stored.roomMap?.hueChannels).toHaveLength(1);
    expect(result.current.map.error).toBeNull();
    expect(getAreaChannelsMock).toHaveBeenCalledTimes(1);
  });

  it("takes them again with an edit that reaches the file, which clears the error as well", async () => {
    const result = await openRefused();
    act(() => result.current.map.apply({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }));
    await waitFor(() => expect(result.current.hue.liveChannelIds?.size).toBe(1));
    expect(stored.roomMap).toMatchObject({ dimensions: { widthMeters: 8 }, hueChannels: [{ lightKey: "lamp:0" }] });
  });

  it("says no more once a later read lands", async () => {
    const result = await openRefused();
    act(() => result.current.hue.refreshChannels());
    await waitFor(() => expect(result.current.hue.liveChannelIds?.size).toBe(1));
    expect(stored.roomMap?.hueChannels).toHaveLength(1);
    expect(result.current.map.error).toBeNull();
  });

  it("still says so after a later read while an edit is not on file", async () => {
    const result = await openRefused();
    mockSave.mockRejectedValueOnce(new Error("still locked"));
    act(() => result.current.map.apply({ dimensions: { widthMeters: 8, depthMeters: 6, heightMeters: 3 } }));
    await waitFor(() => expect(result.current.map.error).toBe("still locked"));
    act(() => result.current.hue.refreshChannels());
    await waitFor(() => expect(result.current.hue.liveChannelIds?.size).toBe(1));
    expect(result.current.map.error).toBe("still locked");
    expect(stored.roomMap?.dimensions.widthMeters).not.toBe(8);
    act(() => result.current.map.retrySave());
    await waitFor(() => expect(result.current.map.error).toBeNull());
    expect(stored.roomMap).toMatchObject({ dimensions: { widthMeters: 8 }, hueChannels: [{ lightKey: "lamp:0" }] });
  });

  it("says so again when the retry is refused, and asks no more by itself", async () => {
    const result = await openRefused();
    mockSave.mockRejectedValue(new Error("still locked"));
    act(() => result.current.map.retrySave());
    await waitFor(() => expect(result.current.map.error).toBe("still locked"));
    const tries = mockSave.mock.calls.length;
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
    expect(mockSave).toHaveBeenCalledTimes(tries);
    expect(result.current.hue.liveChannelIds).toBeNull();
  });
});

describe("useRoomMapState — a gesture is one undo step and one save", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  async function loadedHook() {
    mockLoad.mockResolvedValue({ roomMap: makePersistedConfig() } as ShellState);
    const hook = renderHook(() => useRoomMapState());
    await act(async () => {
      await Promise.resolve();
    });
    expect(hook.result.current.loading).toBe(false);
    return hook;
  }

  function nudgeSofa(result: { current: ReturnType<typeof useRoomMapState> }, continued: boolean) {
    act(() =>
      result.current.apply(
        (cfg) => ({ furniture: cfg.furniture.map((f) => ({ ...f, x: f.x + 0.1 })) }),
        { gesture: "nudge:furniture-f1", continued },
      ),
    );
  }

  it("holds the save until the gesture goes quiet, then writes once", async () => {
    const { result } = await loadedHook();

    nudgeSofa(result, false);
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(30);
      nudgeSofa(result, true);
    }
    expect(roomMapSaves()).toHaveLength(0);

    await act(async () => {
      vi.advanceTimersByTime(GESTURE_COALESCE_MS);
    });
    expect(roomMapSaves()).toHaveLength(1);
    expect(roomMapSaves()[0]?.[0].roomMap.furniture[0].x).toBeCloseTo(1 + 21 * 0.1, 10);

    // Undo saves, and the save settles after the call returns.
    await act(async () => result.current.undo());
    expect(result.current.config.furniture[0]?.x).toBe(1);
    expect(result.current.canUndo).toBe(false);
  });

  it("flushes a held save on unmount instead of dropping the last nudge", async () => {
    const { result, unmount } = await loadedHook();
    nudgeSofa(result, false);
    expect(roomMapSaves()).toHaveLength(0);

    unmount();

    expect(roomMapSaves()).toHaveLength(1);
  });

  it("an undo mid-gesture saves at once and cancels the held save", async () => {
    const { result } = await loadedHook();
    nudgeSofa(result, false);
    await act(async () => result.current.undo());
    expect(roomMapSaves()).toHaveLength(1);

    await act(async () => {
      vi.advanceTimersByTime(GESTURE_COALESCE_MS * 2);
    });
    expect(roomMapSaves()).toHaveLength(1);
    expect(roomMapSaves()[0]?.[0].roomMap.furniture[0].x).toBe(1);
  });
});

describe("useRoomMapState — a blank room in this one's place", () => {
  it("clears what the user placed and keeps what the bridge and Devices own", async () => {
    const persisted: RoomMapConfig = {
      ...makePersistedConfig(),
      hueChannels: [{ channelIndex: 0, channelId: 3, x: 0.2, y: -0.1, z: 0.4 }],
      zones: [
        {
          id: "zone-a",
          name: "Sofa",
          entertainmentAreaId: "area-1",
          centerX: 0,
          centerY: 0,
          centerZ: 0,
          scaleX: 0.5,
          scaleY: 0.5,
          scaleZ: 0.5,
          channelIndices: [0],
          borderColor: "#3b82f6",
        },
      ],
      usbStrips: [
        { stripId: "usb-linked", startX: 1, startY: 1, endX: 4, endY: 1, ledCount: 164, portName: "/dev/cu.test" },
        { stripId: "usb-drawn", startX: 0, startY: 3, endX: 2, endY: 3, ledCount: 30 },
      ],
    };
    mockLoad.mockResolvedValue({ roomMap: persisted } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));

    await act(async () => result.current.replace(applyRoomTemplate(result.current.config, DEFAULT_ROOM_MAP)));

    const config = result.current.config;
    expect(config.tvAnchor).toBeUndefined();
    expect(config.furniture).toEqual([]);
    expect(config.dimensions).toEqual(DEFAULT_ROOM_MAP.dimensions);
    expect(config.hueChannels).toEqual(persisted.hueChannels);
    // Kept, and made a cube in the default room's metres.
    expect(config.zones.map((z) => [z.id, z.channelIndices])).toEqual([["zone-a", [0]]]);
    expect(isCubeZone(config.zones[0]!, config.dimensions)).toBe(true);
    expect(config.usbStrips.map((s) => s.stripId)).toEqual(["usb-linked"]);
    expect(config.usbStrips[0].ledCount).toBe(164);
    // Still one undoable step.
    expect(result.current.canUndo).toBe(true);
  });
});

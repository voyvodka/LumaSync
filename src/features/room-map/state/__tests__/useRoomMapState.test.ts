import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ShellState } from "@/shared/contracts/shell";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";

import type { HueAreaRead } from "../../model/hueLightNumbers";
import { GESTURE_COALESCE_MS } from "../roomMapReducer";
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

describe("useRoomMapState — load", () => {
  it("loads the persisted roomMap without writing it back or making it undoable", async () => {
    const persisted = makePersistedConfig();
    mockLoad.mockResolvedValue({ roomMap: persisted } as ShellState);
    const { result } = renderHook(() => useRoomMapState());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.config).toEqual(persisted);
    expect(result.current.canUndo).toBe(false);
    expect(mockSave).not.toHaveBeenCalled();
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


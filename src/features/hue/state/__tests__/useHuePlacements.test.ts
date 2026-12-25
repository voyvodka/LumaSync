import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { useHuePlacements } from "../useHuePlacements";

const store = vi.hoisted(() => ({
  state: {} as Record<string, unknown>,
  listeners: new Set<(saved: Record<string, unknown>) => void>(),
  load: null as Promise<Record<string, unknown>> | null,
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => store.load ?? store.state,
    onSaved: (listener: (saved: Record<string, unknown>) => void) => {
      store.listeners.add(listener);
      return () => store.listeners.delete(listener);
    },
    update: async (fn: (current: Record<string, unknown>) => Record<string, unknown> | null) => {
      const partial = fn(store.state);
      if (partial) write(partial);
      return store.state;
    },
  },
}));

function write(partial: Record<string, unknown>) {
  store.state = { ...store.state, ...partial };
  for (const listener of store.listeners) listener(partial);
}

const light = (label: string, channelIndex: number, x: number): HueChannelPlacement => ({
  channelIndex,
  channelId: channelIndex,
  lightKey: `${label}:0`,
  entertainmentAreaId: "area-1",
  x,
  y: 0,
  z: 0,
  label,
});
const rooms = (...hueChannels: HueChannelPlacement[]): Pick<ShellState, "roomMap"> => ({ roomMap: { ...DEFAULT_ROOM_MAP, hueChannels } });

describe("useHuePlacements", () => {
  beforeEach(() => {
    store.state = rooms(light("left", 0, -0.8), light("right", 1, 0.8));
    store.load = null;
    store.listeners.clear();
  });

  it("follows the file when a read numbers the lights in it anew", async () => {
    const { result } = renderHook(() => useHuePlacements("area-1"));
    await waitFor(() => expect(result.current.channelPlacements).toHaveLength(2));
    act(() => write({ ...rooms(light("right", 0, 0.8)), hueBridgeSyncedPositions: { "area-1": [{ channelId: 0, positionX: 0.8, positionY: 0 }] } }));
    expect(result.current.channelPlacements).toEqual([light("right", 0, 0.8)]);
    expect(result.current.syncedPositions).toEqual([{ channelId: 0, positionX: 0.8, positionY: 0 }]);
  });

  it("does not go back to an older file its own first read brings late", async () => {
    let bring: (state: Record<string, unknown>) => void = () => {};
    store.load = new Promise((resolve) => (bring = resolve));
    const { result } = renderHook(() => useHuePlacements("area-1"));
    const old = store.state;
    act(() => write(rooms(light("right", 0, 0.8))));
    await act(async () => bring(old));
    expect(result.current.channelPlacements).toEqual([light("right", 0, 0.8)]);
  });

  it("writes the bridge's arrangement over the area's own lights alone", async () => {
    const other = { ...light("desk", 0, 0.2), entertainmentAreaId: "area-2" };
    store.state = rooms(light("left", 0, -0.8), other);
    const { result } = renderHook(() => useHuePlacements("area-1"));
    await waitFor(() => expect(result.current.channelPlacements).toHaveLength(1));
    await act(async () => result.current.onPositionChange([light("left", 0, 0.1)]));
    expect((store.state as unknown as ShellState).roomMap?.hueChannels).toEqual([other, light("left", 0, 0.1)]);
    expect(result.current.persistError).toBe(false);
  });
});

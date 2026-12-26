import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { HueAreaChannelInfo } from "@/features/hue/hueOnboardingApi";

import { __resetHueLampFamilyCache, useHueLampFamilies } from "../useHueLampFamilies";

const api = vi.hoisted(() => ({
  names: vi.fn<(ip: string, key: string, ids: string[]) => Promise<unknown>>(),
}));

vi.mock("@/features/hue/hueOnboardingApi", () => ({
  getHueLightNames: (ip: string, key: string, ids: string[]) => api.names(ip, key, ids),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({ lastHueBridge: { ip: "192.168.1.20" }, hueAppKey: "" }) },
}));

const channels: HueAreaChannelInfo[] = [
  { index: 0, channelId: 0, lightIds: ["play"], positionX: 0, positionY: 0, positionZ: null, lightCount: 1, autoRegion: "center" },
  { index: 1, channelId: 1, lightIds: ["bulb"], positionX: 0, positionY: 0, positionZ: null, lightCount: 1, autoRegion: "center" },
] as HueAreaChannelInfo[];

const answered = {
  status: { code: "HUE_LIGHT_NAMES_OK", message: "", details: null },
  lights: [
    { id: "play", name: "Play", archetype: "hue_play" },
    { id: "bulb", name: "Bulb", archetype: null },
  ],
};

describe("useHueLampFamilies", () => {
  beforeEach(() => {
    __resetHueLampFamilyCache();
    api.names.mockReset();
    api.names.mockResolvedValue(answered);
  });

  it("reads the shapes once when the room opens, and serves a second mount from the cache", async () => {
    const first = renderHook(() => useHueLampFamilies(channels));
    await waitFor(() => expect(first.result.current.families.get(0)).toBe("playBar"));
    expect(first.result.current.families.get(1)).toBe("bulb");
    expect([...first.result.current.names]).toEqual([[0, "Play"], [1, "Bulb"]]);
    expect(api.names).toHaveBeenCalledTimes(1);
    expect(api.names).toHaveBeenCalledWith("192.168.1.20", "", ["bulb", "play"]);

    const second = renderHook(() => useHueLampFamilies(channels));
    await waitFor(() => expect(second.result.current.families.get(0)).toBe("playBar"));
    expect(api.names).toHaveBeenCalledTimes(1);
  });

  // Opened again, the room was built with every lamp a bulb, and once more as the shapes were in.
  it("starts from the shapes it read last, before the lights are known and after, and hands on the same ones", async () => {
    const first = renderHook(() => useHueLampFamilies(channels));
    await waitFor(() => expect(first.result.current.families.get(0)).toBe("playBar"));
    const shapes = first.result.current.families;
    first.unmount();
    const seen = new Set<unknown>();
    const { rerender, result } = renderHook(({ of }) => {
      const lamps = useHueLampFamilies(of);
      seen.add(lamps.families);
      return lamps;
    }, { initialProps: { of: [] as typeof channels } });
    rerender({ of: structuredClone(channels) });
    await waitFor(() => expect(result.current.families.get(0)).toBe("playBar"));
    expect([...seen]).toEqual([shapes]);
    expect(seen.has(shapes)).toBe(true);
    await act(async () => rerender({ of: channels.map((channel) => ({ ...channel, lightIds: [`other-${channel.index}`] })) }));
    expect(seen.size).toBeGreaterThan(1);
    expect(result.current.families.get(0)).toBe("bulb");
  });

  it("takes a light of an unknown kind that has several channels for a strip", async () => {
    api.names.mockResolvedValue({ ...answered, lights: [{ id: "new", name: "New", archetype: "hue_lantern_2030" }, answered.lights[1]] });
    const zone = (index: number, id: string) => ({ ...channels[0]!, index, channelId: index, lightIds: [id] });
    const area = [zone(0, "new"), zone(1, "new"), zone(2, "new"), zone(3, "bulb")];
    const { result } = renderHook(() => useHueLampFamilies(area));
    await waitFor(() => expect(result.current.families.size).toBe(4));
    expect([...result.current.families.values()]).toEqual(["lightstrip", "lightstrip", "lightstrip", "bulb"]);
  });
});

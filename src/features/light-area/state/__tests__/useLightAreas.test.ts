import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { LightArea, ReadLightAreasArgs, ReadLightAreasResult } from "@/shared/contracts/lightAreas";
import { mockCommands } from "@/test/mockCommands";

import { useLightAreas } from "../useLightAreas";

const saved = vi.hoisted(() => new Set<(saved: object) => void>());
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    onSaved: (listener: (saved: object) => void) => {
      saved.add(listener);
      return () => saved.delete(listener);
    },
  },
}));

const area: LightArea = { channelId: 3, now: { x: 0, y: 0.5, reach: 0.5, share: 0.8 }, own: { x: 0, y: 0.5, reach: 0.5, share: 0.8 }, byHand: false };
const answer = (over: Partial<ReadLightAreasResult> = {}): ReadLightAreasResult => ({
  areas: [area],
  aspect: 16 / 9,
  shareByHand: 0.8,
  status: { code: "LIGHT_AREAS_READ", message: "", details: null },
  ...over,
});
const read = vi.fn<(args: ReadLightAreasArgs) => ReadLightAreasResult>();
vi.mock("@/shared/ipcApi", () => ({ invokeCommand: (...args: unknown[]) => (invoke as (...args: unknown[]) => unknown)(...args) }));
const invoke = mockCommands({ read_light_areas: (args: ReadLightAreasArgs) => read(args) });

const channels: HueAreaChannelInfo[] = [{ index: 1, channelId: 3, lightKey: "a:0", lightIds: ["a"], positionX: 0, positionY: 1, positionZ: null, lightCount: 1, autoRegion: "center" }];
const fixtures = new Map([[1, "pendant" as const]]);

beforeEach(() => {
  read.mockReset().mockReturnValue(answer());
  saved.clear();
});

it("asks with what the bridge says each lamp is, and anew when the room is saved", async () => {
  const { result } = renderHook(() => useLightAreas("area-1", channels, fixtures));
  await waitFor(() => expect(result.current?.byChannel.get(3)).toEqual(area));
  expect(read).toHaveBeenLastCalledWith({ areaId: "area-1", lights: [expect.objectContaining({ channelId: 3, lightIds: ["a"], fixture: "pendant" })] });

  const moved = { ...area, byHand: true };
  read.mockReturnValue(answer({ areas: [moved] }));
  act(() => {
    for (const listener of saved) listener({ updateChannel: "stable" });
  });
  expect(read).toHaveBeenCalledTimes(1);
  act(() => {
    for (const listener of saved) listener({ roomMap: {} });
  });
  await waitFor(() => expect(result.current?.byChannel.get(3)).toEqual(moved));
});

it("has nothing to draw of a room that cannot be read", async () => {
  read.mockReturnValue(answer({ areas: [], status: { code: "LIGHT_AREAS_NO_ROOM", message: "", details: null } }));
  const { result } = renderHook(() => useLightAreas("area-1", channels, fixtures));
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(result.current).toBeNull();
});

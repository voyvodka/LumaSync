import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

import type { LightArea, LightAreaAsk, ReadLightAreasArgs, ReadLightAreasResult } from "@/shared/contracts/lightAreas";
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

const area: LightArea = { channelId: 3, now: { x: 0, y: 0.5, reach: 0.5, share: 0.8 }, own: { x: 0, y: 0.5, reach: 0.5, share: 0.8 }, lookAt: null };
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

const lights: LightAreaAsk[] = [{ channelId: 3, lightKey: "a:0", lightIds: ["a"], positionX: 0, positionY: 1, positionZ: null, fixture: "pendant" }];

beforeEach(() => {
  read.mockReset().mockReturnValue(answer());
  saved.clear();
});

it("asks for each light, and anew when the room is saved", async () => {
  const { result } = renderHook(() => useLightAreas("area-1", lights));
  await waitFor(() => expect(result.current?.byChannel.get(3)).toEqual(area));
  expect(read).toHaveBeenLastCalledWith({ areaId: "area-1", lights });

  const moved = { ...area, lookAt: { dx: 0.1, dy: 0 } };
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
  const { result } = renderHook(() => useLightAreas("area-1", lights));
  await waitFor(() => expect(read).toHaveBeenCalled());
  expect(result.current).toBeNull();
});

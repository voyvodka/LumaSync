import { invoke } from "@tauri-apps/api/core";
import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";

import { HUE_AREA_CHANNELS_STATUS, HUE_COMMANDS } from "@/shared/contracts/hue";
import { invokeFromCommands } from "@/test/mockCommands";

import { useBridgePlaces } from "../useBridgePlaces";
import { useHueAreaChannels } from "../useHueAreaChannels";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn<(command: string, args?: unknown) => Promise<unknown>>() }));
vi.mock("@/features/persistence/shellStore", () => ({ shellStore: { update: async () => {} } }));

const BRIDGE = { id: "bridge", ip: "192.168.1.20", name: "Bridge" };
const KEYS = { username: "key", clientKey: "AA" };
const LAMP = { index: 0, channelId: 0, lightKey: "lamp:0", lightIds: ["lamp"], lightCount: 1, positionX: 0.5, positionY: 0.5, positionZ: 0, autoRegion: "right" };
const NONE: never[] = [];

it("never writes one area's places under the id of another whose lamps the bridge did not give", async () => {
  vi.mocked(invoke).mockImplementation(
    invokeFromCommands({
      [HUE_COMMANDS.GET_AREA_CHANNELS]: ({ areaId }) =>
        areaId === "a"
          ? { status: { code: HUE_AREA_CHANNELS_STATUS.OK, message: "", details: null }, channels: [LAMP] }
          : { status: { code: HUE_AREA_CHANNELS_STATUS.UNREACHABLE, message: "", details: null }, channels: [] },
      [HUE_COMMANDS.UPDATE_CHANNEL_POSITIONS]: { code: "HUE_CHANNEL_POSITIONS_UPDATED", message: "", details: null },
    }),
  );
  const written = () => vi.mocked(invoke).mock.calls.flatMap(([command, args]) => (command === HUE_COMMANDS.UPDATE_CHANNEL_POSITIONS ? [JSON.stringify(args)] : []));
  const { result, rerender } = renderHook(
    ({ areaId }) => {
      const read = useHueAreaChannels(BRIDGE, KEYS, areaId);
      const places = useBridgePlaces({
        channels: read.areaChannels,
        channelsAreaId: read.channelsAreaId,
        channelsStatus: read.channelsStatus,
        channelsFromBridge: read.channelsFromBridge,
        isLoading: read.isLoadingChannels,
        isOpen: true,
        placements: NONE,
        zones: NONE,
        onPositionChange: async () => {},
        bridgeIp: BRIDGE.ip,
        username: KEYS.username,
        areaId,
        syncedPositions: undefined,
        onRefreshChannels: read.refreshChannels,
      });
      return { read, places };
    },
    { initialProps: { areaId: "a" } },
  );
  await waitFor(() => expect(result.current.places.isUnread).toBe(false));
  await act(async () => void (await result.current.places.save()));
  expect(written()).toHaveLength(1);

  rerender({ areaId: "b" });
  await act(async () => void (await result.current.places.save()));
  await waitFor(() => expect(result.current.read.channelsStatus).toBe(HUE_AREA_CHANNELS_STATUS.UNREACHABLE));
  await act(async () => void (await result.current.places.save()));
  expect(written()).toHaveLength(1);
  expect(result.current.read.areaChannels).toEqual([]);
});

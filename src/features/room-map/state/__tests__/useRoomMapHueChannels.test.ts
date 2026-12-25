import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HUE_AREA_CHANNELS_STATUS } from "@/shared/contracts/hue";
import type {
  HueAreaChannelInfo,
  HueAreaChannelListResponse,
  HueAreaChannelsWireStatusCode,
} from "@/shared/contracts/hue";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { type HueAreaRead, readLights } from "../../model/hueLightNumbers";
import { useRoomMapHueChannels } from "../useRoomMapHueChannels";
import type * as hueOnboardingApiModule from "@/features/hue/hueOnboardingApi";

const shellLoadMock = vi.fn();
const getAreaChannelsMock = vi.fn<typeof hueOnboardingApiModule.getHueAreaChannels>();

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => shellLoadMock() },
}));

vi.mock("@/features/hue/hueOnboardingApi", () => ({
  getHueAreaChannels: (...args: Parameters<typeof getAreaChannelsMock>) => getAreaChannelsMock(...args),
}));

/** Gapped bridge ids — an ordinal substituted anywhere shows up as a wrong id. */
const CHANNELS: HueAreaChannelInfo[] = [0, 2, 5].map((channelId, i) => ({
  index: i,
  channelId,
  lightIds: [`light-${channelId}`],
  positionX: i - 1,
  positionY: 0,
  positionZ: null,
  lightCount: 2,
  autoRegion: "center",
}));

function response(
  code: HueAreaChannelsWireStatusCode,
  channels: HueAreaChannelInfo[] = [],
): HueAreaChannelListResponse {
  return { status: { code, message: `stub ${code}`, details: null }, channels };
}

function config(overrides: Partial<RoomMapConfig> = {}): RoomMapConfig {
  return { ...DEFAULT_ROOM_MAP, ...overrides };
}

/** `written` hears of a room the lights changed, as the map's state writes it. */
function args({ config: room = config(), ...overrides }: Partial<Parameters<typeof useRoomMapHueChannels>[0]> & { config?: RoomMapConfig } = {}) {
  const written = vi.fn<(room: RoomMapConfig) => void>();
  const takeLights = vi.fn(async (read: HueAreaRead) => {
    const { room: next } = readLights(room, read);
    if (next !== room) written(next);
    return true;
  });
  return { roomId: "room-1", takeLights, takeAgain: 0, hueAreaId: "area-1", hueBridgeConfigured: true, ready: true, ...overrides, written };
}

describe("useRoomMapHueChannels", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    shellLoadMock.mockResolvedValue({ lastHueBridge: { ip: "192.168.1.20" }, hueAppKey: "" });
    getAreaChannelsMock.mockResolvedValue(response(HUE_AREA_CHANNELS_STATUS.OK, CHANNELS));
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("fetches the area's channels without any Devices surface being open", async () => {
    const a = args();
    renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(getAreaChannelsMock).toHaveBeenCalledTimes(1));
    expect(getAreaChannelsMock).toHaveBeenCalledWith("192.168.1.20", "", "area-1");
  });

  it("seeds a placement per live channel, stamped with the area and the bridge id", async () => {
    const a = args();
    renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(a.written).toHaveBeenCalled());
    const written = a.written.mock.calls[0]![0].hueChannels;
    expect(written).toEqual([
      expect.objectContaining({ channelIndex: 0, channelId: 0, entertainmentAreaId: "area-1" }),
      expect.objectContaining({ channelIndex: 1, channelId: 2, entertainmentAreaId: "area-1" }),
      expect.objectContaining({ channelIndex: 2, channelId: 5, entertainmentAreaId: "area-1" }),
    ]);
  });

  it("merges rather than assigns, so another area's placements survive", async () => {
    const other = { channelIndex: 0, channelId: 9, entertainmentAreaId: "area-2", x: 0, y: 0, z: 0 };
    const a = args({ config: config({ hueChannels: [other] }) });
    renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(a.written).toHaveBeenCalled());
    const written = a.written.mock.calls[0]![0].hueChannels;
    expect(written).toContainEqual(other);
    expect(written).toHaveLength(4);
  });

  it("writes nothing when the store already matches the bridge", async () => {
    const stored = CHANNELS.map((ch) => ({
      channelIndex: ch.index,
      channelId: ch.channelId,
      entertainmentAreaId: "area-1",
      x: ch.positionX,
      y: ch.positionY,
      z: 0,
    }));
    const a = args({ config: config({ hueChannels: stored }) });
    renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(a.takeLights).toHaveBeenCalled());
    expect(a.written).not.toHaveBeenCalled();
  });

  it("does not seed into the default map while the persisted one is still loading", async () => {
    const a = args({ ready: false });
    renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(getAreaChannelsMock).toHaveBeenCalled());
    await act(async () => {});
    expect(a.takeLights).not.toHaveBeenCalled();
  });

  it("keeps the last known list when the bridge stops answering", async () => {
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));
    await waitFor(() => expect(result.current.liveChannelIds?.size).toBe(3));

    getAreaChannelsMock.mockResolvedValue(response(HUE_AREA_CHANNELS_STATUS.UNREACHABLE));
    act(() => {
      result.current.refreshChannels();
    });
    await waitFor(() =>
      expect(result.current.channelsStatus).toBe(HUE_AREA_CHANNELS_STATUS.UNREACHABLE),
    );

    // Still three. Emptying here would mark every placement on the map a ghost
    // on a Wi-Fi blip — the same invariant the Devices list carries.
    expect(result.current.liveChannelIds?.size).toBe(3);
  });

  it("exposes the bridge ids, so a placement outside them can be told apart", async () => {
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(result.current.liveChannelIds?.size).toBe(3));
    expect([...result.current.liveChannelIds!].sort((a, b) => a - b)).toEqual([0, 2, 5]);
  });

  it("says nothing rather than nothing-is-live before the first answer", () => {
    getAreaChannelsMock.mockReturnValue(new Promise(() => {}));
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));
    expect(result.current.liveChannelIds).toBeNull();
  });

  it("says nothing after a failed read either — a fault is not an empty area", async () => {
    getAreaChannelsMock.mockResolvedValue(response(HUE_AREA_CHANNELS_STATUS.FAILED));
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() =>
      expect(result.current.channelsStatus).toBe(HUE_AREA_CHANNELS_STATUS.FAILED),
    );
    expect(result.current.liveChannelIds).toBeNull();
  });

  it("keeps the last clean read when a later one fails", async () => {
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));
    await waitFor(() => expect(result.current.liveChannelIds?.size).toBe(3));

    getAreaChannelsMock.mockResolvedValue(response(HUE_AREA_CHANNELS_STATUS.FAILED));
    act(() => {
      result.current.refreshChannels();
    });
    await waitFor(() =>
      expect(result.current.channelsStatus).toBe(HUE_AREA_CHANNELS_STATUS.FAILED),
    );

    expect(result.current.liveChannelIds?.size).toBe(3);
  });

  it("reports an empty area as a definite answer, so its stale markers are ghosts", async () => {
    getAreaChannelsMock.mockResolvedValue(response(HUE_AREA_CHANNELS_STATUS.EMPTY));
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(result.current.liveChannelIds).not.toBeNull());
    expect(result.current.liveChannelIds?.size).toBe(0);
  });

  // Against a room still under the old numbers, the new list names every light wrong.
  it("hands the list on only once the rooms have taken it, and not at all when they could not", async () => {
    let done: (ok: boolean) => void = () => {};
    const takeLights = vi.fn(() => new Promise<boolean>((resolve) => (done = resolve)));
    const a = args({ takeLights });
    const { result } = renderHook(() => useRoomMapHueChannels(a));
    await waitFor(() => expect(takeLights).toHaveBeenCalledTimes(1));
    await act(async () => done(false));
    expect(result.current.liveChannelIds).toBeNull();

    act(() => result.current.refreshChannels());
    await waitFor(() => expect(takeLights).toHaveBeenCalledTimes(2));
    expect(result.current.areaChannels).toEqual([]);
    await act(async () => done(true));
    expect(result.current.areaChannels).toHaveLength(3);
  });

  it("ignores a snapshot taken for another area", async () => {
    const a = args();
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useRoomMapHueChannels>[0]) => useRoomMapHueChannels(props),
      { initialProps: a },
    );
    await waitFor(() => expect(result.current.liveChannelIds?.size).toBe(3));

    getAreaChannelsMock.mockReturnValue(new Promise(() => {}));
    rerender({ ...a, hueAreaId: "area-2" });

    // The previous area's answer says nothing about this one, so it must not be
    // read as the live list — nor seeded under the new area's id.
    expect(result.current.liveChannelIds).toBeNull();
  });

  it("seeds another room as it opens, from the answer it already has", async () => {
    const a = args();
    const { result, rerender } = renderHook(
      (props: Parameters<typeof useRoomMapHueChannels>[0]) => useRoomMapHueChannels(props),
      { initialProps: a },
    );
    await waitFor(() => expect(result.current.liveChannelIds?.size).toBe(3));
    getAreaChannelsMock.mockClear();

    const b = args({ roomId: "b" });
    rerender(b);

    await waitFor(() => expect(b.written).toHaveBeenCalledTimes(1));
    expect(b.written.mock.calls[0]![0].hueChannels).toHaveLength(3);
    expect(getAreaChannelsMock).not.toHaveBeenCalled();
  });

  it("does not touch the bridge when none is configured", async () => {
    const a = args({ hueBridgeConfigured: false });
    const { result } = renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() => expect(result.current.channelsStatus).toBeNull());
    expect(getAreaChannelsMock).not.toHaveBeenCalled();
  });

  it("re-reads on demand, which is what makes a ghost resolvable", async () => {
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));
    await waitFor(() => expect(getAreaChannelsMock).toHaveBeenCalledTimes(1));

    await act(async () => {
      result.current.refreshChannels();
    });

    await waitFor(() => expect(getAreaChannelsMock).toHaveBeenCalledTimes(2));
  });

  it("reports a rejected fetch as a failure rather than an empty area", async () => {
    getAreaChannelsMock.mockRejectedValue(new Error("ipc closed"));
    const a = args();
    const { result } = renderHook(() => useRoomMapHueChannels(a));

    await waitFor(() =>
      expect(result.current.channelsStatus).toBe(HUE_AREA_CHANNELS_STATUS.FAILED),
    );
  });
});

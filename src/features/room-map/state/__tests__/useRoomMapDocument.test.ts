import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type * as hueOnboardingApiModule from "@/features/hue/hueOnboardingApi";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { inLamps, segmentsOf, storedRoom } from "../../model/hueLamps";
import { hueChannelObjectId } from "../../model/objectId";
import { applyRoomTemplate } from "../../model/roomTemplate";
import { useRoomMapDocument } from "../useRoomMapDocument";

vi.mock("@/features/room-map/state/useSavedStrips", () => ({ useSavedStrips: () => [] }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const file = vi.hoisted(() => ({ text: "", writes: 0 }));
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: async () => JSON.parse(file.text) as unknown,
    onSaved: () => () => {},
    update: async (fn: (now: Record<string, unknown>) => Record<string, unknown> | null) => {
      const now = JSON.parse(file.text) as Record<string, unknown>;
      const partial = fn(now);
      if (partial === null) return now;
      file.writes += 1;
      file.text = JSON.stringify({ ...now, ...partial });
      return JSON.parse(file.text) as unknown;
    },
  },
}));

const areaChannels = vi.fn<typeof hueOnboardingApiModule.getHueAreaChannels>();
vi.mock("@/features/hue/hueOnboardingApi", async (original) => ({
  ...(await original<typeof hueOnboardingApiModule>()),
  getHueAreaChannels: (...args: Parameters<typeof areaChannels>) => areaChannels(...args),
}));

const AREA = "area-1";
const KEYS = ["strip:0", "strip:1", "strip:2", "bulb:0"];
const placed = (lightKey: string, channelIndex: number): HueChannelPlacement => ({
  channelIndex,
  channelId: channelIndex,
  lightKey,
  entertainmentAreaId: AREA,
  x: lightKey === "bulb:0" ? 0.7 : -0.5 + Number(lightKey.slice(-1)) * 0.2,
  y: lightKey === "bulb:0" ? -0.5 : 0.9,
  z: 0,
  zOrigin: "bridge",
  label: null,
  locked: false,
});
const stored: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 }, hueChannels: KEYS.map(placed) };
const answer = (keys: readonly string[]) => ({
  status: { code: "HUE_AREA_CHANNELS_OK" as const, message: "", details: null },
  channels: keys.map((lightKey, i) => {
    const { x, y, z } = placed(lightKey, i);
    return { index: i, channelId: i, lightKey, lightIds: [lightKey.split(":")[0]!], positionX: x, positionY: y, positionZ: z, lightCount: 1, autoRegion: "none" as const };
  }),
});
const onDisk = () => (JSON.parse(file.text) as ShellState).roomMap!;
const strip = (room: RoomMapConfig) => room.hueChannels.filter((channel) => channel.lightKey?.startsWith("strip"));

beforeEach(() => {
  file.text = JSON.stringify({ roomMap: stored, lastHueAreaId: AREA, lastHueBridge: { id: "b", ip: "192.0.2.1", name: "b" }, credentialStorageBackend: "keychain" });
  file.writes = 0;
  areaChannels.mockReset();
  areaChannels.mockResolvedValue(answer(KEYS) as Awaited<ReturnType<typeof areaChannels>>);
});
afterEach(cleanup);

async function opened() {
  const { result } = renderHook(() => useRoomMapDocument());
  await waitFor(() => expect(result.current.loading).toBe(false));
  await waitFor(() => expect(result.current.hue.liveChannelIds).not.toBeNull());
  return result;
}

describe("useRoomMapDocument — a lamp of several zones", () => {
  it("shows one light for it, and leaves the file as it was", async () => {
    const before = JSON.stringify(onDisk());
    const doc = await opened();
    expect(doc.current.visibleHueChannels.map((channel) => channel.channelIndex)).toEqual([0, 3]);
    expect(doc.current.scopedConfig.hueChannels).toHaveLength(2);
    expect(JSON.stringify(onDisk())).toBe(before);
    expect(doc.current.canUndo).toBe(false);
  });

  it("writes an edit of it to each of its channels, and takes it back in one step", async () => {
    const doc = await opened();
    act(() => doc.current.apply((room) => ({ hueChannels: room.hueChannels.map((channel) => (channel.channelIndex === 0 ? { ...channel, x: channel.x + 0.1, label: "Şerit" } : channel)) })));
    await waitFor(() => expect(strip(onDisk()).map((channel) => channel.label)).toEqual(["Şerit", "Şerit", "Şerit"]));
    expect(strip(onDisk()).map((channel) => channel.x)).toEqual([expect.closeTo(-0.4), expect.closeTo(-0.2), expect.closeTo(0)]);
    expect(onDisk().hueChannels).toHaveLength(4);
    act(() => doc.current.undo());
    await waitFor(() => expect(strip(onDisk())).toEqual(strip(stored)));
    expect(doc.current.canUndo).toBe(false);
  });

  it("takes a pick of any of its zones for one of the lamp", async () => {
    const doc = await opened();
    act(() => doc.current.select(hueChannelObjectId(2)));
    expect(doc.current.selectedId).toBe(hueChannelObjectId(0));
  });

  it("stays whole when the bridge numbers its lights anew", async () => {
    areaChannels.mockResolvedValue(answer(["bulb:0", "strip:0", "strip:1", "strip:2"]) as Awaited<ReturnType<typeof areaChannels>>);
    const doc = await opened();
    await waitFor(() => expect(doc.current.visibleHueChannels.map((channel) => channel.channelIndex).sort()).toEqual([0, 1]));
    const lamp = doc.current.visibleHueChannels.find((channel) => channel.channelIndex === 1)!;
    expect(segmentsOf(lamp, doc.current.config).map((channel) => [channel.lightKey, channel.x])).toEqual(strip(stored).map((channel) => [channel.lightKey, channel.x]));
  });

  it("opens a template as the very room its preview showed, with every channel in the file", async () => {
    const doc = await opened();
    const template: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 4, depthMeters: 3, heightMeters: 2.6 }, laidOut: { template: "blank" } };
    const shown = inLamps(applyRoomTemplate(storedRoom(doc.current.config), template));
    await act(async () => void (await doc.current.rooms.onPick(template, { to: "here", shown })));
    expect(doc.current.config).toBe(shown);
    await waitFor(() => expect(onDisk().hueChannels.map((channel) => channel.lightKey)).toEqual(KEYS));
  });
});

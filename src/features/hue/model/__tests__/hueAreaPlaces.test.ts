import { describe, expect, it } from "vitest";

import type { HueAreaState } from "@/shared/contracts/hueAreas";
import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type HueZone, type RoomMapConfig } from "@/shared/contracts/roomMap";
import { resolveHueChannelWorld } from "@/features/room-map/model/hueChannelPosition";

import { putPlacesBack, takeSavedPlaces } from "../hueAreaPlaces";

const AREA = "area-1";

/** The area as the save answers it, its channels in the bridge's order. */
const saved = (...channels: [lightKey: string, x: number, y: number][]): HueAreaState => ({
  id: AREA,
  name: "TV",
  kind: "screen",
  revision: "r2",
  streamer: "none",
  mayChange: true,
  channels: channels.map(([lightKey, positionX, positionY], channelId) => ({ channelId, lightKey, positionX, positionY, positionZ: 0.4 })),
});
const placed = (lightKey: string, channelIndex: number, x: number, patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
  channelIndex,
  channelId: channelIndex,
  lightKey,
  entertainmentAreaId: AREA,
  x,
  y: 0.5,
  z: 0.1,
  zOrigin: "user",
  label: lightKey,
  ...patch,
});
const stored = (hueChannels: HueChannelPlacement[], patch: Partial<RoomMapConfig> = {}) => ({
  roomMap: { ...DEFAULT_ROOM_MAP, hueChannels, ...patch },
});
const at = (room: RoomMapConfig | undefined, lightKey: string) => {
  const light = room?.hueChannels.find((one) => one.lightKey === lightKey);
  return light && room ? resolveHueChannelWorld(light, room.zones) : undefined;
};

const PLAY = placed("play:0", 0, -0.8);
const LAMP = placed("lamp:0", 1, 0.2);

describe("a place picked on the area's page", () => {
  it("reaches the room for the light picked, and leaves its height and the others alone", () => {
    const { write } = takeSavedPlaces(stored([PLAY, LAMP]), saved(["play:0", 0.8, 0.9], ["lamp:0", 0, 0]), ["play"]);
    expect(write.roomMap?.hueChannels).toEqual([{ ...PLAY, x: 0.8, y: 0.9 }, LAMP]);
  });

  it("moves every channel of a light with several colours", () => {
    const strip = [placed("strip:0", 0, -0.4), placed("strip:1", 1, 0), placed("strip:2", 2, 0.4)];
    const { write } = takeSavedPlaces(stored(strip), saved(["strip:0", -1, -0.8], ["strip:1", -0.6, -0.8], ["strip:2", -0.2, -0.8]), ["strip"]);
    expect(write.roomMap?.hueChannels.map(({ x, y }) => [x, y])).toEqual([[-1, -0.8], [-0.6, -0.8], [-0.2, -0.8]]);
  });

  it("moves a channel the light shares with another", () => {
    const { write } = takeSavedPlaces(stored([placed("lamp:0+play:0", 0, 0)]), saved(["lamp:0+play:0", 0.5, 0.5]), ["play"]);
    expect(at(write.roomMap, "lamp:0+play:0")).toEqual({ x: 0.5, y: 0.5 });
  });

  it("is not taken for a light whose id only begins alike", () => {
    const { write } = takeSavedPlaces(stored([placed("play-2:0", 0, 0.3)]), saved(["play-2:0", 0.8, 0.9]), ["play"]);
    expect(write.roomMap).toBeUndefined();
  });

  it("writes down where the bridge now has every light", () => {
    const { write } = takeSavedPlaces(
      { ...stored([PLAY, LAMP]), hueBridgeSyncedPositions: { other: [] } },
      saved(["play:0", 0.8, 0.9], ["lamp:0", 0, 0]),
      ["play"],
    );
    expect(write.hueBridgeSyncedPositions).toEqual({
      other: [],
      [AREA]: [
        { channelId: 0, positionX: 0.8, positionY: 0.9, positionZ: 0.4 },
        { channelId: 1, positionX: 0, positionY: 0, positionZ: 0.4 },
      ],
    });
  });

  it("gives the lights the numbers of an area that lost its first one, in the same write", () => {
    const { write } = takeSavedPlaces(stored([PLAY, LAMP]), saved(["lamp:0", 0, 0]), ["lamp"]);
    expect(write.roomMap?.hueChannels).toEqual([{ ...LAMP, channelIndex: 0, channelId: 0, x: 0, y: 0 }]);
    expect(write.roomMap?.hueLightsAside).toEqual([PLAY]);
  });

  it("takes nothing from an answer that lists no channels", () => {
    expect(takeSavedPlaces(stored([PLAY]), saved(), ["play"]).write).toEqual({});
  });
});

describe("a light in a zone", () => {
  const zone: HueZone = { id: "z", name: "Desk", entertainmentAreaId: AREA, centerX: -0.6, centerY: 0.5, centerZ: 0, scaleX: 0.3, scaleY: 0.3, scaleZ: 0.3, channelIndices: [0] };
  const held = placed("play:0", 0, -0.6, { zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } });

  it("stays in it where the zone reaches the place", () => {
    const { write } = takeSavedPlaces(stored([held], { zones: [zone] }), saved(["play:0", -0.7, 0.6]), ["play"]);
    const [light] = write.roomMap?.hueChannels ?? [];
    expect(light?.zoneId).toBe("z");
    expect(at(write.roomMap, "play:0")?.x).toBeCloseTo(-0.7);
  });

  // Clamped to the zone's edge it would stand, and light, where nobody put it.
  it("leaves it for a place the zone does not reach, and an undo puts it back in", () => {
    const { write, before } = takeSavedPlaces(stored([held], { zones: [zone] }), saved(["play:0", 0.8, 0.9]), ["play"]);
    expect(write.roomMap?.hueChannels[0]).toMatchObject({ x: 0.8, y: 0.9 });
    expect(write.roomMap?.hueChannels[0]?.zoneId).toBeUndefined();
    expect(write.roomMap?.zones[0]?.channelIndices).toEqual([]);

    const back = putPlacesBack({ roomMap: write.roomMap }, saved(["play:0", -0.6, 0.5]), before);
    expect(back.roomMap?.hueChannels[0]).toMatchObject({ zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } });
    expect(back.roomMap?.zones[0]?.channelIndices).toEqual([0]);
    expect(at(back.roomMap, "play:0")).toEqual({ x: -0.6, y: 0.5 });
  });
});

describe("undoing a change of places", () => {
  const moved = () => takeSavedPlaces(stored([PLAY, LAMP]), saved(["play:0", 0.8, 0.9], ["lamp:0", 0, 0]), ["play"]);

  // The bridge had it at another place than the room before the save.
  it("puts the light where the room had it, not where the bridge had it", () => {
    const { write, before } = moved();
    const back = putPlacesBack({ roomMap: write.roomMap }, saved(["play:0", -0.1, 0.1], ["lamp:0", 0, 0]), before);
    expect(back.roomMap?.hueChannels).toEqual([PLAY, LAMP]);
    expect(back.hueBridgeSyncedPositions?.[AREA]?.[0]).toMatchObject({ positionX: -0.1, positionY: 0.1 });
  });

  it("leaves a light that was moved in the room since", () => {
    const { write, before } = moved();
    const room = write.roomMap as RoomMapConfig;
    const dragged = { ...room, hueChannels: room.hueChannels.map((light) => (light.lightKey === "play:0" ? { ...light, x: -0.3 } : light)) };
    const back = putPlacesBack({ roomMap: dragged }, saved(["play:0", -0.1, 0.1], ["lamp:0", 0, 0]), before);
    expect(back.roomMap).toBeUndefined();
  });
});

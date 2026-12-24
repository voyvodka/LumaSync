import { describe, expect, it } from "vitest";

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { HUE_CHANNEL_HEIGHT_ORIGIN } from "@/shared/contracts/roomMap";

import {
  liveChannelIdSet,
  resolveChannelPlacement,
  seedChannelPlacements,
} from "../hueChannelSeeding";

/** Gapped on purpose: a contiguous fixture passes whether or not the code keeps
 *  the ordinal and the bridge id apart. */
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

const ZONE: HueZone = {
  id: "zone-1",
  name: "TV wall",
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 1,
  scaleY: 1,
  scaleZ: 0.5,
  channelIndices: [0],
};

describe("resolveChannelPlacement", () => {
  it("seeds an unseen channel from the bridge, stamped with the bridge's id", () => {
    const p = resolveChannelPlacement(CHANNELS[2]!, [], []);
    expect(p).toEqual({ channelIndex: 2, channelId: 5, x: 1, y: 0, z: 0, zOrigin: null });
  });

  it("seeds an unseen channel's height from the bridge when it reports one", () => {
    const p = resolveChannelPlacement({ ...CHANNELS[2]!, positionZ: 0.4 }, [], []);
    expect(p.z).toBe(0.4);
    expect(p.zOrigin).toBe(HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE);
  });

  it("keeps everything the stored record carries instead of rebuilding it", () => {
    const saved: HueChannelPlacement = {
      channelIndex: 0,
      x: 0.2,
      y: 0.3,
      z: 0,
      label: "Sofa lamp",
      locked: true,
    };
    const p = resolveChannelPlacement(CHANNELS[0]!, [saved], []);
    expect(p.label).toBe("Sofa lamp");
    expect(p.locked).toBe(true);
  });

  it("stamps the bridge id onto a record saved before ids existed", () => {
    const saved: HueChannelPlacement = { channelIndex: 1, x: 0, y: 0, z: 0 };
    expect(resolveChannelPlacement(CHANNELS[1]!, [saved], []).channelId).toBe(2);
  });

  it("reports a zone-bound channel where its zone puts it, not at its stale pair", () => {
    const bound: HueChannelPlacement = {
      channelIndex: 0,
      channelId: 0,
      x: -0.9,
      y: -0.9,
      z: 0,
      zoneId: "zone-1",
      zoneRelativePosition: { x: 1, y: 0, z: 1 },
    };
    const p = resolveChannelPlacement(CHANNELS[0]!, [bound], [ZONE]);
    expect(p.x).toBeCloseTo(1, 6);
    expect(p.y).toBeCloseTo(0, 6);
    // centerZ 0 + scaleZ 0.5 * relative 1 ⇒ 0.5
    expect(p.z).toBeCloseTo(0.5, 6);
  });
});

describe("seedChannelPlacements", () => {
  it("asks for a write when the store has never seen a channel", () => {
    expect(seedChannelPlacements(CHANNELS, [], []).needsWrite).toBe(true);
  });

  it("asks for a write when a stored record predates bridge ids", () => {
    const stored = CHANNELS.map((ch) => ({ channelIndex: ch.index, x: 0, y: 0, z: 0 }));
    expect(seedChannelPlacements(CHANNELS, stored, []).needsWrite).toBe(true);
  });

  it("stays quiet once every channel is stored with its own bridge id", () => {
    const stored = CHANNELS.map((ch) => ({
      channelIndex: ch.index,
      channelId: ch.channelId,
      x: ch.positionX,
      y: ch.positionY,
      z: 0,
    }));
    expect(seedChannelPlacements(CHANNELS, stored, []).needsWrite).toBe(false);
  });

  it("returns one record per live channel, in the bridge's order", () => {
    const { resolved } = seedChannelPlacements(CHANNELS, [], []);
    expect(resolved.map((p) => p.channelId)).toEqual([0, 2, 5]);
  });
});

describe("a light stored outside the room", () => {
  const outside: HueChannelPlacement = {
    channelIndex: 0,
    channelId: 0,
    x: 2.3,
    y: 0.4,
    z: 0.35,
    zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER,
    label: "Sofa lamp",
    locked: true,
  };

  it("takes the bridge's position and keeps its name, lock and height", () => {
    const { resolved, needsWrite } = seedChannelPlacements([CHANNELS[0]!], [outside], []);
    expect(resolved).toEqual([{ ...outside, x: -1, y: 0 }]);
    expect(needsWrite).toBe(true);
  });

  it("is settled by that one write", () => {
    const { resolved } = seedChannelPlacements([CHANNELS[0]!], [outside], []);
    expect(seedChannelPlacements([CHANNELS[0]!], resolved, []).needsWrite).toBe(false);
  });

  it("is not one bound to a zone, whose absolute pair is stale", () => {
    const bound = { ...outside, zoneId: "zone-1", zoneRelativePosition: { x: 0.5, y: 0, z: 0 } };
    const { resolved, needsWrite } = seedChannelPlacements([CHANNELS[0]!], [bound], [ZONE]);
    expect(resolved[0]!.x).toBeCloseTo(0.5, 6);
    expect(needsWrite).toBe(false);
  });
});

describe("legacy height adoption", () => {
  const withBridgeZ = (i: number, positionZ: number | null) => ({ ...CHANNELS[i]!, positionZ });
  const legacy = (overrides: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
    channelIndex: 0,
    channelId: 0,
    x: 0,
    y: 0,
    z: 0,
    ...overrides,
  });

  it("replaces a legacy placeholder 0 with the bridge's height and asks for a write", () => {
    const channels = [withBridgeZ(0, 0.7)];
    const { resolved, needsWrite } = seedChannelPlacements(channels, [legacy()], []);
    expect(resolved[0]!.z).toBe(0.7);
    expect(resolved[0]!.zOrigin).toBe(HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE);
    expect(needsWrite).toBe(true);
  });

  it("treats a legacy non-zero height as the user's, whatever the bridge says", () => {
    const channels = [withBridgeZ(0, 0.7)];
    const { resolved, needsWrite } = seedChannelPlacements(channels, [legacy({ z: -0.3 })], []);
    expect(resolved[0]!.z).toBe(-0.3);
    expect(resolved[0]!.zOrigin).toBe(HUE_CHANNEL_HEIGHT_ORIGIN.USER);
    expect(needsWrite).toBe(true);
  });

  it("leaves a legacy 0 unknown when the bridge reports no height either", () => {
    const { resolved, needsWrite } = seedChannelPlacements([withBridgeZ(0, null)], [legacy()], []);
    expect(resolved[0]!.z).toBe(0);
    expect(resolved[0]!.zOrigin ?? null).toBeNull();
    expect(needsWrite).toBe(false);
  });

  it("does not touch a zone-bound legacy record", () => {
    // Its height is the zone's; adopting the bridge's would detach it silently.
    const bound = legacy({ zoneId: "zone-1", zoneRelativePosition: { x: 0, y: 0, z: 0 } });
    const { resolved, needsWrite } = seedChannelPlacements([withBridgeZ(0, 0.7)], [bound], [ZONE]);
    expect(resolved[0]!.z).toBe(0);
    expect(resolved[0]!.zOrigin).toBeUndefined();
    expect(needsWrite).toBe(false);
  });

  it("never revisits a height whose origin is already known", () => {
    const stored = legacy({ z: 0, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER });
    const { resolved, needsWrite } = seedChannelPlacements([withBridgeZ(0, 0.7)], [stored], []);
    expect(resolved[0]!.z).toBe(0);
    expect(resolved[0]!.zOrigin).toBe(HUE_CHANNEL_HEIGHT_ORIGIN.USER);
    expect(needsWrite).toBe(false);
  });
});

describe("liveChannelIdSet", () => {
  it("collects the bridge ids, not our ordinals", () => {
    expect([...liveChannelIdSet(CHANNELS)].sort((a, b) => a - b)).toEqual([0, 2, 5]);
  });
});

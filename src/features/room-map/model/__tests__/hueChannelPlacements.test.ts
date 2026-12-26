import { describe, expect, it } from "vitest";

import { type HueChannelPlacement, type HueZone, hueChannelsForArea, resolveHueFixture, resolveHueLookAt } from "@/shared/contracts/roomMap";

// The case file `hue_config.rs` runs its own copy of this arithmetic over.
import fixture from "../../../../../src-tauri/src/commands/hue/fixtures/channel_placements.json";
import { isOutsideRoom, resolveHueChannelWorld, resolveHueChannelWorldZ } from "../hueChannelPosition";

interface Placement {
  channelId: number;
  positionX: number;
  positionY: number;
  positionZ?: number;
  fixture?: string;
  lookAt?: object;
}

interface Fixture {
  placements: { name: string; roomMap: RoomLights | null; areaId: string; expected: Placement[] | null }[];
  roomGeometry: { name: string; state: { roomMap?: RoomLights; lastHueAreaId?: string }; expected: { huePlacements: Placement[] } | null }[];
}

interface RoomLights {
  hueChannels: HueChannelPlacement[];
  zones: HueZone[];
}

const { placements, roomGeometry } = fixture as unknown as Fixture;
const cases = [
  ...placements,
  // With no TV or no area the stream is told nothing about where the lights stand.
  ...roomGeometry.flatMap(({ name, state, expected }) =>
    expected && state.lastHueAreaId ? [{ name, roomMap: state.roomMap ?? null, areaId: state.lastHueAreaId.trim(), expected: expected.huePlacements }] : [],
  ),
].flatMap(({ name, roomMap, areaId, expected }) => (roomMap ? [{ name, ...roomMap, areaId, expected: expected ?? [] }] : []));

describe("where a light stands, against the cases the Rust side is held to", () => {
  it("reads the whole file", () => {
    expect(cases.length).toBeGreaterThanOrEqual(14);
  });

  it.each(cases)("$name", ({ hueChannels, zones, areaId, expected }) => {
    // Rust leaves out a light with no bridge id; the editor still draws it, so it has no answer to compare.
    const addressed = hueChannelsForArea(hueChannels, areaId).filter((channel) => channel.channelId != null);
    const placed = addressed.filter((channel) => !isOutsideRoom(channel, zones));
    expect(placed.map((channel) => channel.channelId)).toEqual(expected.map(({ channelId }) => channelId));

    for (const [index, want] of expected.entries()) {
      const channel = placed[index]!;
      const world = resolveHueChannelWorld(channel, zones);
      expect(world.x).toBeCloseTo(want.positionX, 6);
      expect(world.y).toBeCloseTo(want.positionY, 6);
      expect(channel.zOrigin ? resolveHueChannelWorldZ(channel, zones) : undefined).toEqual(
        want.positionZ === undefined ? undefined : expect.closeTo(want.positionZ, 6),
      );
      expect(resolveHueFixture(channel)).toBe(want.fixture);
      expect(resolveHueLookAt(channel)).toEqual(want.lookAt);
    }

    // On purpose not the same: the stream leaves such a light to the bridge, the room draws it in the middle.
    for (const channel of addressed.filter((c) => !placed.includes(c))) {
      expect(resolveHueChannelWorld(channel, zones)).toEqual({ x: 0, y: 0 });
    }
  });
});

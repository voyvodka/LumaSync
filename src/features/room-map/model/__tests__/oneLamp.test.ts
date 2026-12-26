import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import cases from "../../../../../src-tauri/src/commands/hue/fixtures/one_lamp.json";
import { moveGroup } from "../groupMove";
import { resolveHueChannelWorld, resolveHueChannelWorldZ } from "../hueChannelPosition";
import { hueChannelObjectId } from "../objectId";

const AREA = "area-1";

/** The area `channels_tests.rs` streams and `save_load.rs` saves: a gradient strip, a bulb, a Signe, a tube in a
 *  zone and a lamp, as each stood and as it stood once moved. */
const roomOf = (at: number): RoomMapConfig =>
  ({ ...DEFAULT_ROOM_MAP, ...cases[0]!.roomMap, ...cases[at]!.roomMap }) as unknown as RoomMapConfig;
const stored = roomOf(0);

const lampOf = (channel: HueChannelPlacement) => channel.lightKey!.split(":")[0];

/** What the stream is given for each light: `to_channel_placements`. */
const placesOf = (room: RoomMapConfig) =>
  room.hueChannels.map((channel) => {
    const { x, y } = resolveHueChannelWorld(channel, room.zones);
    return [x, y, resolveHueChannelWorldZ(channel, room.zones)];
  });

function expectSent(room: RoomMapConfig, at: number) {
  placesOf(room).forEach((place, i) => {
    place.forEach((value, axis) => {
      expect(value, `${cases[at]!.name}, channel ${i}`).toBeCloseTo(cases[at]!.sent[i]![axis]!, 5);
    });
  });
}

describe("the places of one area's lights", () => {
  it.each(cases.map(({ name }, at) => ({ name, at })))("are what they were: $name", ({ at }) => {
    expectSent(roomOf(at), at);
  });

  it.each(cases.map((one, at) => ({ ...one, at })).filter(({ step }) => "dx" in step))("go by one step each: $name", ({ step, at }) => {
    const { lamp, dx = 0, dy = 0 } = step as { lamp: string; dx?: number; dy?: number };
    const ids = new Set(stored.hueChannels.filter((channel) => lampOf(channel) === lamp).map((channel) => hueChannelObjectId(channel.channelIndex)));
    expectSent({ ...stored, ...moveGroup(stored, ids, AREA, dx, dy) }, at);
  });
});

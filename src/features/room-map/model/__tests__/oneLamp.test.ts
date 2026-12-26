import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import cases from "../../../../../src-tauri/src/commands/hue/fixtures/one_lamp.json";
import { landCarried } from "../carryLanding";
import { moveGroup } from "../groupMove";
import { hueToPlanMetres, resolveHueChannelWorld, resolveHueChannelWorldZ } from "../hueChannelPosition";
import { inLamps, segmentsOf, shownNumber, withSegments } from "../hueLamps";
import { assignChannel } from "../hueZoneRules";
import { hueChannelObjectId } from "../objectId";
import { type RoomObjectContext, ROOM_OBJECT_KINDS } from "../roomObjectKinds";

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

const ctx: RoomObjectContext = { hueAreaId: AREA };

/** An edit made on the lamps, as the document lays it over the stored room. */
function edited(room: RoomMapConfig, edit: (shown: RoomMapConfig) => Partial<RoomMapConfig> | null): RoomMapConfig {
  return { ...room, ...withSegments(room, edit(inLamps(room)) ?? {}) };
}
const lampIn = (room: RoomMapConfig, lamp: string) => inLamps(room).hueChannels.find((channel) => lampOf(channel) === lamp)!;
const idOf = (lamp: string) => hueChannelObjectId(lampIn(stored, lamp).channelIndex);
const refOf = (lamp: string) => ({ kind: "hue", channelIndex: lampIn(stored, lamp).channelIndex }) as const;
const middle = (room: RoomMapConfig, lamp: string) => hueToPlanMetres(resolveHueChannelWorld(lampIn(room, lamp), room.zones), 5, 4);
/** Each zone's place from the lamp's first, in metres. */
const shapeOf = (room: RoomMapConfig, lamp: string) => {
  const spots = room.hueChannels
    .filter((channel) => lampOf(channel) === lamp)
    .map((channel) => ({ ...hueToPlanMetres(resolveHueChannelWorld(channel, room.zones), room.dimensions.widthMeters, room.dimensions.depthMeters), z: ((resolveHueChannelWorldZ(channel, room.zones) + 1) / 2) * room.dimensions.heightMeters }));
  return spots.flatMap((spot) => [spot.x - spots[0]!.x, spot.y - spots[0]!.y, spot.z - spots[0]!.z]);
};
const expectClose = (is: readonly number[], want: readonly number[]) => {
  expect(is.length).toBe(want.length);
  is.forEach((value, i) => {
    expect(value).toBeCloseTo(want[i]!, 5);
  });
};
const unmoved = (room: RoomMapConfig, lamp: string) => {
  room.hueChannels.forEach((channel, i) => {
    if (lampOf(channel) !== lamp) expect(channel).toBe(stored.hueChannels[i]);
  });
};

describe("a lamp of several zones in the room", () => {
  it("is one light, under its first zone's number, in the middle of them all", () => {
    const shown = inLamps(stored);
    expect(shown.hueChannels.map((channel) => [lampOf(channel), channel.channelIndex])).toEqual([["strip", 0], ["bulb", 5], ["signe", 6], ["tube", 9], ["lamp", 12]]);
    expectClose([middle(stored, "strip").x, middle(stored, "strip").y], [2.5, 0.08]);
    expect(resolveHueChannelWorldZ(lampIn(stored, "signe"), stored.zones)).toBeCloseTo(-0.35);
    expect(shownNumber(shown.hueChannels, 3)).toBe(0);
    expect(shownNumber(shown.hueChannels, 12)).toBe(12);
    expect(inLamps(stored)).toBe(shown);
  });

  it("has one look, written to every zone of it", () => {
    const looking = (room: RoomMapConfig, lookAt: HueChannelPlacement["lookAt"]) =>
      edited(room, (shown) => ({ hueChannels: shown.hueChannels.map((channel) => (lampOf(channel) === "strip" ? { ...channel, lookAt } : channel)) }));
    const set = looking(stored, { dx: 0.2, dy: -0.1 });
    expect(set.hueChannels.filter((channel) => channel.lookAt).map(lampOf)).toEqual(Array(5).fill("strip"));
    expect(lampIn(set, "strip").lookAt).toEqual({ dx: 0.2, dy: -0.1 });
    unmoved(set, "strip");
    // The same said again changes nothing.
    expect(looking(set, { dx: 0.2, dy: -0.1 }).hueChannels).toBe(set.hueChannels);
    expect(looking(set, null).hueChannels.every((channel) => channel.lookAt == null)).toBe(true);
  });

  // The stream reads the same places as when each channel was picked and taken along by hand.
  it.each(cases.map((one, at) => ({ ...one, at })).filter(({ step }) => "dx" in step))("sends every zone where picking them all did: $name", ({ step, at }) => {
    const { lamp, dx = 0, dy = 0 } = step as { lamp: string; dx?: number; dy?: number };
    const room = edited(stored, (shown) => moveGroup(shown, new Set([idOf(lamp)]), AREA, dx, dy));
    expectSent(room, at);
    unmoved(room, lamp);
  });

  it("stops whole at a wall, carried or put there by a number", () => {
    for (const edit of [
      (shown: RoomMapConfig) => landCarried(shown, idOf("strip"), 4.9, 2, 0, ctx),
      (shown: RoomMapConfig) => ROOM_OBJECT_KINDS.hue.moveTo(shown, refOf("strip"), 1, 0, ctx),
    ]) {
      const room = edited(stored, edit);
      expectClose(shapeOf(room, "strip"), shapeOf(stored, "strip"));
      expect(Math.max(...room.hueChannels.map((channel) => channel.x))).toBeCloseTo(1);
      expect(middle(room, "strip").y).toBeCloseTo(2);
      unmoved(room, "strip");
    }
  });

  it("joins a zone of the room and leaves it whole, where it stood", () => {
    const out = edited(stored, (shown) => {
      const done = assignChannel(shown, { channelIndex: 9, areaId: AREA, zoneId: null });
      return done.ok ? done.patch : null;
    });
    expect(out.zones[0]!.channelIndices).toEqual([]);
    expect(out.hueChannels.some((channel) => channel.zoneId || channel.zoneRelativePosition)).toBe(false);
    expectSent(out, 0);
    const back = edited(out, (shown) => {
      const done = assignChannel(shown, { channelIndex: 9, areaId: AREA, zoneId: "zone-left" });
      return done.ok ? done.patch : null;
    });
    expect(back.zones[0]!.channelIndices).toEqual([9, 10, 11]);
    expect(back.hueChannels.filter((channel) => channel.zoneId === "zone-left").map((channel) => channel.channelIndex)).toEqual([9, 10, 11]);
    expectSent(back, 0);
  });

  it("goes with its zone, which moves no record of its own", () => {
    const room = edited(stored, (shown) => ({ zones: shown.zones.map((zone) => ({ ...zone, centerY: 0.1 })) }));
    expect(room.hueChannels).toBe(stored.hueChannels);
    expectClose(shapeOf(room, "tube"), shapeOf(stored, "tube"));
  });

  it("stays one when the bridge gives its zones other numbers", () => {
    const renumbered = { ...stored, hueChannels: stored.hueChannels.map((channel) => ({ ...channel, channelIndex: 12 - channel.channelIndex, channelId: 12 - channel.channelIndex })) };
    const strip = lampIn(renumbered, "strip");
    expect(strip.channelIndex).toBe(12);
    expect(segmentsOf(strip, renumbered).map((channel) => channel.lightKey)).toEqual(["strip:0", "strip:1", "strip:2", "strip:3", "strip:4"]);
  });
});


import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type HueChannelPlacement, type RoomMapConfig } from "@/shared/contracts/roomMap";

import cases from "../../../../../src-tauri/src/commands/hue/fixtures/one_lamp.json";
import { landCarried } from "../carryLanding";
import { moveGroup } from "../groupMove";
import { turnGroup } from "../groupTurn";
import { hueToPlanMetres, resolveHueChannelWorld, resolveHueChannelWorldZ, setHueChannelWorldZ } from "../hueChannelPosition";
import { channelStops, everySegment, inLamps, lampAngle, lampZRange, runOf, segmentSpots, segmentsOf, shownNumber, withSegments } from "../hueLamps";
import { assignChannel } from "../hueZoneRules";
import { hueChannelObjectId } from "../objectId";
import { type RoomObjectContext, ROOM_OBJECT_KINDS } from "../roomObjectKinds";
import { resizeRoom } from "../roomResize";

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

  it("leaves a room without one as it is", () => {
    const plain = { ...stored, hueChannels: stored.hueChannels.filter((channel) => ["bulb", "lamp"].includes(lampOf(channel)!)) };
    expect(inLamps(plain)).toBe(plain);
    const patch = { hueChannels: [...plain.hueChannels] };
    expect(withSegments(plain, patch)).toBe(patch);
  });

  it("stands apart from a channel two lamps share, one with no key and one of another area", () => {
    const [first, second] = stored.hueChannels;
    const own = [first!, { ...second!, lightKey: "strip:1+other:0" }, { ...second!, channelIndex: 2, lightKey: undefined }, { ...second!, channelIndex: 3, lightKey: "" }, { ...second!, channelIndex: 1, entertainmentAreaId: "area-2" }];
    const room = { ...stored, hueChannels: own };
    expect(inLamps(room)).toBe(room);
  });

  it("changes nothing that is stored when nothing is done to it", () => {
    const before = JSON.stringify(stored);
    expect(withSegments(stored, { hueChannels: inLamps(stored).hueChannels }).hueChannels).toBe(stored.hueChannels);
    expect(withSegments(stored, { hueChannels: [...inLamps(stored).hueChannels] }).hueChannels).toBe(stored.hueChannels);
    expect(JSON.stringify(edited(stored, () => ({ furniture: [] })).hueChannels)).toBe(JSON.stringify(stored.hueChannels));
    expect(JSON.stringify(stored)).toBe(before);
    expect(everySegment(inLamps(stored))).toEqual(stored.hueChannels);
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

  it("is written with nothing in it but what its channels had", () => {
    expect(JSON.stringify(inLamps(stored))).not.toContain("list");
    const keys = new Set(edited(stored, (shown) => moveGroup(shown, new Set([idOf("tube")]), AREA, 0.1, 0.1)).hueChannels.flatMap((channel) => Reflect.ownKeys(channel)));
    expect(keys).toEqual(new Set(stored.hueChannels.flatMap((channel) => Reflect.ownKeys(channel))));
  });

  // The stream reads the same places as when each channel was picked and taken along by hand.
  it.each(cases.map((one, at) => ({ ...one, at })).filter(({ step }) => "dx" in step))("sends every zone where picking them all did: $name", ({ step, at }) => {
    const { lamp, dx = 0, dy = 0 } = step as { lamp: string; dx?: number; dy?: number };
    const room = edited(stored, (shown) => moveGroup(shown, new Set([idOf(lamp)]), AREA, dx, dy));
    expectSent(room, at);
    unmoved(room, lamp);
  });

  it("sends every zone higher by the same when it is raised", () => {
    const at = cases.findIndex(({ step }) => "rise" in step);
    const room = edited(stored, (shown) => ({
      hueChannels: shown.hueChannels.map((channel) => (lampOf(channel) === "tube" ? setHueChannelWorldZ(channel, shown.zones, resolveHueChannelWorldZ(channel, shown.zones) + 0.2) : channel)),
    }));
    expectSent(room, at);
    expect(room.hueChannels.filter((channel) => lampOf(channel) === "tube").every((channel) => channel.zOrigin === "user")).toBe(true);
    expect(room.hueChannels.filter((channel) => lampOf(channel) !== "tube").every((channel) => channel.zOrigin === "bridge")).toBe(true);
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

  it("stops whole at the floor and at the ceiling", () => {
    for (const to of [1, -1]) {
      const room = edited(stored, (shown) => ({ hueChannels: shown.hueChannels.map((channel) => (lampOf(channel) === "signe" ? setHueChannelWorldZ(channel, shown.zones, to) : channel)) }));
      expectClose(shapeOf(room, "signe"), shapeOf(stored, "signe"));
      const heights = room.hueChannels.filter((channel) => lampOf(channel) === "signe").map((channel) => channel.z);
      expect(to > 0 ? Math.max(...heights) : Math.min(...heights)).toBeCloseTo(to);
    }
  });

  it("goes round its middle when it is turned, alone or in a group", () => {
    const alone = edited(edited(stored, (shown) => landCarried(shown, idOf("strip"), 2.5, 2, 0, ctx)), (shown) => ROOM_OBJECT_KINDS.hue.rotateBy(shown, refOf("strip"), 90, ctx));
    expectClose([middle(alone, "strip").x, middle(alone, "strip").y, lampAngle(lampIn(alone, "strip"), alone)!], [2.5, 2, 90]);
    expectClose(shapeOf(alone, "strip"), [0, 0, 0, 0, 0.5, 0, 0, 1, 0, 0, 1.5, 0, 0, 2, 0]);

    const middled = edited(stored, (shown) => landCarried(shown, idOf("strip"), 2.5, 2, 0, ctx));
    const both = new Set([idOf("strip"), idOf("bulb")]);
    const group = edited(middled, (shown) => turnGroup(shown, both, both, AREA, 30));
    expect(lampAngle(lampIn(group, "strip"), group)).toBeCloseTo(30);
    expect(runOf(segmentSpots(lampIn(group, "strip"), inLamps(group)))!.length).toBeCloseTo(2);
    unmoved({ ...group, hueChannels: group.hueChannels.map((channel, i) => (lampOf(channel) === "bulb" ? stored.hueChannels[i]! : channel)) }, "strip");
  });

  it("comes in from the wall as one when it is turned beside it", () => {
    const room = edited(stored, (shown) => ROOM_OBJECT_KINDS.hue.rotateBy(shown, refOf("strip"), 90, ctx));
    const depths = room.hueChannels.filter((channel) => lampOf(channel) === "strip").map((channel) => channel.y);
    expect(Math.max(...depths)).toBeCloseTo(1);
    expect(Math.max(...depths) - Math.min(...depths)).toBeCloseTo(1);
  });

  it("does not turn where it stands on a spot", () => {
    expect(lampAngle(lampIn(stored, "signe"), stored)).toBeNull();
    expect(edited(stored, (shown) => ROOM_OBJECT_KINDS.hue.rotateBy(shown, refOf("signe"), 90, ctx)).hueChannels).toBe(stored.hueChannels);
  });

  it("takes a name, a lock, a look and a facing for all its zones", () => {
    const room = edited(stored, (shown) => ({
      hueChannels: shown.hueChannels.map((channel) => (lampOf(channel) === "signe" ? { ...channel, label: "Köşe", locked: true, fixture: "signe", facing: 90 } : channel)),
    }));
    for (const channel of room.hueChannels.filter((one) => lampOf(one) === "signe")) expect(channel).toMatchObject({ label: "Köşe", locked: true, fixture: "signe", facing: 90 });
    const back = edited(room, (shown) => ({
      hueChannels: shown.hueChannels.map((channel) => (lampOf(channel) === "signe" ? { ...channel, label: "", locked: false, fixture: undefined, facing: undefined } : channel)),
    }));
    expect(back.hueChannels.map((channel) => [channel.x, channel.y, channel.z])).toEqual(stored.hueChannels.map((channel) => [channel.x, channel.y, channel.z]));
    expect(back.hueChannels.some((channel) => "facing" in channel || "fixture" in channel || channel.locked)).toBe(false);
  });

  it("is locked while one of its zones is, and unlocked whole", () => {
    const room = { ...stored, hueChannels: stored.hueChannels.map((channel) => (channel.lightKey === "strip:3" ? { ...channel, locked: true } : channel)) };
    expect(ROOM_OBJECT_KINDS.hue.isLocked(inLamps(room), refOf("strip"), ctx)).toBe(true);
    const open = edited(room, (shown) => ROOM_OBJECT_KINDS.hue.toggleLock(shown, refOf("strip"), shown.hueChannels));
    expect(open.hueChannels.some((channel) => channel.locked)).toBe(false);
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

  it("stands in a zone too short for it with its middle in the zone's", () => {
    const small = { ...stored.zones[0]!, id: "small", centerX: 0, centerY: 0.9, scaleX: 0.1, scaleY: 0.1, channelIndices: [] };
    const room = edited({ ...stored, zones: [...stored.zones, small] }, (shown) => {
      const done = assignChannel(shown, { channelIndex: 0, areaId: AREA, zoneId: "small" });
      return done.ok ? done.patch : null;
    });
    expect(room.zones[1]!.channelIndices).toEqual([0, 1, 2, 3, 4]);
    expectClose(shapeOf(room, "strip"), shapeOf(stored, "strip"));
  });

  it("goes with its zone, which moves no record of its own", () => {
    const room = edited(stored, (shown) => ({ zones: shown.zones.map((zone) => ({ ...zone, centerY: 0.1 })) }));
    expect(room.hueChannels).toBe(stored.hueChannels);
    expectClose(shapeOf(room, "tube"), shapeOf(stored, "tube"));
  });

  it("keeps its length when the room is made another size and it goes with a wall", () => {
    const wide = (from: RoomMapConfig, base: RoomMapConfig, widthMeters: number) =>
      ({ ...from, ...withSegments(from, resizeRoom(inLamps(base), { ...base.dimensions, widthMeters }, 100)) }) as RoomMapConfig;
    const six = wide(stored, stored, 6);
    // Typed again, each size is worked out from the first room.
    const again = wide(six, stored, 5);
    placesOf(again).forEach((place, i) => {
      expectClose(place, placesOf(stored)[i]!);
    });
    expectClose(shapeOf(six, "signe"), shapeOf(stored, "signe"));
  });

  it("stays one when the bridge gives its zones other numbers", () => {
    const renumbered = { ...stored, hueChannels: stored.hueChannels.map((channel) => ({ ...channel, channelIndex: 12 - channel.channelIndex, channelId: 12 - channel.channelIndex })) };
    const strip = lampIn(renumbered, "strip");
    expect(strip.channelIndex).toBe(12);
    expect(segmentsOf(strip, renumbered).map((channel) => channel.lightKey)).toEqual(["strip:0", "strip:1", "strip:2", "strip:3", "strip:4"]);
  });
});

describe("a lamp whose zones were taken apart by hand", () => {
  const apart: RoomMapConfig = { ...stored, hueChannels: stored.hueChannels.map((channel) => (channel.lightKey === "strip:4" ? { ...channel, x: -0.8, y: -0.8 } : channel)) };

  it("keeps every zone where it was put, and says so by its run", () => {
    expect(everySegment(inLamps(apart))).toEqual(apart.hueChannels);
    expect(runOf(segmentSpots(lampIn(apart, "strip"), apart))!.off).toBeGreaterThan(0.3);
    expect(runOf(segmentSpots(lampIn(stored, "strip"), stored))!.off).toBeCloseTo(0);
  });

  it("says so too where they lead back to where they began", () => {
    const [a, b] = [{ x: 1, y: 1 }, { x: 3, y: 2 }];
    expect(runOf([a, b, a])).toMatchObject({ along: { x: 1, y: 0 }, length: 0 });
    expect(runOf([a, b, a])!.off).toBeGreaterThan(1);
    expect(runOf([a, a, a])).toBeNull();
  });

  it("moves them all by the same, so they stay as far apart", () => {
    const room = edited(apart, (shown) => moveGroup(shown, new Set([idOf("strip")]), AREA, 0.2, 0.1));
    expectClose(shapeOf(room, "strip"), shapeOf(apart, "strip"));
    expect(middle(room, "strip").x - middle(apart, "strip").x).toBeCloseTo(0.2);
  });

  it("moves one that stands in a zone of the room and out of it as they are", () => {
    const mixed: RoomMapConfig = { ...stored, hueChannels: stored.hueChannels.map((channel): HueChannelPlacement => {
      if (channel.lightKey !== "tube:2") return channel;
      const { zoneId: _zone, zoneRelativePosition: _rel, ...rest } = channel;
      return rest;
    }) };
    expect(lampIn(mixed, "tube").zoneId).toBeUndefined();
    const room = edited(mixed, (shown) => moveGroup(shown, new Set([idOf("tube")]), AREA, 0.1, 0.1));
    expectClose(shapeOf(room, "tube"), shapeOf(stored, "tube"));
    expect(room.hueChannels.map((channel) => channel.zoneId ?? null)).toEqual(mixed.hueChannels.map((channel) => channel.zoneId ?? null));
  });
});

describe("a lamp shown in a room other than the one it was read in", () => {
  const cube = stored.zones[0]!;
  const sentIn = (room: RoomMapConfig, lamp: string) => segmentsOf(lampIn(stored, lamp), room).map((one) => {
    const { x, y } = resolveHueChannelWorld(one, room.zones);
    return [x, y, resolveHueChannelWorldZ(one, room.zones)];
  });
  const before = placesOf(stored).slice(9, 12);

  // Its middle is where it was, and was all that was looked at.
  it("keeps every zone where it stood in a cube of another size", () => {
    expectClose(sentIn({ ...stored, zones: [{ ...cube, scaleY: 0.3 }] }, "tube").flat(), before.flat());
  });

  it("goes with a cube that was carried, each zone as far as the cube", () => {
    expectClose(sentIn({ ...stored, zones: [{ ...cube, centerY: 0.1 }] }, "tube").flat(), before.flatMap(([x, y, z]) => [x!, y! + 0.1, z!]));
  });

  it("keeps them there without their cube, and names it no more", () => {
    const room = { ...stored, zones: [] };
    expectClose(sentIn(room, "tube").flat(), before.flat());
    expect(segmentsOf(lampIn(stored, "tube"), room).some((one) => one.zoneId || one.zoneRelativePosition)).toBe(false);
  });
});

describe("channelStops", () => {
  it("gives each channel its own place in the list, whatever comes between those of a lamp", () => {
    const keys = ["tube:1", "bulb:0", "tube:0", "signe:0", "tube:2", "signe:1"];
    const hueChannels = keys.map((lightKey, i): HueChannelPlacement => ({ channelIndex: i, channelId: i, lightKey, x: 0, y: 0, z: 0 }));
    const { hueChannels: shown } = inLamps({ ...DEFAULT_ROOM_MAP, hueChannels });
    expect(shown.map((light, i) => [lampOf(light), channelStops(shown)[i]])).toEqual([["tube", [2, 0, 4]], ["bulb", [1]], ["signe", [3, 5]]]);
    // One area's alone, as the room shows them.
    expect(channelStops(shown.slice(1))).toEqual([[0], [1, 2]]);
  });
});

describe("lampZRange", () => {
  const signe = (lo: number, hi: number, centerZ: number, scaleZ: number) => {
    const cube = { ...stored.zones[0]!, centerZ, scaleZ };
    const hueChannels = [lo, (lo + hi) / 2, hi].map((z, i): HueChannelPlacement => ({ channelIndex: i, lightKey: `signe:${i}`, x: 0, y: 0, z, zOrigin: "user", zoneId: cube.id, zoneRelativePosition: { x: 0, y: 0, z: (z - centerZ) / scaleZ } }));
    const room = inLamps({ ...stored, zones: [cube], hueChannels });
    return lampZRange(room.hueChannels[0]!, room.zones, room);
  };

  it("ends where the first of its zones meets its cube", () => {
    expect(signe(-0.2, 0.2, 0, 0.5)).toMatchObject({ min: expect.closeTo(-0.3), max: expect.closeTo(0.3) });
  });

  // The only height it can have was not the one its card said.
  it("is the one height of a lamp longer than its cube: its middle in the cube's, and in from the floor", () => {
    expect(signe(-0.4, 0.8, 0.2, 0.4)).toMatchObject({ min: expect.closeTo(0.2), max: expect.closeTo(0.2) });
    expect(signe(-1, 0.4, -0.7, 0.3)).toMatchObject({ min: expect.closeTo(-0.3), max: expect.closeTo(-0.3) });
  });
});

describe("a lamp longer than the room is wide the other way", () => {
  // Turned there it stood past the walls, where a place is none, and was read in the middle of the room, all of it.
  const across = [-0.9, -0.3, 0.3, 0.9].map((x, i): HueChannelPlacement => ({ channelIndex: i, lightKey: `strip:${i}`, x, y: 0.8, z: 0 }));
  const narrow = inLamps({ ...DEFAULT_ROOM_MAP, dimensions: { widthMeters: 6, depthMeters: 3, heightMeters: 2.5 }, hueChannels: across });

  it("is not turned, by itself or in a group", () => {
    const turned = ROOM_OBJECT_KINDS.hue.rotateBy!(narrow, { kind: "hue", channelIndex: 0 }, 90)!;
    expect(withSegments({ ...narrow, hueChannels: across }, turned).hueChannels).toEqual(across);
    const only = new Set([hueChannelObjectId(0)]);
    expect(turnGroup(narrow, only, only, null, 90)).toBeNull();
  });

  it("is turned as far as it fits", () => {
    const turned = ROOM_OBJECT_KINDS.hue.rotateBy!(narrow, { kind: "hue", channelIndex: 0 }, 30)!.hueChannels![0]!;
    expect(lampAngle(turned, narrow)).toBeCloseTo(30);
  });
});

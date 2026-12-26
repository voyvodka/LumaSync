import { describe, expect, it } from "vitest";

import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";

import {
  addZone,
  assignChannel,
  deleteZone,
  HUE_AREA_CHANNEL_LIMIT,
  HUE_ZONE_REFUSAL,
  updateZone,
  type HueZoneEdit,
  type HueZonePatch,
} from "../hueZoneRules";

const zone = (id: string, patch: Partial<HueZone> = {}): HueZone => ({
  id,
  name: `Zone ${id}`,
  entertainmentAreaId: "area-1",
  centerX: 0,
  centerY: 0,
  centerZ: 0,
  scaleX: 0.5,
  scaleY: 0.5,
  scaleZ: 0.5,
  channelIndices: [],
  ...patch,
});

const light = (channelIndex: number, patch: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({
  channelIndex,
  x: 0,
  y: 0,
  z: 0,
  entertainmentAreaId: "area-1",
  ...patch,
});

const room = (zones: HueZone[] = [], hueChannels: HueChannelPlacement[] = []) => ({ zones, hueChannels, dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 } });

const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

function applied(edit: HueZoneEdit): HueZonePatch {
  if (!edit.ok) throw new Error(`refused: ${edit.refusal}`);
  return edit.patch;
}

function refusal(edit: HueZoneEdit) {
  return edit.ok ? null : edit.refusal;
}

describe("addZone", () => {
  it("puts the zone at the end of the list", () => {
    expect(applied(addZone(room([zone("a")]), zone("b"))).zones.map((z) => z.id)).toEqual(["a", "b"]);
  });

  it("refuses more channels than an area carries", () => {
    const full = zone("a", { channelIndices: upTo(HUE_AREA_CHANNEL_LIMIT) });
    const over = zone("a", { channelIndices: upTo(HUE_AREA_CHANNEL_LIMIT + 1) });
    expect(refusal(addZone(room(), full))).toBeNull();
    expect(refusal(addZone(room(), over))).toBe(HUE_ZONE_REFUSAL.LIMIT_REACHED);
  });

  it.each<[string, Partial<HueZone>]>([
    ["as large as the room", { scaleX: 1, scaleY: 1, scaleZ: 1 }],
    ["a cube in metres, whose scales differ per side", { scaleX: 0.4, scaleY: 0.5, scaleZ: 0.4 }],
    ["as tall as the room", { scaleX: 0.4, scaleY: 0.4, scaleZ: 1 }],
    ["against the wall, a rounding error past it", { centerX: 0.7 + 1e-9, scaleX: 0.3 }],
    ["at the floor of the size band", { scaleX: 0.05, scaleY: 0.05, scaleZ: 0.05 }],
  ])("takes a zone %s", (_name, shape) => {
    expect(refusal(addZone(room(), zone("a", shape)))).toBeNull();
  });
});

describe("updateZone", () => {
  it("replaces the zone and leaves the others", () => {
    const { zones } = applied(updateZone(room([zone("a"), zone("b")]), "b", (z) => ({ ...z, name: "Sofa" })));
    expect(zones.map((z) => z.name)).toEqual(["Zone a", "Sofa"]);
  });
});

describe("deleteZone", () => {
  // A dropped light would stop being addressable; it falls back to its own place.
  it("keeps its lights, each where the zone had it, with everything else about them", () => {
    const a = zone("a", { centerX: 0.5, scaleX: 0.3, channelIndices: [3] });
    const bound = light(3, {
      x: -0.9,
      zoneId: "a",
      zoneRelativePosition: { x: 1, y: 0, z: 0 },
      facing: 270,
      fixture: "playBar",
    });
    const patch = applied(deleteZone(room([a, zone("b")], [bound, light(4)]), "a"));
    expect(patch.zones.map((z) => z.id)).toEqual(["b"]);
    expect(patch.hueChannels).toHaveLength(2);
    const freed = patch.hueChannels![0]!;
    expect(freed).toMatchObject({ channelIndex: 3, facing: 270, fixture: "playBar" });
    expect(freed.x).toBeCloseTo(0.8);
    expect(freed).not.toHaveProperty("zoneId");
    expect(freed).not.toHaveProperty("zoneRelativePosition");
  });
});

describe("assignChannel", () => {
  const into = (zoneId: string | null, channelIndex = 0) => ({ channelIndex, areaId: "area-1", zoneId });

  it("writes the light and the zone's list together", () => {
    const patch = applied(assignChannel(room([zone("a")], [light(4, { x: 0.25, y: -0.25 })]), into("a", 4)));
    expect(patch.zones[0]!.channelIndices).toEqual([4]);
    expect(patch.hueChannels![0]).toMatchObject({ zoneId: "a", zoneRelativePosition: { x: 0.5, y: -0.5, z: 0 } });
  });

  it("takes it out of the zone it was in", () => {
    const from = zone("a", { channelIndices: [0, 1] });
    const bound = light(0, { zoneId: "a", zoneRelativePosition: { x: 0, y: 0, z: 0 } });
    const moved = applied(assignChannel(room([from, zone("b")], [bound]), into("b")));
    expect(moved.zones.map((z) => z.channelIndices)).toEqual([[1], [0]]);

    const out = applied(assignChannel(room([from], [bound]), into(null)));
    expect(out.zones[0]!.channelIndices).toEqual([1]);
    expect(out.hueChannels![0]).not.toHaveProperty("zoneId");
  });

  it("refuses a zone that is not there, one of another area, and one that is full", () => {
    const other = zone("b", { entertainmentAreaId: "area-2" });
    const full = zone("c", { channelIndices: upTo(HUE_AREA_CHANNEL_LIMIT).map((i) => i + 20) });
    const map = room([zone("a"), other, full], [light(0)]);
    expect(refusal(assignChannel(map, into("gone")))).toBe(HUE_ZONE_REFUSAL.NOT_FOUND);
    expect(refusal(assignChannel(map, into("b")))).toBe(HUE_ZONE_REFUSAL.CHANNEL_NOT_IN_AREA);
    expect(refusal(assignChannel(map, into("c")))).toBe(HUE_ZONE_REFUSAL.LIMIT_REACHED);
  });

  // `channelIndex` is unique inside one area only.
  it("leaves the same index in another area bound", () => {
    const mine = zone("a");
    const theirs = zone("b", { entertainmentAreaId: "area-2", channelIndices: [0] });
    const other = light(0, { entertainmentAreaId: "area-2", zoneId: "b", zoneRelativePosition: { x: 0, y: 0, z: 0 } });
    const joined = applied(assignChannel(room([mine, theirs], [other, light(0)]), into("a")));
    expect(joined.zones.map((z) => z.channelIndices)).toEqual([[0], [0]]);
    expect(joined.hueChannels![0]).toEqual(other);

    const freed = applied(assignChannel({ ...room(), zones: joined.zones, hueChannels: joined.hueChannels! }, into(null)));
    expect(freed.zones.map((z) => z.channelIndices)).toEqual([[], [0]]);
    expect(freed.hueChannels![0]).toEqual(other);
  });
});


import { describe, expect, it } from "vitest";

import { ridersOf } from "@/features/room-view/model/riders";
import { DEFAULT_ROOM_MAP, type RoomMapConfig, stripPoints, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { landCarried, landCarriedWith, placedAt, turnedBy } from "../carryLanding";
import { furnitureEdited } from "../deskEdit";
import { furnitureObjectId } from "../objectId";
import { stripAround } from "../stripAround";

const ctx = { hueAreaId: null };
const base: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  dimensions: { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 },
  tvAnchor: { x: 2, y: 0, width: 1.2, height: 0.1 },
  furniture: [{ id: "sofa", type: "sofa", x: 1, y: 2, width: 2, height: 0.9 }],
  usbStrips: [{ stripId: "s1", startX: 1, startY: 1, endX: 3, endY: 1, ledCount: 60 }],
  hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0 }],
};

describe("landCarried", () => {
  it("puts the TV down with its middle where it was let go, inside the walls", () => {
    expect(landCarried(base, "tv", 1, 2, 0, ctx)?.tvAnchor).toMatchObject({ x: 0.4, y: 1.95 });
    expect(landCarried(base, "tv", 9, 2, 0, ctx)?.tvAnchor?.x).toBeCloseTo(3.8);
  });

  it("puts a house light down at the plan point, and raises it by the rise from where it was drawn", () => {
    const lit = { ...base, structures: [{ id: "lamp", kind: "light" as const, x: 1, y: 1, fixture: "ceiling" as const }] };
    expect(landCarried(lit, "decor-lamp", 2, 3, 0, ctx)?.structures?.[0]).toMatchObject({ x: 2, y: 3 });
    // A ceiling light hangs at 2.5 m; let go 0.5 m lower, it is stored 0.5 m below the ceiling.
    expect(landCarried(lit, "decor-lamp", 2, 3, 0, ctx, { rise: -0.5, centreY: 1.9 })?.structures?.[0]).toMatchObject({ x: 2, y: 3, dropMeters: 0.5 });
    expect(landCarried({ ...lit, structures: [{ ...lit.structures[0]!, locked: true }] }, "decor-lamp", 2, 3, 0, ctx)).toBeNull();
  });

  it("hangs a picture on the wall nearest where it was let go, and at the height ⇧ left it, under the walls' top", () => {
    const hung = { ...base, structures: [{ id: "p", kind: "picture" as const, x: 1, y: 0, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 }] };
    expect(landCarried(hung, "picture-p", 4.7, 2, 90, ctx)?.structures?.[0]).toMatchObject({ x: 5, y: 2, bottomMeters: 1.2 });
    expect(landCarried(hung, "picture-p", 1, 0.02, 0, ctx, { rise: -0.4, centreY: 1.1 })?.structures?.[0]).toMatchObject({ x: 1, y: 0, bottomMeters: 0.8 });
    expect(landCarried(hung, "picture-p", 1, 0.02, 0, ctx, { rise: 2, centreY: 3 })?.structures?.[0]).toMatchObject({ bottomMeters: 1.45 });
    expect(landCarried({ ...hung, structures: [{ ...hung.structures[0]!, locked: true }] }, "picture-p", 4.7, 2, 0, ctx)).toBeNull();
  });

  it("puts a Hue light down at the plan point in the bridge's cube", () => {
    const ch = landCarried(base, "hue-0", 0, 0, 0, ctx)?.hueChannels?.[0];
    // The room's top-left corner is the cube's left wall and TV wall.
    expect(ch).toMatchObject({ x: -1, y: 1 });
  });

  it("raises the TV's centre to where ⇧ let it go, inside the room's height", () => {
    expect(landCarried(base, "tv", 1, 2, 0, ctx, { rise: 0.3, centreY: 1.312 })?.tvAnchor).toMatchObject({ x: 0.4, mountHeightMeters: 1.31 });
    expect(landCarried(base, "tv", 1, 2, 0, ctx, { rise: 3, centreY: 4 })?.tvAnchor?.mountHeightMeters).toBe(2.5);
    expect(landCarried(base, "tv", 1, 2, 0, ctx)?.tvAnchor?.mountHeightMeters).toBeUndefined();
  });

  it("raises a Hue light from the height it was drawn at, the TV's while its own is unknown", () => {
    const unknown = landCarried(base, "hue-0", 0, 0, 0, ctx, { rise: 0.5, centreY: 0 })?.hueChannels?.[0];
    // Drawn at the default mount, 40% of 2.5 m: 1.5 m is z 0.2.
    expect(unknown?.z).toBeCloseTo(0.2);
    expect(unknown?.zOrigin).toBe("user");
    const known = { ...base, hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "bridge" as const }] };
    expect(landCarried(known, "hue-0", 0, 0, 0, ctx, { rise: -0.5, centreY: 0 })?.hueChannels?.[0]?.z).toBeCloseTo(-0.4);
    expect(landCarried(known, "hue-0", 0, 0, 0, ctx, { rise: 9, centreY: 0 })?.hueChannels?.[0]?.z).toBe(1);
  });

  it("raises the viewed area's light alone, not another area's of the same number", () => {
    const two = {
      ...base,
      hueChannels: [
        { channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "bridge" as const, entertainmentAreaId: "b" },
        { channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "bridge" as const, entertainmentAreaId: "a" },
      ],
    };
    const lifted = landCarried(two, "hue-0", 0, 0, 0, { hueAreaId: "a" }, { rise: 0.5, centreY: 0 })?.hueChannels;
    expect(lifted?.[0]).toEqual(two.hueChannels[0]);
    expect(lifted?.[1]?.z).toBeCloseTo(0.4);
  });

  it("keeps a zone-bound light's rise inside its zone", () => {
    const zone = { id: "z1", name: "Z", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 1, scaleY: 1, scaleZ: 0.2, channelIndices: [0] };
    const bound: RoomMapConfig = {
      ...base,
      zones: [zone],
      hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zOrigin: "user", entertainmentAreaId: "a", zoneId: "z1", zoneRelativePosition: { x: 0, y: 0, z: 0 } }],
    };
    const ch = landCarried(bound, "hue-0", 2.5, 2, 0, ctx, { rise: 1, centreY: 0 })?.hueChannels?.[0];
    expect(ch?.zoneRelativePosition?.z).toBe(1);
  });

  it("slides a strip whole so its middle lands there", () => {
    const strip = landCarried(base, "usb-s1", 2.5, 3, 0, ctx)?.usbStrips?.[0];
    expect(strip).toMatchObject({ startX: 1.5, endX: 3.5, startY: 3, endY: 3 });
  });

  it("turns only furniture, and moves nothing locked", () => {
    expect(landCarried(base, "furniture-sofa", 2.5, 2, 15, ctx)?.furniture?.[0]?.rotation).toBe(15);
    expect(landCarried({ ...base, tvAnchor: { ...base.tvAnchor!, locked: true } }, "tv", 1, 1, 0, ctx)).toBeNull();
  });
});

describe("landCarriedWith", () => {
  const desk = { id: "desk", type: "table" as const, variant: "desk" as const, x: 1, y: 0, width: 1.6, height: 0.7 };
  const config: RoomMapConfig = { ...base, furniture: [desk], tvAnchor: { x: 1.3, y: 0.2, width: 0.6, height: 0.05 } };

  // Left behind, the monitor hung in the air while the desk was carried and stood on nothing after.
  it("moves what rode on the piece by as far as the piece landed from where it stood", () => {
    const patch = landCarriedWith(config, furnitureObjectId("desk"), 2.8, 2.35, 0, ["tv"], ctx);
    expect(patch?.furniture?.[0]).toMatchObject({ x: 2, y: 2 });
    expect(patch?.tvAnchor?.x).toBeCloseTo(2.3);
    expect(patch?.tvAnchor?.y).toBeCloseTo(2.2);
  });

  it("lands the piece alone when its rider is locked, and as landCarried with no riders", () => {
    const locked = { ...config, tvAnchor: { ...config.tvAnchor!, locked: true } };
    expect(landCarriedWith(locked, furnitureObjectId("desk"), 2.8, 2.35, 0, ["tv"], ctx)?.tvAnchor).toBeUndefined();
    expect(landCarriedWith(config, furnitureObjectId("desk"), 2.8, 2.35, 0, [], ctx)).toEqual(landCarried(config, furnitureObjectId("desk"), 2.8, 2.35, 0, ctx));
  });

  // The preview turns them round the desk's middle (`liftPiece`), so letting go must not move them.
  it("turns a desk's speakers and computer round it as it lands, and leaves its monitor facing the room", () => {
    const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 2.315, y: 0.25, width: 0.17, height: 0.2, rotation: 180 };
    const loaded: RoomMapConfig = { ...config, furniture: [desk, speaker] };
    const patch = landCarriedWith(loaded, furnitureObjectId("desk"), 2.5, 2, 90, ["tv", furnitureObjectId("sp")], ctx)!;
    expect(patch.furniture?.[0]).toMatchObject({ rotation: 90 });
    const landed = patch.furniture![1]!;
    expect(landed.rotation).toBe(270);
    // It stood 0.6 m to the desk's right; a quarter turn clockwise puts that below its middle.
    expect(landed.x + landed.width / 2).toBeCloseTo(2.5, 1);
    expect(landed.y + landed.height / 2).toBeCloseTo(2.6, 1);
    expect(patch.tvAnchor?.x).toBeCloseTo(2);
  });
});

describe("placedAt", () => {
  const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1, y: 0.5, width: 1.4, height: 0.7 };
  const speaker = { id: "sp", type: "other" as const, variant: "speaker" as const, x: 1.105, y: 0.6, width: 0.17, height: 0.2 };
  const room: RoomMapConfig = {
    ...base,
    furniture: [desk, speaker, { ...speaker, id: "fl", x: 3 }],
    tvAnchor: { x: 1.4, y: 0.6, width: 0.6, height: 0.06, screenKind: "monitor" },
  };
  const at = (map: Partial<RoomMapConfig> | null) => [map?.tvAnchor, ...(map?.furniture ?? [])].map((piece) => piece && [piece.x, piece.y]);

  // A desk typed somewhere else left its monitor hanging where it had stood.
  it("takes along what stands on a desk, by as far as the desk went", () => {
    expect(at(placedAt(room, "furniture-d", 1.7, 1.503, ctx))).toEqual([[2.1, 1.603], [1.7, 1.503], [1.805, 1.603], [3, 0.6]]);
    // As far as the walls let the desk go, no further.
    expect(at(placedAt(room, "furniture-d", 9, 0.5, ctx))).toEqual([[4, 0.6], [3.6, 0.5], [3.705, 0.6], [3, 0.6]]);
  });

  it("leaves a locked one, and the desk under a monitor put somewhere by itself", () => {
    const locked = { ...room, tvAnchor: { ...room.tvAnchor!, locked: true } };
    expect(placedAt(locked, "furniture-d", 1.7, 0.5, ctx)).not.toHaveProperty("tvAnchor");
    expect(at({ ...room, ...placedAt(room, "tv", 1.5, 0.6, ctx) })).toEqual([[1.5, 0.6], [1, 0.5], [1.105, 0.6], [3, 0.6]]);
  });

  // Dragged across the number and back, the monitor stayed where the last step had it.
  it("names what rides on it at the place it has too, for a number that comes back to it", () => {
    expect(at(placedAt(room, "furniture-d", 1, 0.5, ctx))).toEqual([[1.4, 0.6], [1, 0.5], [1.105, 0.6], [3, 0.6]]);
    expect(placedAt(room, "window-w", 1, 1, ctx)).toBeNull();
  });
});

describe("a desk with a strip laid along it", () => {
  const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.5, y: 1.5, width: 2, height: 0.7 };
  const strip = (over: Partial<UsbStripPlacement> = {}): UsbStripPlacement => ({ stripId: "e", startX: 1.55, startY: 2.19, endX: 3.45, endY: 2.19, ledCount: 114, ledsPerMeter: 60, mountHeightMeters: 0.7, ...over });
  const room = (usbStrips: UsbStripPlacement[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...base, hueChannels: [], tvAnchor: undefined, furniture: [desk], usbStrips, ...over });
  const id = furnitureObjectId("d");
  const rides = (map: RoomMapConfig) => ridersOf(map, new Set([id]));
  const points = (map: Partial<RoomMapConfig> | null) => stripPoints(map!.usbStrips![0]!).map(({ x, y }) => [Math.round(x * 100) / 100, Math.round(y * 100) / 100]);

  it("takes it along and round, by a carry, R, a typed angle and a typed place", () => {
    const map = room([strip()]);
    const riders = rides(map);
    expect(riders).toEqual(["usb-e"]);
    // The desk's middle is at (2.5, 1.85): a quarter turn puts its front to the left.
    const turned = [[2.16, 0.9], [2.16, 2.8]];
    expect(points(turnedBy(map, id, 90))).toEqual(turned);
    expect(points(furnitureEdited(map, "d", { rotation: 90 }))).toEqual(turned);
    expect(points(landCarriedWith(map, id, 2.7, 2.05, 90, riders, ctx))).toEqual([[2.36, 1.1], [2.36, 3]]);
    expect(points(placedAt(map, id, 1.5, 2, ctx))).toEqual([[1.55, 2.69], [3.45, 2.69]]);
    // Named where nothing moved too, for a number that comes back.
    expect(points(placedAt(map, id, 1.5, 1.5, ctx))).toEqual([[1.55, 2.19], [3.45, 2.19]]);
  });

  it("takes along one laid round it, on a corner desk and a turned one too", () => {
    for (const over of [{}, { deskShape: "cornerRight" as const, height: 1.5, y: 1 }, { rotation: 30 }]) {
      const plain = room([strip()], { furniture: [{ ...desk, ...over }] });
      const map = { ...plain, usbStrips: [stripAround(strip(), plain)!.strip] };
      expect(rides(map)).toEqual(["usb-e"]);
    }
  });

  it("leaves one that only passes near, runs on past it, crosses it, or hangs over it", () => {
    for (const over of [{ startY: 2.3, endY: 2.3 }, { endX: 3.8 }, { startX: 2.5, endX: 2.5, startY: 1.2, endY: 2.5 }, { startY: 2.19, endY: 2.6 }, { mountHeightMeters: 1.4 }]) expect(rides(room([strip(over)]))).toEqual([]);
  });

  it("leaves one that is a wall's, a pole's, the screen's or another desk's as well, and a locked one", () => {
    const atWall = { ...desk, y: 0.02 };
    expect(rides(room([strip({ startY: 0.01, endY: 0.01 })], { furniture: [atWall] }))).toEqual([]);
    expect(rides(room([strip({ startX: 2, endX: 2, wrap: { diameterMeters: 0.1, turns: 3 } })]))).toEqual([]);
    expect(rides(room([strip()], { tvAnchor: { x: 2, y: 2.16, width: 1, height: 0.06, screenKind: "tv", backlightStripId: "e" } }))).toEqual([]);
    expect(rides(room([strip()], { furniture: [desk, { ...desk, id: "d2", y: 2.2 }] }))).toEqual([]);
    expect(rides(room([strip({ locked: true })]))).toEqual([]);
  });

  it("brings it in where its turned desk stands against a wall", () => {
    const map = room([strip({ startX: 0.05, endX: 1.95, startY: 2.21, endY: 2.21 })], { furniture: [{ ...desk, x: 0 }] });
    const landed = landCarriedWith(map, id, 0.35, 1.85, 90, rides(map), ctx)!;
    expect(landed.furniture![0]).toMatchObject({ x: -0.65 });
    for (const [x] of points(landed)) expect(x).toBe(0);
  });
});

describe("a monitor on a turned desk", () => {
  const desk = { id: "d", type: "table" as const, variant: "desk" as const, x: 1.5, y: 1.5, width: 2, height: 0.7 };
  const monitor = { x: 1.55, y: 1.6, width: 0.7, height: 0.06, screenKind: "monitor" as const };
  const map: RoomMapConfig = { ...base, hueChannels: [], usbStrips: [], furniture: [desk], tvAnchor: monitor };
  const box = (landed: Partial<RoomMapConfig> | null) => {
    const { x, y, width, height } = landed!.tvAnchor!;
    return [x, y, x + width, y + height];
  };

  it("stays on its top, moved no further than it has to be", () => {
    const landed = turnedBy(map, "furniture-d", 90);
    // The top now runs from 2.15 to 2.85 across.
    const [x0, y0, x1] = box(landed);
    expect(x0).toBeCloseTo(2.15);
    expect(x1).toBeCloseTo(2.85);
    expect(y0).toBeCloseTo(1.6);
    expect(landed!.tvAnchor).toMatchObject({ width: 0.7, height: 0.06 });
  });

  it("keeps its place beside the middle wherever the top is under it still", () => {
    expect(box(turnedBy({ ...map, tvAnchor: { ...monitor, x: 2.2 } }, "furniture-d", 90))[0]).toBeCloseTo(2.2);
    expect(box(turnedBy(map, "furniture-d", 15))[0]).toBeCloseTo(1.55);
  });
});

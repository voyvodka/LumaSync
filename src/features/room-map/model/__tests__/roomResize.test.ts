import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type DoorStructure, type HueChannelPlacement, type NicheStructure, type PictureStructure, type RoomMapConfig, type RoomStructure, type WindowStructure } from "@/shared/contracts/roomMap";

import { planMetresToHue } from "../hueChannelPosition";
import { inLamps, segmentSpots } from "../hueLamps";
import { buildFootprint } from "../roomFootprint";
import { BETWEEN_OPENINGS } from "../openings";
import { reshaped, ROOM_SIDE_MIN_M, resizeRoom, resizeRoomFromSide, shiftedContents, withLightsInside } from "../roomResize";
import { anchorWallItem } from "../roomStructures";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };

describe("resizeRoomFromSide", () => {
  it("grows from the right wall with nothing in the room moving", () => {
    expect(resizeRoomFromSide(dims, undefined, "right", 1.2)).toEqual({
      dimensions: { ...dims, widthMeters: 6.2 },
      footprint: undefined,
      shift: { x: 0, y: 0 },
    });
  });

  it("grows from the left wall by moving the room's contents with it", () => {
    expect(resizeRoomFromSide(dims, undefined, "left", 0.5)?.shift).toEqual({ x: 0.5, y: 0 });
  });

  it("stops at the smallest room", () => {
    const next = resizeRoomFromSide(dims, undefined, "bottom", -10);
    expect(next?.dimensions.depthMeters).toBe(ROOM_SIDE_MIN_M);
    expect(next?.shift).toEqual({ x: 0, y: 0 });
  });

  it("keeps an L's cut where it stands while the far wall moves", () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    const next = resizeRoomFromSide(dims, L, "left", 1);
    // The step's inner corner was at (3, 2.5); the room grew a metre to the left, so it is at 4.
    expect(next?.footprint).toContainEqual({ x: 4, y: 2.5 });
    expect(next?.dimensions.widthMeters).toBe(6);
  });

  it("refuses a pull that would break the outline", () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    expect(resizeRoomFromSide(dims, L, "right", -2)).toBeNull();
  });
});

describe("shiftedContents", () => {
  // A drag merges each step over the last one's map, so a step that says nothing of them keeps the last one's.
  it("names the Hue zones and their lights even where the size leaves them as they were", () => {
    const zone = { id: "z", name: "Sofa", entertainmentAreaId: "a", centerX: 0, centerY: 0, centerZ: 0, scaleX: 0.4, scaleY: 0.5, scaleZ: 0.8, channelIndices: [0] };
    const config: RoomMapConfig = {
      ...DEFAULT_ROOM_MAP,
      dimensions: dims,
      zones: [zone],
      hueChannels: [{ channelIndex: 0, x: 0, y: 0, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }],
    };
    expect(shiftedContents(config, 0, 0, { dimensions: dims }, 100)).toMatchObject({ zones: config.zones, hueChannels: config.hueChannels });
    expect(shiftedContents(config, 0, 0, { dimensions: { ...dims, widthMeters: 8 } }, 100).zones).not.toEqual(config.zones);
  });
});

describe("resizeRoom", () => {
  const config: RoomMapConfig = {
    ...DEFAULT_ROOM_MAP,
    dimensions: dims,
    furniture: [{ id: "sofa", type: "sofa", x: 2, y: 2, width: 1, height: 1, label: "Sofa" }],
    imageLayers: [{ id: "plan", label: "Plan", path: "plan.png", offsetX: 10, offsetY: 20, scale: 1 }],
  };

  it("keeps everything where it stands from the room's middle, image layers in pixels", () => {
    const patch = resizeRoom(config, { ...dims, widthMeters: 7 }, 100);
    expect(patch.dimensions?.widthMeters).toBe(7);
    expect(patch.furniture?.[0]).toMatchObject({ x: 3, y: 2 });
    expect(patch.imageLayers?.[0]).toMatchObject({ offsetX: 110, offsetY: 20 });
    expect(patch).not.toHaveProperty("footprint");
  });

  it("moves a shaped room's outline with its size, and leaves it for a height alone", () => {
    const footprint = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
    expect(resizeRoom({ ...config, footprint }, { ...dims, widthMeters: 7 }, 100).footprint).not.toEqual(footprint);
    expect(resizeRoom({ ...config, footprint }, { ...dims, heightMeters: 3 }, 100)).not.toHaveProperty("footprint");
  });
});

describe("a door beside a window, on a wall that changes", () => {
  const door = (x: number, y = 4, over: Partial<DoorStructure> = {}): DoorStructure => ({ id: "d", kind: "door", x, y, width: 0.85, heightMeters: 2.05, hinge: "left", swing: "in", ...over });
  const win = (x: number, y = 4, over: Partial<WindowStructure> = {}): WindowStructure => ({ id: "w", kind: "window", x, y, width: 1.2, sillMeters: 0.9, heightMeters: 1.2, ...over });
  const roomOf = (structures: RoomStructure[], footprint?: RoomMapConfig["footprint"]): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions: dims, structures, footprint });
  const pulled = (room: RoomMapConfig, side: "left" | "right", by: number): RoomMapConfig => {
    const next = resizeRoomFromSide(room.dimensions, room.footprint, side, by)!;
    return { ...room, dimensions: next.dimensions, footprint: next.footprint, ...shiftedContents(room, next.shift.x, next.shift.y, next, 100) };
  };
  const typed = (room: RoomMapConfig, widthMeters: number): RoomMapConfig => ({ ...room, ...resizeRoom(room, { ...room.dimensions, widthMeters }, 100) });
  const on = (room: RoomMapConfig, i: number) => anchorWallItem(room.structures![i] as WindowStructure, room)!;
  /** The wall left between two of them, less than nothing where they overlap. */
  const between = (room: RoomMapConfig, i = 0, j = 1) => Math.abs(on(room, i).centre - on(room, j).centre) - (on(room, i).width + on(room, j).width) / 2;
  const widths = (room: RoomMapConfig) => (room.structures as (DoorStructure | WindowStructure)[]).map((s) => s.width);
  const clear = BETWEEN_OPENINGS - 1e-6;

  // The window slid over the door: its glass hung in the open doorway.
  it("moves the door along where a wall pulled in takes the window to it, and nothing where there is room", () => {
    const room = roomOf([door(2.5), win(3.65)]);
    const now = pulled(room, "right", -1.45);
    expect(now.structures).toMatchObject([{ x: 1.825, y: 4, width: 0.85 }, { x: 2.95, y: 4, width: 1.2 }]);
    expect(between(now)).toBeCloseTo(BETWEEN_OPENINGS);
    expect(pulled(room, "right", -0.7).structures).toEqual(room.structures);
    const left = pulled(roomOf([win(1.4), door(2.6)]), "left", -1.2);
    expect(left.structures).toMatchObject([{ x: 0.6, width: 1.2 }, { x: 1.725, width: 0.85 }]);
  });

  it("keeps the frame of the one off the other's in a room typed smaller", () => {
    for (const [room, size] of [[roomOf([door(3.4), win(1.2)]), 2.5], [roomOf([door(1.2), win(3)]), 2.2], [roomOf([win(1), door(4.2)]), 2.4]] as const) {
      const now = typed(room, size);
      expect(widths(now)).toEqual(widths(room));
      expect(between(now), `${size}`).toBeGreaterThanOrEqual(clear);
    }
  });

  it("leaves the same between them, narrower, where the wall is too short for both, the widest first", () => {
    const room = roomOf([door(1), win(3, 4, { width: 2.4 })]);
    for (const now of [pulled(room, "right", -2.4), typed(room, 2.6)]) {
      expect(widths(now)).toEqual([0.85, 1.65]);
      expect(between(now)).toBeGreaterThanOrEqual(clear);
    }
    const tight = pulled(room, "right", -3.5);
    expect(widths(tight)).toEqual([0.7, 0.7]);
    expect(between(tight)).toBeGreaterThanOrEqual(clear);
    // One alone keeps the width it is stored with, and has it again once its wall is as long.
    expect(widths(pulled(roomOf([win(3, 4, { width: 2.4 })]), "right", -3.5))).toEqual([2.4]);
  });

  it("holds for a wall inside the room, and for a corner cut out where the two were", () => {
    const L = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims)!;
    const room = roomOf([door(3, 3.6, { width: 0.6 }), win(1.4), door(2.5, 4, { id: "e", width: 0.6 })], L);
    const inner = { ...room, ...reshaped(room, buildFootprint({ kind: "L", corner: "bottomRight", width: 2.9, depth: 1.5 }, dims)) };
    expect(between(inner, 1, 2)).toBeGreaterThanOrEqual(clear);
    const plain = roomOf([door(3.2), win(4.4), door(5, 3.4, { id: "e" })]);
    const cut = { ...plain, ...reshaped(plain, L) };
    for (const [i, j] of [[0, 1], [0, 2], [1, 2]] as const) if (on(cut, i).edge === on(cut, j).edge) expect(between(cut, i, j), `${i} ${j}`).toBeGreaterThanOrEqual(clear);
    expect(new Set([0, 1, 2].map((i) => on(cut, i).edge)).size).toBeLessThan(3);
  });

  it("holds for two that come onto one wall as a size typed loses the outline that kept them apart", () => {
    const low = { ...dims, depthMeters: 2 };
    const room = { ...roomOf([door(2, 0), win(2.2, 0.9)], buildFootprint({ kind: "L", corner: "bottomLeft", width: 4, depth: 1.1 }, low)), dimensions: low };
    expect(on(room, 0).edge).not.toBe(on(room, 1).edge);
    const now = typed(room, 3);
    expect(now.footprint).toBeUndefined();
    expect(on(now, 0).edge).toBe(on(now, 1).edge);
    expect(between(now)).toBeGreaterThanOrEqual(clear);
  });

  it("counts a niche in, and lets no picture push an opening onto the next", () => {
    const niche: NicheStructure = { id: "n", kind: "niche", x: 4.4, y: 4, width: 0.6, bottomMeters: 1, heightMeters: 0.8, depth: 0.2 };
    expect(between(pulled(roomOf([door(3.2), niche]), "right", -1.5))).toBeGreaterThanOrEqual(clear);
    const picture: PictureStructure = { id: "p", kind: "picture", x: 2.4, y: 4, width: 1, bottomMeters: 1.2, heightMeters: 0.6 };
    const now = pulled(roomOf([door(1.3), win(3.7), picture]), "right", -2.6);
    expect(widths(now)).toEqual([0.85, 1.2, 1]);
    expect(between(now)).toBeGreaterThanOrEqual(clear);
  });

  it("leaves two an older room has over each other, or closer, as they lie", () => {
    const over = roomOf([door(1), win(1.5)]);
    expect(pulled(over, "right", -1).structures).toEqual(over.structures);
    const near = roomOf([door(1), win(2.065)]);
    expect(pulled(near, "right", -1).structures).toEqual(near.structures);
    expect(between(pulled(near, "right", -2.6))).toBeCloseTo(between(near), 3);
  });
});

describe("withLightsInside", () => {
  // The cut is x 3 to 5, y 2.5 to 4.
  const cut = buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dims);
  const light = (lightKey: string, x: number, y: number, over: Partial<HueChannelPlacement> = {}): HueChannelPlacement => ({ channelIndex: Number(lightKey.split(":")[1]), lightKey, ...planMetresToHue(x, y, 5, 4), z: 0, zOrigin: "bridge", ...over });
  const roomOf = (hueChannels: HueChannelPlacement[], over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, tvAnchor: undefined, furniture: [], dimensions: dims, hueChannels, ...over });
  const after = (room: RoomMapConfig): RoomMapConfig => ({ ...room, ...withLightsInside(room, reshaped(room, cut)) });
  const spotsOf = (room: RoomMapConfig) => inLamps(room).hueChannels.map((lamp) => segmentSpots(lamp, room).map(({ x, y }) => [x, y]));
  const near = (spots: number[][]) => spots.map((spot) => spot.map((v) => expect.closeTo(v, 6) as number));

  it("brings a lamp out of the cut the shortest way, with all of its zones", () => {
    const strip = [2.4, 3.1, 3.8].map((x, i) => light(`strip:${i}`, x, 2.9));
    const room = after(roomOf([light("bulb:9", 4.8, 3), ...strip]));
    expect(spotsOf(room)).toEqual([near([[4.8, 2.5]]), near([[2.4, 2.5], [3.1, 2.5], [3.8, 2.5]])]);
    // And once it is in it stays there.
    expect(after(room).hueChannels).toEqual(room.hueChannels);
  });

  it("leaves the very records of those that are inside, on the wall too, and of all where nothing is cut", () => {
    const inside = [light("bulb:9", 3, 3), light("tube:0", 1, 3), light("tube:1", 2.9, 3), light("other:3", 4.9, 2.5)];
    after(roomOf(inside)).hueChannels.forEach((one, i) => expect(one).toBe(inside[i]));
    const room = roomOf([light("bulb:9", 4.8, 3)]);
    expect(withLightsInside(room, reshaped(room, undefined)).hueChannels).toBe(room.hueChannels);
  });

  it("leaves a lamp in a zone of the room to that, and one with no place of its own to the bridge", () => {
    const cube = { id: "c", name: "c", entertainmentAreaId: "a", centerX: 0.6, centerY: -0.6, centerZ: 0, scaleX: 0.2, scaleY: 0.25, scaleZ: 0.4, channelIndices: [9] };
    const lights = [light("bulb:9", 4, 3.2, { zoneId: "c", zoneRelativePosition: { x: 0, y: 0, z: 0 } }), light("lost:1", 7, 3)];
    after(roomOf(lights, { zones: [cube] })).hueChannels.forEach((one, i) => expect(one).toBe(lights[i]));
  });

  it("takes a long one to where the room is as long as it is, and leaves one that fits nowhere", () => {
    const strip = [0.2, 2, 3.8].map((y, i) => light(`strip:${i}`, 4.5, y));
    const torn = [[0.1, 0.1], [4.9, 0.1], [4.9, 3.9], [0.1, 3.9]].map(([x, y], i) => light(`torn:${i}`, x!, y!, { channelIndex: 5 + i }));
    const room = after(roomOf([...strip, ...torn]));
    expect(spotsOf(room)[0]).toEqual(near([[3, 0.2], [3, 2], [3, 3.8]]));
    room.hueChannels.slice(3).forEach((one, i) => expect(one).toBe(torn[i]));
  });

  it("does the same for a lamp that is set aside", () => {
    const room = after(roomOf([], { hueLightsAside: [light("bulb:9", 4.8, 3)] }));
    expect(spotsOf({ ...room, hueChannels: room.hueLightsAside! })).toEqual([near([[4.8, 2.5]])]);
  });

  it("names the lights though it moves none, for the next step of the same drag", () => {
    const room = roomOf([light("bulb:9", 1, 1)]);
    expect(Object.keys(withLightsInside(room, { footprint: undefined }))).toEqual(expect.arrayContaining(["footprint", "hueChannels"]));
  });
});

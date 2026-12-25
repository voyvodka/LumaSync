import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, resolveRoomFootprint, type RoomMapConfig, stripPoints, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { carriedTo, landCarried } from "../carryLanding";
import { furnitureEdited } from "../deskEdit";
import { pieceStopped, pointStopped, stripPointStopped, stripStopped } from "../innerStop";
import { boxInside, runInside } from "../insideWalls";
import { boxAround } from "../roomGroups";
import { type NudgeDirection, roomObjectAdapter } from "../roomObjectKinds";
import { stepPoint } from "../stripPath";
import { parseObjectId } from "../objectId";
import { buildFootprint } from "../roomFootprint";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
/** An L whose top right corner, from x 3 and up to y 2, is no floor. */
const room: RoomMapConfig = { ...DEFAULT_ROOM_MAP, dimensions: dims, footprint: buildFootprint({ kind: "L", corner: "topRight", width: 2, depth: 2 }, dims) };
const sofa: FurniturePlacement = { id: "s", type: "sofa", x: 1, y: 0.5, width: 1, height: 1 };
const ctx = { hueAreaId: null };

describe("one piece at an inner wall", () => {
  it("stops there, and goes along it under a hand that is past it", () => {
    expect(pieceStopped(sofa, { ...sofa, x: 3.5 }, room)).toMatchObject({ x: 2, y: 0.5 });
    expect(pieceStopped(sofa, { ...sofa, x: 3.2, y: 0.8 }, room)).toMatchObject({ x: 2, y: 0.8 });
    const free = { ...sofa, x: 1.5, y: 2.6 };
    expect(pieceStopped(sofa, free, room)).toBe(free);
  });

  it("asks nothing of a plain room, nor of one that stands past the wall already", () => {
    const to = { ...sofa, x: 3.5 };
    expect(pieceStopped(sofa, to, { dimensions: dims })).toBe(to);
    const out = { ...sofa, x: 3.4 };
    expect(pieceStopped(out, to, room)).toBe(to);
  });

  it("measures a corner desk by its arms, and a piece turned on the way by how it is turned", () => {
    // Its open corner takes in the room's inner one.
    const desk: FurniturePlacement = { id: "d", type: "table", variant: "desk", deskShape: "cornerLeft", x: 1.6, y: 1.3, width: 2, height: 1.6, rotation: 270 };
    const round = { ...desk, x: 2.1, y: 0.8 };
    expect(pieceStopped(desk, round, room)).toBe(round);
    expect(pieceStopped(round, { ...round, x: 2.3, y: 0.6 }, room)).toMatchObject({ x: 2.1, y: 0.8 });
    // A long table taken up beside the wall and turned there would stand in it.
    const table: FurniturePlacement = { id: "t", type: "table", x: 2.4, y: 0.2, width: 0.5, height: 1.6 };
    const turned = pieceStopped(table, { ...table, rotation: 90 }, room);
    expect(turned).toMatchObject({ rotation: 90, y: 0.2 });
    expect(turned.x + table.width / 2 + table.height / 2).toBeCloseTo(3, 3);
  });

  it("stops a whole strip and a lamp too", () => {
    const strip: UsbStripPlacement = { stripId: "u", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 60 };
    expect(stripStopped(strip, { ...strip, startX: 2, endX: 4 }, room)).toMatchObject({ startX: 1, endX: 3 });
    expect(pointStopped({ x: 2.5, y: 1 }, { x: 9, y: 1 }, room)).toEqual({ x: 3, y: 1 });
  });
});

describe("a strip's own point at an inner wall", () => {
  const strip: UsbStripPlacement = { stripId: "u", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 60 };

  it("stops there, by a drag and by an arrow", () => {
    expect(stripPointStopped(strip, 1, { x: 4, y: 1.2 }, room)).toEqual({ x: 3, y: 1.2 });
    let stepped = strip;
    for (let i = 0; i < 15; i++) stepped = stepPoint(stepped, 1, 0.1, 0, room);
    expect(stepped).toMatchObject({ startX: 0.5, endX: 3, endY: 1 });
  });

  it("goes no further than its tape reaches it round the corner", () => {
    // Free floor, but the run there from the other end goes through the corner.
    const at = stripPointStopped(strip, 1, { x: 4.5, y: 2.2 }, room);
    expect(at.x).toBeGreaterThan(2.5);
    expect(at.x).toBeLessThan(4.5);
    const seen = { x: 4.5, y: 3.5 };
    expect(stripPointStopped(strip, 1, seen, room)).toEqual(seen);
  });

  it("moves one that lies past the wall already as it is asked", () => {
    const out = { ...strip, endX: 4 };
    expect(stripPointStopped(out, 1, { x: 4.4, y: 1.5 }, room)).toEqual({ x: 4.4, y: 1.5 });
  });
});

describe("a copy beside an inner wall", () => {
  const copyOf = (map: RoomMapConfig, id: string) => ({ ...map, ...roomObjectAdapter(parseObjectId(id)!).duplicate!(map, parseObjectId(id)!, 0.2)!.patch });

  it("stands on the floor, off its original", () => {
    for (const at of [{ x: 1.95, y: 0.5 }, { x: 1.95, y: 0 }, { x: 3.2, y: 2.05 }]) {
      const map = { ...room, furniture: [{ ...sofa, ...at }] };
      const copy = copyOf(map, "furniture-s").furniture[1]!;
      expect(boxInside(boxAround(copy), resolveRoomFootprint(room))).toBe(true);
      expect(Math.hypot(copy.x - at.x, copy.y - at.y)).toBeGreaterThan(0.1);
    }
  });

  it("lies there too for a strip along the wall, and for one round a pole", () => {
    const along: UsbStripPlacement = { stripId: "u", startX: 2.99, startY: 0.3, endX: 2.99, endY: 1.6, ledCount: 60 };
    const copy = copyOf({ ...room, usbStrips: [along] }, "usb-u").usbStrips[1]!;
    expect(runInside(stripPoints(copy), resolveRoomFootprint(room))).toBe(true);
    const pole: UsbStripPlacement = { stripId: "u", startX: 2.8, startY: 1, endX: 2.8, endY: 1, ledCount: 60, ledsPerMeter: 60, wrap: { diameterMeters: 0.1, turns: 3 } };
    const round = copyOf({ ...room, usbStrips: [pole] }, "usb-u").usbStrips[1]!;
    expect(round.startX).toBeLessThanOrEqual(2.95);
  });
});

describe("carried in the 3D room", () => {
  const map: RoomMapConfig = {
    ...room,
    furniture: [sofa],
    tvAnchor: { x: 0.5, y: 0.1, width: 1.2, height: 0.1 },
    usbStrips: [{ stripId: "u", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 60 }],
    structures: [{ id: "l", kind: "light", x: 2.5, y: 1, fixture: "ceiling" }],
    hueChannels: [{ channelIndex: 0, x: 0, y: 0.5, z: 0 }],
  };

  it("lands where it was shown: at the wall, not past it", () => {
    for (const id of ["furniture-s", "tv", "usb-u", "decor-l", "hue-0"]) {
      const at = carriedTo(map, id, { x: 4.4, y: 1 }, 0);
      expect(at.x).toBeLessThanOrEqual(3);
      expect(JSON.stringify(landCarried(map, id, 4.4, 1, 0, ctx))).toBe(JSON.stringify(landCarried(map, id, at.x, at.y, 0, ctx)));
    }
    expect(landCarried(map, "furniture-s", 4.4, 1, 0, ctx)?.furniture?.[0]).toMatchObject({ x: 2, y: 0.5 });
    expect(landCarried(map, "decor-l", 4.4, 1, 0, ctx)?.structures?.[0]).toMatchObject({ x: 3, y: 1 });
    expect(landCarried(map, "hue-0", 4.4, 1, 0, ctx)?.hueChannels?.[0]!.x).toBeCloseTo(0.2);
  });

  // The landing is to the centimetre, which put one half a centimetre into the wall.
  it("rounds no piece into the wall", () => {
    const odd = { ...map, footprint: buildFootprint({ kind: "L", corner: "topRight", width: 2.004, depth: 2 }, dims) };
    expect(landCarried(odd, "furniture-s", 4.4, 1, 0, ctx)?.furniture?.[0]?.x).toBe(1.996);
  });

  it("is held at the outer walls as it goes, as a group is", () => {
    expect(carriedTo(map, "furniture-s", { x: -2, y: 9 }, 0)).toEqual({ x: 0.5, y: 3.5 });
  });

  it("leaves a light in a zone to its zone", () => {
    const zone = { id: "z", name: "z", entertainmentAreaId: "a", centerX: 0.6, centerY: 0.6, centerZ: 0, scaleX: 0.3, scaleY: 0.3, scaleZ: 0.5, channelIndices: [0], borderColor: "#fff" };
    const bound = { ...map, zones: [zone], hueChannels: [{ channelIndex: 0, x: 0.6, y: 0.6, z: 0, zoneId: "z", zoneRelativePosition: { x: 0, y: 0, z: 0 } }] };
    expect(carriedTo(bound, "hue-0", { x: 4.4, y: 1 }, 0)).toEqual({ x: 4.4, y: 1 });
  });
});

describe("put somewhere by a number, and turned by R", () => {
  const map: RoomMapConfig = {
    ...room,
    furniture: [sofa],
    tvAnchor: { x: 0.5, y: 0.1, width: 1.2, height: 0.1 },
    usbStrips: [{ stripId: "u", startX: 0.5, startY: 1, endX: 2.5, endY: 1, ledCount: 60 }],
    structures: [{ id: "l", kind: "light", x: 2.5, y: 1, fixture: "ceiling" }],
    hueChannels: [{ channelIndex: 0, x: 0, y: 0.5, z: 0 }],
  };
  const typed = (config: RoomMapConfig, id: string, x: number, y: number) => {
    const ref = parseObjectId(id)!;
    return { ...config, ...roomObjectAdapter(ref).moveTo(config, ref, x, y, ctx) };
  };

  // It was taken as typed, past the wall, and the card said Outside.
  it("holds every kind at the wall, as a drag does", () => {
    expect(typed(map, "furniture-s", 3.6, 0.5).furniture[0]).toMatchObject({ x: 2, y: 0.5 });
    expect(typed(map, "tv", 3.6, 0.1).tvAnchor).toMatchObject({ x: 1.8, y: 0.1 });
    expect(typed(map, "usb-u", 2.4, 1).usbStrips[0]).toMatchObject({ startX: 1, endX: 3 });
    expect(typed(map, "decor-l", 4, 1).structures![0]).toMatchObject({ x: 3, y: 1 });
    expect(typed(map, "hue-0", 0.8, 0.5).hueChannels[0]!.x).toBeCloseTo(0.2);
  });

  it("takes a place that is free, past the wall's corner too, and one for a piece that stands past it already", () => {
    expect(typed(map, "furniture-s", 3.6, 2.6).furniture[0]).toMatchObject({ x: 3.6, y: 2.6 });
    expect(typed({ ...map, furniture: [{ ...sofa, x: 3.4 }] }, "furniture-s", 3.8, 0.5).furniture[0]).toMatchObject({ x: 3.8 });
  });

  it("turns a piece beside the wall inside the room, and one sized or turned by a number", () => {
    const table: FurniturePlacement = { id: "t", type: "table", x: 2.4, y: 0.2, width: 0.5, height: 1.6 };
    const beside = { ...map, furniture: [table] };
    const right = (config: Partial<RoomMapConfig>, across: "width" | "height") => config.furniture![0]!.x + table.width / 2 + config.furniture![0]![across] / 2;
    const ref = parseObjectId("furniture-t")!;
    expect(right(roomObjectAdapter(ref).rotateBy!(beside, ref, 90), "height")).toBeCloseTo(3, 3);
    expect(right(furnitureEdited(beside, "t", { rotation: 90 }), "height")).toBeCloseTo(3, 3);
    const wide = furnitureEdited(beside, "t", { width: 1.2 }).furniture![0]!;
    expect(wide).toMatchObject({ width: 1.2, x: expect.closeTo(1.8, 3) });
  });
});

describe("stepped by the arrows", () => {
  const map: RoomMapConfig = {
    ...room,
    furniture: [{ ...sofa, x: 1.95 }],
    tvAnchor: { x: 1.75, y: 0.1, width: 1.2, height: 0.1 },
    usbStrips: [{ stripId: "u", startX: 0.95, startY: 1, endX: 2.95, endY: 1, ledCount: 60 }],
    structures: [{ id: "l", kind: "light", x: 2.95, y: 1, fixture: "ceiling" }],
    hueChannels: [{ channelIndex: 0, x: 0.18, y: 0.5, z: 0 }],
  };
  const step = (id: string, direction: NudgeDirection) => {
    const ref = parseObjectId(id)!;
    return roomObjectAdapter(ref).nudge!(map, ref, direction, ctx);
  };

  it("stops every kind at the wall, and steps away from it", () => {
    const right = { x: 1, y: 0, coarse: false } as const;
    expect(step("furniture-s", right).furniture![0]!.x).toBe(2);
    expect(step("tv", right).tvAnchor!.x).toBe(1.8);
    expect(step("usb-u", right).usbStrips![0]).toMatchObject({ startX: 1, endX: 3 });
    expect(step("decor-l", right).structures![0]).toMatchObject({ x: 3 });
    expect(step("hue-0", right).hueChannels![0]!.x).toBeCloseTo(0.2);
    expect(step("furniture-s", { x: -1, y: 0, coarse: false }).furniture![0]!.x).toBe(1.85);
    expect(step("furniture-s", { x: 1, y: 0, coarse: true }).furniture![0]!.x).toBe(2);
  });
});

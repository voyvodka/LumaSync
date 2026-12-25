import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_DIMENSIONS } from "@/shared/contracts/roomMap";

import { buildFootprint, moveFootprintWall } from "../roomFootprint";
import { resizeRoomFromSide } from "../roomResize";
import { moveStructures } from "../movedStructures";
import { anchorWallItem, doorSwing } from "../roomStructures";

const room = { dimensions: DEFAULT_ROOM_DIMENSIONS };

describe("doorSwing", () => {
  // Seen from inside, facing the wall.
  it.each([
    ["the back wall", { x: 2, y: 4 }, { x: 2.5, y: 4 }, { x: 2.5, y: 3 }, { x: 2.5, y: 5 }],
    ["the right wall", { x: 5, y: 2 }, { x: 5, y: 1.5 }, { x: 4, y: 1.5 }, { x: 6, y: 1.5 }],
  ])("hangs a door in %s on its left and opens it into the room or out of it", (_wall, at, hinge, into, out) => {
    const door = { ...at, width: 1, hinge: "left" as const };
    const anchor = anchorWallItem(door, room)!;
    const opens = (swing: "in" | "out") => doorSwing({ ...door, swing }, anchor);
    expect(opens("in")).toMatchObject({ hinge, leafEnd: into });
    expect(opens("out")).toMatchObject({ hinge, leafEnd: out });
    expect(opens("in").sweep).not.toBe(opens("out").sweep);
    expect(doorSwing({ hinge: "right", swing: "in" }, anchor)).toMatchObject({ hinge: opens("in").jamb, jamb: hinge });
  });
});

describe("anchorWallItem", () => {
  it("sets an item in the wall nearest it, on the room's side", () => {
    const tv = anchorWallItem({ x: 2, y: 0.2, width: 1 }, room)!;
    expect(tv).toMatchObject({ alongX: true, at: 0, centre: 2, width: 1, inward: 1 });
    const back = anchorWallItem({ x: 2, y: 3.9, width: 1 }, room)!;
    expect(back).toMatchObject({ alongX: true, at: 4, inward: -1 });
    const right = anchorWallItem({ x: 4.8, y: 2, width: 0.9 }, room)!;
    expect(right).toMatchObject({ alongX: false, at: 5, centre: 2, inward: -1 });
  });

  it("moves an item in from a corner so its whole width fits, and cuts one wider than the wall", () => {
    expect(anchorWallItem({ x: 0.1, y: 0, width: 1 }, room)!.centre).toBeCloseTo(0.5);
    expect(anchorWallItem({ x: 2, y: 0, width: 9 }, room)!.width).toBe(5);
  });

  // In the notch of an L, the point is in front of no wall: it takes the one whose end is nearest.
  it("takes the nearest wall's end for a point in front of none", () => {
    const footprint = [
      { x: 0, y: 0 },
      { x: 3, y: 0 },
      { x: 3, y: 2 },
      { x: 5, y: 2 },
      { x: 5, y: 4 },
      { x: 0, y: 4 },
    ];
    const anchor = anchorWallItem({ x: 3.6, y: 1.2, width: 0.8 }, { dimensions: DEFAULT_ROOM_DIMENSIONS, footprint })!;
    expect([anchor.alongX, anchor.at]).toEqual([false, 3]);
    expect(anchor.inward).toBe(-1);
  });
});

describe("moveStructures", () => {
  it("moves every structure's points, a kind this build does not know included, and nothing else", () => {
    const stored = [
      { id: "c", kind: "column", x: 1, y: 1, width: 0.3, depth: 0.3 },
      { id: "b", kind: "beam", x1: 0, y1: 1, x2: 5, y2: 1, width: 0.2, dropMeters: 0.3 },
      { id: "s", kind: "skylight", x: 2, y: 2, glazing: "triple" },
      { id: "l", kind: "light", x: 3, y: 2, fixture: "pendant", kelvin: 3000 },
    ];
    expect(moveStructures(stored, { x: 0.5, y: -0.25 }, room, room)).toEqual([
      { id: "c", kind: "column", x: 1.5, y: 0.75, width: 0.3, depth: 0.3 },
      { id: "b", kind: "beam", x1: 0.5, y1: 0.75, x2: 5.5, y2: 0.75, width: 0.2, dropMeters: 0.3 },
      { id: "s", kind: "skylight", x: 2.5, y: 1.75, glazing: "triple" },
      { id: "l", kind: "light", x: 3.5, y: 1.75, fixture: "pendant", kelvin: 3000 },
    ]);
    expect(moveStructures(undefined, { x: 1, y: 1 }, room, room)).toBeUndefined();
  });

  // Left where it stood, a window on a wall pulled 3 m out is nearer another wall and jumps to it.
  it("keeps a window on its wall when that wall is pulled out or the room is resized about its middle", () => {
    const window = { id: "w", kind: "window", x: 5, y: 2, width: 1, sillMeters: 0.9, heightMeters: 1.2 };
    for (const side of ["right", "left"] as const) {
      const next = resizeRoomFromSide(room.dimensions, undefined, side, 3)!;
      const [moved] = moveStructures([window], next.shift, room, next) as [typeof window];
      expect(moved.x).toBe(8);
      expect(anchorWallItem(moved, next)).toMatchObject({ edge: 1, alongX: false, at: 8, centre: 2 });
    }
    const wider = { dimensions: { ...room.dimensions, widthMeters: 7, depthMeters: 6 } };
    const [moved] = moveStructures([window], { x: 1, y: 1 }, room, wider) as [typeof window];
    expect([moved.x, moved.y]).toEqual([7, 3]);
  });

  const picture = (x: number, y: number) => ({ id: "p", kind: "picture", x, y, width: 0.8, bottomMeters: 1.2, heightMeters: 0.6 });
  const big = { widthMeters: 6, depthMeters: 5, heightMeters: 2.5 };

  // Its own wall moved on without it, and the back wall was then the nearest.
  it("keeps a picture on an inner wall that is dragged away", () => {
    const from = { dimensions: big, footprint: buildFootprint({ kind: "L", corner: "bottomRight", width: 2.4, depth: 2 }, big)! };
    const hung = picture(3.6, 4.6);
    const { edge } = anchorWallItem(hung, from)!;
    const to = { dimensions: big, footprint: moveFootprintWall(from.footprint, big, edge, 0.5)! };
    const [moved] = moveStructures([hung], { x: 0, y: 0 }, from, to) as [typeof hung];
    expect(moved).toEqual({ ...hung, x: 4.1 });
    expect(anchorWallItem(moved, to)).toMatchObject({ edge, alongX: false, at: 4.1, centre: 4.6 });
  });

  // Left past the end of its wall, it was as near the wall pulled in, which comes first in the outline.
  it("keeps a picture on the back wall when a side wall is pulled in past it", () => {
    const from = { dimensions: { ...big, widthMeters: 4 } };
    const next = resizeRoomFromSide(from.dimensions, undefined, "right", -1)!;
    const [moved] = moveStructures([picture(3.5, 5)], next.shift, from, next) as [ReturnType<typeof picture>];
    expect(anchorWallItem(moved, next)).toMatchObject({ alongX: true, at: 5, centre: 2.6 });
  });

  // An L turned to another corner has as many walls, but not the same ones.
  it("leaves a wall item where it is when the outline's walls are no longer the same ones", () => {
    const L = (corner: "topLeft" | "bottomRight") => ({ dimensions: big, footprint: buildFootprint({ kind: "L", corner, width: 2, depth: 2 }, big)! });
    expect(moveStructures([picture(0, 4)], { x: 0, y: 0 }, L("bottomRight"), L("topLeft"))).toEqual([picture(0, 4)]);
  });
});

import { describe, expect, it } from "vitest";

import { resolveRoomFootprint, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { pullWall, roomWalls, slidShape, wallAt } from "../aboveWalls";
import { buildFootprint } from "../roomFootprint";

const dimensions = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
type Room = Pick<RoomMapConfig, "dimensions" | "footprint">;
const plain = { dimensions };
const L = { dimensions, footprint: buildFootprint({ kind: "L", corner: "bottomRight", width: 2, depth: 1.5 }, dimensions) };
const wallsOf = (room: Room) => roomWalls(resolveRoomFootprint(room), dimensions);
const PPM = 100;
const on = (room: Room, x: number, y: number) => wallAt(wallsOf(room), { x, y }, PPM);
const said = (pull: ReturnType<typeof pullWall>) => pull!.lengths.map(({ was, is }) => [was, is].map((n) => Math.round(n! * 100) / 100));

describe("the wall under the pointer", () => {
  it("is taken by the thickness it is drawn at and a little past it, and only a hair into the room", () => {
    expect(on(plain, 5.12, 2)?.side).toBe("right");
    expect(on(plain, 4.97, 2)?.side).toBe("right");
    expect(on(plain, 4.9, 2)).toBeNull();
    expect(on(plain, 5.2, 2)).toBeNull();
    expect(on(plain, 2, -0.1)?.side).toBe("top");
  });

  it("tells one inside the room's box from one on its edge, each with its own way out", () => {
    expect(on(L, 5.05, 1)?.side).toBe("right");
    // The box's edge past the cut is no wall.
    expect(on(L, 5.05, 3.5)).toBeNull();
    expect(on(L, 3.05, 3.4)).toMatchObject({ side: null, out: { x: 1, y: 0 } });
    expect(on(L, 4, 2.55)).toMatchObject({ side: null, out: { x: 0, y: 1 } });
  });
});

describe("a wall pulled", () => {
  it("widens the room by 5 cm steps, drawn where the room lies now, and says the length once", () => {
    const pull = pullWall(plain, on(plain, 5.05, 2)!, { x: 5.05, y: 2 }, { x: 5.37, y: 2.6 });
    expect(pull!.room!.dimensions).toMatchObject({ widthMeters: 5.3, depthMeters: 4 });
    expect(Math.max(...pull!.outline.map((c) => c.x))).toBeCloseTo(5.3);
    expect(said(pull)).toEqual([[5, 5.3]]);
    expect(pull!.lengths[0]!.out).toEqual({ x: 0, y: -1 });
  });

  it("takes the left and the TV wall out past nought, with what the rest moves by", () => {
    const pull = pullWall(plain, on(plain, -0.05, 2)!, { x: 0, y: 2 }, { x: -0.5, y: 2 });
    expect(Math.min(...pull!.outline.map((c) => c.x))).toBeCloseTo(-0.5);
    expect(pull!.room!.shift).toEqual({ x: 0.5, y: 0 });
    expect(pull!.lengths[0]!.at.x).toBeCloseTo(-0.5 + 5.5 * 0.22);
  });

  it("says both walls that change in a room with a cut", () => {
    const outer = pullWall(L, on(L, 5.05, 1)!, { x: 5, y: 1 }, { x: 5.5, y: 1 });
    expect(said(outer)).toEqual([[5, 5.5], [2, 2.5]]);
    const inner = pullWall(L, on(L, 3.05, 3.4)!, { x: 3, y: 3.4 }, { x: 3.4, y: 3.4 });
    expect(said(inner)).toEqual([[2, 1.6], [3, 3.4]]);
    expect(inner!.corners).toContainEqual({ x: 3.4, y: 4 });
  });

  // Told only of the last step, a fast drag past the limit stopped wherever its last good one was.
  it("lands on the last step that holds, however far the pointer went", () => {
    expect(pullWall(L, on(L, 5.05, 1)!, { x: 5, y: 1 }, { x: 0.5, y: 1 })!.room!.dimensions.widthMeters).toBeCloseTo(3.1);
    expect(pullWall(L, on(L, 3.05, 3.4)!, { x: 3, y: 3.4 }, { x: 9, y: 3.4 })!.corners).toContainEqual({ x: 4.9, y: 4 });
    expect(pullWall(plain, on(plain, 5.05, 2)!, { x: 5, y: 2 }, { x: 5.02, y: 2 })).toBeNull();
  });
});

describe("a cut slid", () => {
  it("says what is left of its wall to each side", () => {
    const { outline, lengths } = slidShape({ kind: "U", side: "bottom", width: 1, depth: 1, offset: 1.5 }, dimensions);
    expect(outline).toHaveLength(8);
    expect(lengths.map((l) => l.is)).toEqual([1.5, 2.5].map((n) => expect.closeTo(n)));
    expect(slidShape({ kind: "L", corner: "topLeft", width: 2, depth: 1.5 }, dimensions).lengths).toEqual([]);
  });
});

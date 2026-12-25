import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type FurniturePlacement, type RoomMapConfig, type RoomStructure } from "@/shared/contracts/roomMap";

import { floorSpot } from "../floorSpot";
import { boxInside } from "../insideWalls";
import { buildFootprint } from "../roomFootprint";

const dimensions = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const room = (over: Partial<RoomMapConfig> = {}): RoomMapConfig => ({ ...DEFAULT_ROOM_MAP, dimensions, ...over });
const block = (id: string, x: number, y: number, width: number, height: number): FurniturePlacement => ({ id, type: "storage", x, y, width, height });
const column = (x: number, y: number): RoomStructure => ({ id: "c", kind: "column", x, y, width: 0.4, depth: 0.4 });
const boxOf = ({ x, y }: { x: number; y: number }, w: number, h: number) => ({ x0: x, x1: x + w, y0: y, y1: y + h });
const meets = (a: ReturnType<typeof boxOf>, b: ReturnType<typeof boxOf>) => a.x0 < b.x1 - 1e-6 && a.x1 > b.x0 + 1e-6 && a.y0 < b.y1 - 1e-6 && a.y1 > b.y0 + 1e-6;

describe("floorSpot", () => {
  it("takes the free floor nearest the middle, clear of a column too", () => {
    expect(floorSpot(room(), 1, 1, [])).toEqual({ x: 2, y: 1.5 });
    const config = room({ structures: [column(2.5, 2)] });
    expect(meets(boxOf(floorSpot(config, 1, 1, []), 1, 1), boxOf({ x: 2.3, y: 1.8 }, 0.4, 0.4))).toBe(false);
  });

  it("does not lie across a notch narrower than itself", () => {
    const footprint = buildFootprint({ kind: "U", side: "top", width: 0.4, depth: 2.6, offset: 2.3 }, dimensions)!;
    expect(boxInside(boxOf(floorSpot(room({ footprint }), 2, 1, []), 2, 1), footprint)).toBe(true);
  });

  it("goes over what stands there in a full room: its middle, then a step past the last one put there", () => {
    const full = block("a", 0, 0, 5, 4);
    expect(floorSpot(room({ furniture: [full] }), 1, 1, [full])).toEqual({ x: 2, y: 1.5 });
    const second = floorSpot(room({ furniture: [full, block("b", 2, 1.5, 1, 1)] }), 1, 1, [full]);
    expect([second.x, second.y]).toEqual([expect.closeTo(2.3), expect.closeTo(1.8)]);
  });

  it("stays within the walls of a full room with a cut corner, and off its column", () => {
    const footprint = buildFootprint({ kind: "L", corner: "topLeft", width: 3, depth: 2.4 }, dimensions)!;
    const full = block("a", 0, 0, 5, 4);
    const config = room({ footprint, furniture: [full], structures: [column(3.8, 2.6)] });
    const spot = boxOf(floorSpot(config, 1, 1, [full]), 1, 1);
    expect(boxInside(spot, footprint)).toBe(true);
    expect(meets(spot, boxOf({ x: 3.6, y: 2.4 }, 0.4, 0.4))).toBe(false);
  });

  it("finds the one place it fits, between two of the steps it looks in", () => {
    const footprint = buildFootprint({ kind: "L", corner: "topLeft", width: 3.95, depth: 2.95 }, dimensions)!;
    const spot = floorSpot(room({ footprint, structures: [column(0.5, 3.5), column(4.5, 0.5), column(2.5, 3.5)] }), 1.04, 3, []);
    expect(boxInside(boxOf(spot, 1.04, 3), footprint)).toBe(true);
  });

  it("has its middle in a room too narrow for it", () => {
    const footprint = buildFootprint({ kind: "L", corner: "topLeft", width: 4.6, depth: 3.6 }, dimensions)!;
    const { x, y } = floorSpot(room({ footprint }), 1, 1, []);
    expect(boxInside(boxOf({ x: x + 0.5, y: y + 0.5 }, 0, 0), footprint)).toBe(true);
  });
});

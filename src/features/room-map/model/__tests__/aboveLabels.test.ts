import { describe, expect, it } from "vitest";

import { CHIP_PX, placeHeights, placeWallName } from "../aboveLabels";
import type { StripMark } from "../aboveMarks";

const strip = (over: Partial<StripMark> & { id: string }): StripMark & { width: number } => ({ points: [{ x: 1, y: 2 }, { x: 3, y: 2 }], pole: null, low: 1, high: 1, behind: false, outward: null, width: 60, ...over });

describe("placeHeights", () => {
  it("stands past the wall the strip is on, by its longest run", () => {
    const at = placeHeights([strip({ id: "a", points: [{ x: 4, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 3 }], outward: { x: 1, y: 0 } })], 100).get("a")!;
    expect(at.left).toBeGreaterThanOrEqual(510);
    expect(at.top + CHIP_PX / 2).toBe(150);
  });

  it("stands under a run on the floor", () => {
    const at = placeHeights([strip({ id: "a" })], 100).get("a")!;
    expect([at.left + at.width / 2, at.top > 200]).toEqual([200, true]);
  });

  it("goes along its run where another height stands already, and never over it", () => {
    const boxes = [...placeHeights([strip({ id: "a" }), strip({ id: "b" }), strip({ id: "c" })], 100).values()];
    expect(new Set(boxes.map((b) => b.left)).size).toBe(3);
    expect(new Set(boxes.map((b) => b.top)).size).toBe(1);
  });
});

describe("placeWallName", () => {
  it("is over the wall's middle, and at an end while a height stands there", () => {
    expect(placeWallName(0, 500, 60, -30, [])).toBe(220);
    expect(placeWallName(0, 500, 60, -30, [{ left: 200, top: -35, width: 80, height: 20 }])).toBe(440);
  });
});

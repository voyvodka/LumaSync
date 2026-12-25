import { describe, expect, it } from "vitest";

import { onPlan, planPatch, planRect, pulledCorner } from "../floorPlan";

const SIZE = { width: 1600, height: 800 };
const layer = { id: "p", path: "p.png", label: "p", offsetX: -80, offsetY: 40, scale: 0.4 };

describe("a floor plan's place", () => {
  it("is read at 80 of the picture's pixels to a metre, as every room stores it", () => {
    expect(planRect(layer, SIZE)).toEqual({ x: -1, y: 0.5, width: 8, depth: 4 });
    expect(planRect({ ...layer, scaleX: 0.2, scaleY: 0.3 }, SIZE)).toMatchObject({ width: 4, depth: 3 });
  });

  it("is written back the same, its scale only where a corner was pulled", () => {
    const rect = planRect(layer, SIZE);
    expect(planPatch({ ...rect, x: 0 }, SIZE, false)).toEqual({ offsetX: 0, offsetY: 40 });
    expect(planPatch(rect, SIZE, true)).toEqual({ offsetX: -80, offsetY: 40, scaleX: 0.4, scaleY: 0.4 });
  });

  it("holds the points on it", () => {
    const rect = planRect(layer, SIZE);
    expect([onPlan(rect, { x: -0.9, y: 0.6 }), onPlan(rect, { x: 7.1, y: 1 }), onPlan(rect, { x: 1, y: 0.4 })]).toEqual([true, false, false]);
  });
});

describe("a corner pulled", () => {
  const from = { x: 1, y: 1, width: 4, depth: 2 };

  it("keeps the proportions and the opposite corner", () => {
    expect(pulledCorner(from, "se", 2, 1, SIZE, true)).toEqual({ x: 1, y: 1, width: 6, depth: 3 });
    expect(pulledCorner(from, "nw", 2, 1, SIZE, true)).toEqual({ x: 3, y: 2, width: 2, depth: 1 });
  });

  it("goes each way by itself where the proportions are free", () => {
    expect(pulledCorner(from, "ne", 1, -1, SIZE, false)).toEqual({ x: 1, y: 0, width: 5, depth: 3 });
  });

  it("stops at a twentieth of the picture, past which nothing could be taken hold of", () => {
    expect(pulledCorner(from, "se", -9, -9, SIZE, true)).toEqual({ x: 1, y: 1, width: 1, depth: 0.5 });
    expect(pulledCorner(from, "nw", 9, 9, SIZE, false)).toEqual({ x: 4, y: 2.5, width: 1, depth: 0.5 });
  });
});

import { describe, expect, it } from "vitest";

import { defaultStart, holdStart, pickCorner, restoreStart, stripOrder, type StartPoint, type StripShape } from "../startPoint";

const loop: StripShape = { counts: { top: 50, right: 32, bottom: 50, left: 32 }, gap: 0 };
const stand: StripShape = { counts: { top: 50, right: 32, bottom: 41, left: 32 }, gap: 8 };

describe("picking", () => {
  it("defaults to the loop's bottom-left, clockwise, and an open strip's first end", () => {
    expect(defaultStart(loop)).toEqual({ led: { edge: "left", k: 0 }, direction: "cw" });
    expect(defaultStart(stand)).toEqual({ led: { edge: "bottom", k: 20 }, direction: "cw" });
  });

  it("the same corner again turns the strip round without leaving the corner", () => {
    const first = pickCorner(loop, "bl", { led: { edge: "top", k: 3 }, direction: "cw" });
    expect(first).toEqual({ led: { edge: "left", k: 0 }, direction: "cw" });
    expect(pickCorner(loop, "bl", first)).toEqual({ led: { edge: "bottom", k: 49 }, direction: "ccw" });
  });
});

describe("order and counts changing", () => {
  it("lights the strip clockwise or back from LED #1", () => {
    const cw = stripOrder(loop, { led: { edge: "left", k: 0 }, direction: "cw" });
    expect(cw[1]).toMatchObject({ edge: "left", k: 1 });
    const ccw = stripOrder(loop, { led: { edge: "left", k: 0 }, direction: "ccw" });
    expect(ccw[1]).toMatchObject({ edge: "bottom", k: 49 });
    expect(cw).toHaveLength(164);
  });

  it("an end or an edge's last LED stays that when counts change", () => {
    const last: StartPoint = { led: { edge: "top", k: 49 }, direction: "cw" };
    const grown: StripShape = { ...loop, counts: { ...loop.counts, top: 60 } };
    expect(restoreStart(grown, last, holdStart(loop, last)).led).toEqual({ edge: "top", k: 59 });
    const end: StartPoint = { led: { edge: "bottom", k: 20 }, direction: "cw" };
    const wider: StripShape = { ...stand, counts: { ...stand.counts, bottom: 45 } };
    expect(restoreStart(wider, end, holdStart(stand, end)).led).toEqual({ edge: "bottom", k: 22 });
  });
});

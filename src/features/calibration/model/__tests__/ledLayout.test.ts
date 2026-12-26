import { describe, expect, it } from "vitest";

import { distribute, draftFromCounts, isLinked, keyForEdge, minTotal, setCount, setStand, toggleEdge, toggleLink, type LayoutDraft } from "../ledLayout";
import { sumSegmentCounts } from "../contracts";

const MON = { width: 3600, height: 2338 };
const four = () => draftFromCounts({ top: 50, right: 32, bottom: 50, left: 32 }, 0);
const stand = (): LayoutDraft => setStand(four(), true);

describe("edges", () => {
  it("putting an edge out touches only that edge, and it comes back with its count", () => {
    const d = { ...four(), counts: { top: 50, right: 32, bottom: 40, left: 32 } };
    const off = toggleEdge(d, "bottom", false, MON);
    expect(off.counts).toEqual({ top: 50, right: 32, bottom: 0, left: 32 });
    expect(toggleEdge(off, "bottom", true, MON).counts.bottom).toBe(40);
  });
});

describe("stand", () => {
  it("nothing moves another edge: top 60, bottom 60 with a gap of 10", () => {
    const d = setCount(setCount(stand(), "tb", 60, MON), "gap", 10, MON);
    expect(d.counts).toMatchObject({ top: 60, bottom: 60 });
    expect(setCount(d, "gap", 30, MON).counts.bottom).toBe(60);
    const apart = toggleLink(d, "tb");
    expect(setCount(apart, "top", 70, MON).counts.bottom).toBe(60);
  });
});

describe("links", () => {
  it("the chain splits a pair, and joins it again at the top or right edge's count", () => {
    const apart = setCount(toggleLink(four(), "lr"), "left", 20, MON);
    expect(keyForEdge(apart, "left")).toBe("left");
    expect(toggleLink(apart, "lr").counts).toMatchObject({ left: 32, right: 32 });
  });
});

describe("distribute", () => {
  it("always adds up to the total and keeps linked pairs equal", () => {
    for (let total = 4; total <= 400; total += 1) {
      const d = distribute(four(), total, MON);
      expect(sumSegmentCounts(d.counts)).toBe(total);
      if (total % 2 === 0) {
        expect(d.counts.left).toBe(d.counts.right);
        expect(d.counts.top).toBe(d.counts.bottom);
      }
    }
  });

  it("with a stand it adds up, keeps the gap, and an odd strip lengthens a side", () => {
    for (const s of [stand(), toggleLink(stand(), "tb")]) {
      for (let total = minTotal(s); total <= 300; total += 1) {
        const d = distribute(s, total, MON);
        expect(sumSegmentCounts(d.counts)).toBe(total);
        expect(d.gap).toBe(8);
        if (isLinked(s, "tb")) expect(d.counts.top).toBe(d.counts.bottom);
      }
    }
  });

  it("refuses a total the edges cannot hold", () => {
    const s = stand();
    expect(distribute(s, minTotal(s) - 1, MON)).toBe(s);
  });
});

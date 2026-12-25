import { describe, expect, it } from "vitest";

import { packChips } from "../packChips";

const chips = (...widths: number[]) => widths.map((width, i) => ({ id: String(i + 1), width }));

describe("packChips", () => {
  it("keeps one row for what fits in one", () => {
    expect(packChips(chips(80, 80), 296, 6, 60)).toEqual({ rows: [["1", "2"]], more: false });
    expect(packChips([], 296, 6, 60)).toEqual({ rows: [[]], more: false });
  });

  it("fills two rows to the edge, with no room kept, when every chip is in them", () => {
    expect(packChips(chips(92, 92, 100, 92, 92, 100), 296, 6, 60)).toEqual({
      rows: [["1", "2", "3"], ["4", "5", "6"]],
      more: false,
    });
  });

  it("leaves room for the way to the rest once a third row would be needed", () => {
    const { rows, more } = packChips(chips(92, 92, 100, 92, 92, 100, 40), 296, 6, 60);
    expect(rows).toEqual([["1", "2", "3"], ["4", "5"]]);
    expect(more).toBe(true);
  });

  it("starts the second row with the way to the rest alone when the next chip has no room beside it", () => {
    expect(packChips(chips(200, 280, 50), 296, 6, 60)).toEqual({ rows: [["1"], []], more: true });
  });

  it("never cuts the order: a small chip does not jump over a big one", () => {
    const { rows } = packChips(chips(200, 200, 40, 200), 296, 6, 60);
    expect(rows.flat()).toEqual(["1", "2"]);
  });
});

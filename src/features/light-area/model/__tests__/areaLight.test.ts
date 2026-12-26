import { describe, expect, it } from "vitest";

// `what_is_drawn_of_a_light_is_what_it_reads` in `sampling/soft.rs` reads this file over the sampler itself.
import cases from "../../../../../src-tauri/src/commands/lighting_mode/sampling/soft_weight.json";
import { PICTURE_CELLS, weightAt } from "../areaLight";

const { COLS, ROWS } = PICTURE_CELLS;

describe("the part of the picture a light takes its colour from", () => {
  it.each(cases)("weighs as the light reads it: $name", ({ cells, aspect, ...area }) => {
    const of = (col: number, row: number) => weightAt(area, aspect, (col + 0.5) / COLS, (row + 0.5) / ROWS);
    let all = 0;
    for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) all += of(col, row);
    for (const { col, row, share } of cells) expect(of(col, row) / all).toBeCloseTo(share, 6);
  });
});

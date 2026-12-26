import { describe, expect, it } from "vitest";

// `what_is_drawn_of_a_light_is_what_it_reads` in `sampling/soft.rs` reads this file over the sampler itself.
import cases from "../../../../../src-tauri/src/commands/lighting_mode/sampling/soft_weight.json";
import { lightOf, PICTURE_CELLS, veilOf, weightAt } from "../areaLight";

const { COLS, ROWS } = PICTURE_CELLS;
const look = { x: 0.25, y: 0.5, reach: 0.4, share: 0.8 };
const at = (light: Float32Array, col: number, row: number) => light[row * COLS + col]!;

describe("the part of the picture a light takes its colour from", () => {
  it.each(cases)("weighs as the light reads it: $name", ({ cells, aspect, ...area }) => {
    const of = (col: number, row: number) => weightAt(area, aspect, (col + 0.5) / COLS, (row + 0.5) / ROWS);
    let all = 0;
    for (let row = 0; row < ROWS; row++) for (let col = 0; col < COLS; col++) all += of(col, row);
    for (const { col, row, share } of cells) expect(of(col, row) / all).toBeCloseTo(share, 6);
  });

  it("is lit most at its middle, and nowhere less than what the whole picture gives", () => {
    const light = lightOf([look], 16 / 9, COLS, ROWS);
    expect(Math.max(...light)).toBe(1);
    expect(at(light, 7, 8)).toBeGreaterThan(at(light, 14, 8));
    expect(at(light, 31, 0)).toBeGreaterThan(0);
    // By itself, a light is dark where it does not look.
    expect(at(lightOf([{ ...look, share: 1 }], 16 / 9, COLS, ROWS), 31, 0)).toBe(0);
    // One far off takes nearly all of it from the whole picture.
    expect(at(lightOf([{ ...look, share: 0.2 }], 16 / 9, COLS, ROWS), 31, 0)).toBeGreaterThan(at(light, 31, 0) * 2);
  });

  it("is the mean of its parts for a lamp of several", () => {
    const parts = [{ ...look, x: 0 }, { ...look, x: 1 }];
    const light = lightOf(parts, 16 / 9, COLS, ROWS);
    expect(at(light, 0, 8)).toBeCloseTo(at(light, 31, 8), 5);
    expect(at(light, 0, 8)).toBeGreaterThan(at(light, 15, 8));
  });

  it("is seen through a veil that takes away the light and not the code", () => {
    const [half, all, none] = veilOf(Float32Array.of(0.5, 1, 0));
    expect((1 - half!) ** 2.2).toBeCloseTo(0.5, 5);
    expect([all, none]).toEqual([0, 1]);
  });
});

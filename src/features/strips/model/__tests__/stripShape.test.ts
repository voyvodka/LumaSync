import { describe, expect, it } from "vitest";

import type { LedCalibrationConfig, LedSegmentKey } from "@/shared/contracts/calibration";

// Read by `cargo test` too: every start and direction, with and without a stand gap, in the order Rust lights them.
import golden from "../../../calibration/model/__tests__/ledScreenGeometry.golden.json";
import { stripShape, TAPE_INSET_M } from "../stripShape";

const layout = (top: number, right: number, bottom: number, left: number, more: Partial<LedCalibrationConfig> = {}): LedCalibrationConfig => ({
  counts: { top, right, bottom, left },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "subtle",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: top + right + bottom + left,
  ...more,
});
/** 27 inches at 16:9. */
const screen = { width: 0.598, height: 0.336 };

describe("stripShape — the order and place of each LED", () => {
  const cases = golden.cases as unknown as { name: string; config: LedCalibrationConfig; leds: [LedSegmentKey, number, number, number][] }[];

  it.each(cases.map((c) => [c.name, c] as const))("lights in Rust's order, each LED within half a pitch of where it samples: %s", (_name, { config, leds }) => {
    const { counts } = config;
    const pitches = (edge: LedSegmentKey) => counts[edge] + (edge === "bottom" && counts.bottom >= 2 ? config.bottomMissing : 0);
    const shape = stripShape(config, { width: 1 + 2 * TAPE_INSET_M, height: 1 + 2 * TAPE_INSET_M });
    expect(shape.leds.map((led) => led.edge)).toEqual(leds.map(([edge]) => edge));
    shape.leds.forEach((led, i) => {
      const [edge, , x, y] = leds[i]!;
      const half = 0.5 / Math.max(pitches(edge), 1) + 1e-9;
      expect(Math.abs(led.x + 0.5 - x)).toBeLessThanOrEqual(half);
      expect(Math.abs(0.5 - led.y - y)).toBeLessThanOrEqual(half);
    });
    expect(shape.runs.reduce((n, run) => n + run.leds, 0)).toBe(leds.length);
  });
});

describe("stripShape — the runs", () => {
  it("leaves the stand's gap without LEDs, with the cable across it unless the strip starts there", () => {
    const gap = { bottomMissing: 8 };
    const over = stripShape(layout(34, 18, 26, 18, { ...gap, startAnchor: "top-start" }), screen);
    const sides = over.runs.filter((r) => r.edge === "bottom");
    expect(sides.map((r) => r.leds)).toEqual([13, 13]);
    const wide = (8 * (screen.width - 2 * TAPE_INSET_M)) / 34;
    expect(sides[0]!.x1 - sides[1]!.x0).toBeCloseTo(wide);
    expect(over.cables).toHaveLength(1);
    expect(over.cables[0]![0]![0] - over.cables[0]![1]![0]).toBeCloseTo(wide);
    expect(stripShape(layout(34, 18, 26, 18, { ...gap, startAnchor: "bottom-gap-left" }), screen).cables).toEqual([]);
  });
});

describe("stripShape — what is left over", () => {
  const shape = (spare: number, more: Partial<LedCalibrationConfig> = {}, tv = screen, ledsPerMeter: number | undefined = 60) =>
    stripShape(layout(34, 18, 34, 18, more), tv, { ledsPerMeter, spare });

  it("folds every LED of it to and fro at the tape's own pitch, and nothing of the layout moves", () => {
    const { spare, leds, runs } = shape(76);
    expect(spare.reduce((sum, row) => sum + row.leds, 0)).toBe(76);
    for (const row of spare) expect(Math.abs(row.x1 - row.x0)).toBeCloseTo(row.leds / 60, 6);
    const ways = spare.map((row) => Math.sign(row.x1 - row.x0));
    expect(ways.every((way, i) => i === 0 || way === -ways[i - 1]!)).toBe(true);
    expect({ leds, runs }).toEqual({ leds: shape(0).leds, runs: shape(0).runs });
    expect(shape(0).spare).toEqual([]);
  });
});

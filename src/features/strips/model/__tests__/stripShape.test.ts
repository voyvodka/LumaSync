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
const [W, H] = [screen.width - 2 * TAPE_INSET_M, screen.height - 2 * TAPE_INSET_M];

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
  it("goes round four sides, seen from the front, just inside the panel", () => {
    const { runs, cables } = stripShape(layout(34, 18, 34, 18, { startAnchor: "bottom-start" }), screen);
    expect(runs.map((r) => [r.edge, r.leds])).toEqual([["bottom", 34], ["left", 18], ["top", 34], ["right", 18]]);
    const near = (n: number) => expect.closeTo(n, 6);
    expect(runs[0]).toMatchObject({ x0: near(W / 2), y0: near(-H / 2), x1: near(-W / 2), y1: near(-H / 2) });
    expect(runs[1]).toMatchObject({ x0: near(-W / 2), y0: near(-H / 2), x1: near(-W / 2), y1: near(H / 2) });
    expect(cables).toEqual([]);
  });

  it("puts no tape on an edge without LEDs, and a cable only where the strip has to cross one", () => {
    const three = stripShape(layout(73, 41, 0, 41, { startAnchor: "left-start" }), screen);
    expect(three.runs.map((r) => r.edge)).toEqual(["left", "top", "right"]);
    expect(three.cables).toEqual([]);
    // The same three sides fed from the top left: the way from the right side to the left runs under the picture.
    const crossed = stripShape(layout(73, 41, 0, 41), screen);
    expect(crossed.runs.map((r) => r.edge)).toEqual(["top", "right", "left"]);
    expect(crossed.cables).toHaveLength(1);
    for (const [, y] of crossed.cables[0]!) expect(y).toBeCloseTo(-H / 2);
  });

  it("leaves the stand's gap without LEDs, with the cable across it unless the strip starts there", () => {
    const gap = { bottomMissing: 8 };
    const over = stripShape(layout(34, 18, 26, 18, { ...gap, startAnchor: "top-start" }), screen);
    const sides = over.runs.filter((r) => r.edge === "bottom");
    expect(sides.map((r) => r.leds)).toEqual([13, 13]);
    const wide = (8 * W) / 34;
    expect(sides[0]!.x1 - sides[1]!.x0).toBeCloseTo(wide);
    expect(over.cables).toHaveLength(1);
    expect(over.cables[0]![0]![0] - over.cables[0]![1]![0]).toBeCloseTo(wide);
    expect(stripShape(layout(34, 18, 26, 18, { ...gap, startAnchor: "bottom-gap-left" }), screen).cables).toEqual([]);
  });

  it("runs the other way round when the layout does", () => {
    const { runs } = stripShape(layout(34, 18, 34, 18, { startAnchor: "top-end", direction: "ccw" }), screen);
    expect(runs.map((r) => r.edge)).toEqual(["top", "left", "bottom", "right"]);
    expect(runs[0]!.x0).toBeGreaterThan(runs[0]!.x1);
  });

  it("gives a tape of a known density its own length, centred, and no more than the edge", () => {
    const length = (perMetre?: number) => {
      const top = stripShape(layout(20, 0, 0, 0), screen, { ledsPerMeter: perMetre }).runs[0]!;
      expect(top.x0 + top.x1).toBeCloseTo(0);
      return top.x1 - top.x0;
    };
    expect(length(60)).toBeCloseTo(20 / 60);
    expect(length(30)).toBeCloseTo(W);
    expect(length()).toBeCloseTo(W);
  });

  it("is nothing for a layout with no LEDs", () => {
    expect(stripShape(layout(0, 0, 0, 0), screen)).toEqual({ leds: [], runs: [], cables: [], spare: [] });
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

  it.each([
    ["top left, off the middle", { startAnchor: "top-start" as const }, [-1, 1]],
    ["bottom right", { startAnchor: "bottom-start" as const, direction: "ccw" as const }, [1, -1]],
    ["bottom left", { startAnchor: "left-start" as const }, [-1, -1]],
  ])("beside the last LED: %s", (_name, more, [sx, sy]) => {
    const { spare, runs } = shape(76, more);
    const last = runs[runs.length - 1]!;
    expect([Math.sign(last.x1), Math.sign(last.y1)]).toEqual([sx, sy]);
    const xs = spare.flatMap((row) => [row.x0, row.x1]);
    const ys = spare.map((row) => row.y0);
    expect(xs.every((x) => Math.sign(x) === sx && Math.abs(x) > 0.05 && Math.abs(x) < W / 2)).toBe(true);
    expect(Math.sign(ys[0]!)).toBe(sy);
    expect(ys.every((y) => Math.abs(y) < H / 2)).toBe(true);
  });

  // A strip that starts at the stand ends at it too, right before the case.
  it("keeps off the screen's middle where the strip ends there", () => {
    const { spare, runs } = stripShape(layout(34, 18, 26, 18, { bottomMissing: 8, startAnchor: "bottom-gap-left" }), screen, { ledsPerMeter: 60, spare: 76 });
    const last = runs[runs.length - 1]!;
    expect(Math.abs(last.x1)).toBeLessThan(0.08);
    for (const { x0, x1 } of spare) {
      expect(Math.sign(x0)).toBe(Math.sign(last.x1));
      expect(Math.min(Math.abs(x0), Math.abs(x1))).toBeGreaterThan(0.15 * screen.width);
    }
  });

  // Four metres and more over behind a small screen, and one whose density nobody said.
  it("stays inside the outline however much it is", () => {
    for (const [leds, density] of [[1, 60], [600, 144], [300, 30], [900, undefined]] as const) {
      const { spare } = shape(leds, {}, screen, density);
      expect(spare.reduce((sum, row) => sum + row.leds, 0)).toBe(leds);
      expect(spare.every((row) => Math.abs(row.y0) < H / 2)).toBe(true);
    }
  });
});

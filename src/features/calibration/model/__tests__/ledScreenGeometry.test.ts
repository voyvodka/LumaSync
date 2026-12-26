/**
 * The strip's order shared with the backend. `ledScreenGeometry.golden.json`
 * is also read by `led_screen_geometry_matches_the_shared_golden_fixture` in
 * src-tauri/src/commands/led_calibration.rs, so `buildLedSequence` and
 * `build_led_sequence` are held to one answer. Where each LED samples is held to
 * it by `stripShape.test.ts`.
 */

import { describe, expect, it } from "vitest";

import type { LedCalibrationConfig, LedSegmentKey } from "@/features/calibration/model/contracts";
import { buildLedSequence } from "../indexMapping";
import golden from "./ledScreenGeometry.golden.json";

type GoldenLed = [LedSegmentKey, number, number, number];

interface GoldenCase {
  name: string;
  config: LedCalibrationConfig;
  leds: GoldenLed[];
}

const cases = golden.cases as unknown as GoldenCase[];

describe("LED screen geometry — shared golden fixture", () => {
  it("covers every start anchor in both directions, a bottom gap and uneven counts", () => {
    const anchors = new Set(cases.map((c) => `${c.config.startAnchor}/${c.config.direction}`));
    for (const anchor of [
      "top-start",
      "top-end",
      "right-start",
      "right-end",
      "bottom-start",
      "bottom-end",
      "bottom-gap-right",
      "bottom-gap-left",
      "left-start",
      "left-end",
    ]) {
      expect(anchors.has(`${anchor}/cw`)).toBe(true);
      expect(anchors.has(`${anchor}/ccw`)).toBe(true);
    }
    expect(cases.some((c) => c.config.bottomMissing > 0)).toBe(true);
    expect(
      cases.some((c) => new Set(Object.values(c.config.counts)).size === 4),
    ).toBe(true);
  });

  it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, golden) => {
    const sequence = buildLedSequence(golden.config);
    expect(sequence).toHaveLength(golden.leds.length);
    sequence.forEach((item, stripIndex) => {
      const [segment, localIndex] = golden.leds[stripIndex]!;
      const where = `strip LED #${stripIndex}`;
      expect({ segment: item.segment, localIndex: item.localIndex }, where).toEqual({
        segment,
        localIndex,
      });
    });
  });
});

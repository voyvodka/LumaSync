import { describe, expect, it } from "vitest";

import {
  normalizeLedCalibrationConfig,
  normalizeStartAnchor,
  sumSegmentCounts,
} from "../contracts";

describe("normalizeLedCalibrationConfig", () => {
  it("normalizes a well-formed config and derives totalLeds from sum", () => {
    const result = normalizeLedCalibrationConfig({
      templateId: "monitor-27-16-9",
      counts: { top: 36, right: 22, bottom: 34, left: 22 },
      bottomMissing: 2,
      cornerOwnership: "horizontal",
      visualPreset: "vivid",
      startAnchor: "top-start",
      direction: "cw",
      totalLeds: 9999, // should be recomputed, not trusted
    });

    expect(result).toBeDefined();
    expect(result?.totalLeds).toBe(114);
    expect(result?.totalLeds).toBe(sumSegmentCounts(result!.counts));
  });

  it("keeps a stand gap wider than the bottom edge, and drops one with no bottom edge", () => {
    const base = {
      cornerOwnership: "horizontal",
      visualPreset: "vivid",
      startAnchor: "top-start",
      direction: "cw",
    };
    const wide = normalizeLedCalibrationConfig({ ...base, counts: { top: 10, right: 5, bottom: 4, left: 5 }, bottomMissing: 9 });
    expect(wide?.bottomMissing).toBe(9);
    const none = normalizeLedCalibrationConfig({ ...base, counts: { top: 10, right: 5, bottom: 0, left: 5 }, bottomMissing: 9 });
    expect(none?.bottomMissing).toBe(0);
  });

  describe("startLocalIndex", () => {
    const withStart = (startAnchor: string, startLocalIndex: unknown, bottomMissing = 0) =>
      normalizeLedCalibrationConfig({
        counts: { top: 10, right: 5, bottom: 8, left: 5 },
        bottomMissing,
        cornerOwnership: "horizontal",
        visualPreset: "vivid",
        startAnchor,
        startLocalIndex,
        direction: "cw",
      });

    it("keeps a mid-edge start and anchors it to the nearer end", () => {
      expect(withStart("top-start", 3)).toMatchObject({ startAnchor: "top-start", startLocalIndex: 3 });
      expect(withStart("top-start", 7)).toMatchObject({ startAnchor: "top-end", startLocalIndex: 7 });
    });
  });

  it("floors fractional counts and rejects negative values to zero", () => {
    const result = normalizeLedCalibrationConfig({
      counts: { top: 10.9, right: -4, bottom: 0, left: 5 },
      bottomMissing: -1,
      cornerOwnership: "horizontal",
      visualPreset: "vivid",
      startAnchor: "top-start",
      direction: "cw",
    });

    expect(result?.counts).toEqual({ top: 10, right: 0, bottom: 0, left: 5 });
    expect(result?.bottomMissing).toBe(0);
  });

  it("migrates legacy bottomLeft+bottomRight counts into a single bottom edge", () => {
    const result = normalizeLedCalibrationConfig({
      counts: { top: 10, right: 6, bottomLeft: 8, bottomRight: 12, left: 6 },
      bottomMissing: 0,
      cornerOwnership: "horizontal",
      visualPreset: "vivid",
      startAnchor: "top-start",
      direction: "cw",
    });

    expect(result?.counts.bottom).toBe(20);
    expect(result?.counts.top).toBe(10);
  });
});

describe("healStartAnchor (via normalizeLedCalibrationConfig)", () => {
  it("moves the anchor to the first non-zero edge when its current edge is disabled", () => {
    const result = normalizeLedCalibrationConfig({
      counts: { top: 0, right: 12, bottom: 0, left: 0 },
      bottomMissing: 0,
      cornerOwnership: "horizontal",
      visualPreset: "vivid",
      startAnchor: "top-start",
      direction: "cw",
    });

    expect(result?.startAnchor).toBe("right-start");
  });
});

describe("normalizeStartAnchor", () => {
  it("maps legacy bottom-left / bottom-right anchors onto the new gap-free anchor set", () => {
    expect(normalizeStartAnchor("bottom-left-start")).toBe("bottom-end");
    expect(normalizeStartAnchor("bottom-left-end")).toBe("bottom-end");
    expect(normalizeStartAnchor("bottom-right-start")).toBe("bottom-start");
    expect(normalizeStartAnchor("bottom-right-end")).toBe("bottom-start");
  });
});

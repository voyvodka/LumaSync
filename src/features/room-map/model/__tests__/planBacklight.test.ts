import { describe, expect, it } from "vitest";

import type { LedSegmentCounts } from "@/shared/contracts/calibration";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { planBacklight } from "../planBacklight";

const saved = (counts: LedSegmentCounts, bottomMissing = 0): LedStrip[] => [
  {
    id: "x",
    enabled: true,
    transport: { kind: "serial", portName: "COM3" },
    hardware: {},
    layout: { counts, bottomMissing, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 0 },
  },
];
const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  tvAnchor: { x: 1, y: 0.1, width: 1.232, height: 0.06 },
  usbStrips: [{ stripId: "s", portName: "COM3", startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 100 }],
};
const near = (n: number) => expect.closeTo(n, 6);

describe("planBacklight", () => {
  it("shows the top's LEDs across the screen, and the bottom's round its gap where the top has none", () => {
    expect(planBacklight(config, saved({ top: 34, right: 18, bottom: 34, left: 18 }))).toMatchObject({ stripId: "s", x: near(1.616), y: near(0.13), bend: 0, runs: [{ from: near(-0.6), to: near(0.6), leds: 34 }] });
    expect(planBacklight(config, saved({ top: 0, right: 18, bottom: 20, left: 18 }, 10))!.runs).toEqual([
      { from: near(-0.6), to: near(-0.2), leds: 10 },
      { from: near(0.2), to: near(0.6), leds: 10 },
    ]);
  });

  it("shows two sides alone as one LED each", () => {
    expect(planBacklight(config, saved({ top: 0, right: 18, bottom: 0, left: 18 }))!.runs).toEqual([
      { from: near(-0.606), to: near(-0.594), leds: 1 },
      { from: near(0.594), to: near(0.606), leds: 1 },
    ]);
  });

  it("bends with a curved monitor", () => {
    const wide = { ...config, tvAnchor: { ...config.tvAnchor!, screenKind: "monitor" as const, screenAspect: "21:9" as const } };
    expect(planBacklight(wide, saved({ top: 34, right: 18, bottom: 34, left: 18 }))!.bend).toBeGreaterThan(0.05);
  });

  it("is nothing without a layout, a screen, or a strip behind it", () => {
    const layout = saved({ top: 34, right: 18, bottom: 34, left: 18 });
    expect(planBacklight(config, [])).toBeNull();
    expect(planBacklight({ ...config, tvAnchor: undefined }, layout)).toBeNull();
    expect(planBacklight({ ...config, usbStrips: [{ ...config.usbStrips[0]!, mountHeightMeters: 0.5 }] }, layout)).toBeNull();
  });
});

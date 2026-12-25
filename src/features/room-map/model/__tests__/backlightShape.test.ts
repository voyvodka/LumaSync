import { describe, expect, it } from "vitest";

import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { backlightShape } from "../backlightShape";

const saved: LedStrip[] = [
  {
    id: "x",
    enabled: true,
    transport: { kind: "serial", portName: "COM3" },
    hardware: {},
    layout: { counts: { top: 34, right: 18, bottom: 34, left: 18 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 104 },
  },
];
const config: RoomMapConfig = {
  ...DEFAULT_ROOM_MAP,
  tvAnchor: { x: 1, y: 0.1, width: 1.232, height: 0.06 },
  usbStrips: [{ stripId: "s", portName: "COM3", startX: 1, startY: 0.1, endX: 2.2, endY: 0.1, ledCount: 100 }],
};

describe("backlightShape", () => {
  it("goes round the screen it is behind as its LED Setup says", () => {
    const own = backlightShape(config, saved)!;
    expect(own.strip.stripId).toBe("s");
    expect(own.shape.runs.map((run) => [run.edge, run.leds]).sort()).toEqual([["bottom", 34], ["left", 18], ["right", 18], ["top", 34]]);
  });

  it("is nothing without a layout, a screen, or a strip behind it", () => {
    expect(backlightShape(config, [])).toBeNull();
    expect(backlightShape({ ...config, tvAnchor: undefined }, saved)).toBeNull();
    expect(backlightShape({ ...config, usbStrips: [{ ...config.usbStrips[0]!, mountHeightMeters: 0.5 }] }, saved)).toBeNull();
  });
});

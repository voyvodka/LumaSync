import { describe, expect, it } from "vitest";

import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { placementStrip, placementTape } from "../placementStrip";

const LAYOUT = { counts: { top: 4, right: 2, bottom: 4, left: 2 }, bottomMissing: 0, cornerOwnership: "horizontal", visualPreset: "subtle", startAnchor: "top-start", direction: "cw", totalLeds: 12 } satisfies LedCalibrationConfig;
const saved = (id: string, portName: string, layout: unknown = LAYOUT) => ({ id, enabled: true, transport: { kind: "serial", portName }, hardware: {}, layout }) as LedStrip;
const placed = (stripId: string, portName?: string): UsbStripPlacement => ({ stripId, startX: 0, startY: 0, endX: 1, endY: 0, ledCount: 12, ...(portName ? { portName } : {}) });

describe("placementStrip", () => {
  const strips = [saved("a", "COM3"), saved("b", "COM4")];

  it("finds the strip a placement names, wherever that is by now", () => {
    const wall = { id: "wall", transport: null };
    expect(placementStrip({ ...placed("x", "COM4"), lightId: "a" }, strips)?.id).toBe("a");
    expect(placementStrip({ ...placed("x"), lightId: "wall" }, [...strips, wall])?.id).toBe("wall");
    // The one it names is gone, and its port has another by now.
    expect(placementStrip({ ...placed("x", "COM4"), lightId: "gone" }, strips)?.id).toBe("b");
    expect(placementStrip({ ...placed("x"), lightId: "gone" }, strips)).toBeUndefined();
    expect(placementStrip({ ...placed("x", "COM4"), lightId: "a" }, [])).toBeUndefined();
  });

  // The placement's own id can be equal and name another strip: a connect moves a strip to another port.
  it("finds one that names none by its port, not by the placement's id", () => {
    expect(placementStrip(placed("a", "COM4"), strips)?.id).toBe("b");
    expect(placementStrip(placed("a"), strips)).toBeUndefined();
    expect(placementStrip(placed("a", "COM9"), strips)).toBeUndefined();
  });
});

describe("placementTape", () => {
  const own = placed("a", "COM3");

  it("is LED Setup's for the strip on the port, and none before there is one", () => {
    expect(placementTape(own, [own], [saved("a", "COM3")])).toMatchObject({ layout: { counts: LAYOUT.counts, startAnchor: "top-start", direction: "cw" }, leds: 12, spare: 0 });
    expect(placementTape(own, [own], [saved("a", "COM3", null)])).toBeUndefined();
    expect(placementTape(own, [own], [])).toBeUndefined();
  });

  it("takes a placement that names the strip and one on its port for two pieces of it", () => {
    const named = { ...placed("b"), lightId: "a" };
    expect(placementTape(named, [own, named], [saved("a", "COM3")])).toBeUndefined();
    // On the same port in the file, and of another strip.
    const other = { ...placed("b", "COM3"), lightId: "b" };
    expect(placementTape(own, [own, other], [saved("a", "COM3"), saved("b", "COM4")])).toBeDefined();
  });

  it("says nothing of two placements on one port: which part is where is not known", () => {
    expect(placementTape(own, [own, placed("b", "COM3")], [saved("a", "COM3")])).toBeUndefined();
    expect(placementTape(own, [own, placed("b", "COM4")], [saved("a", "COM3")])).toBeDefined();
  });

  it("reads a layout with no LEDs, or with more than a strip can hold, as none", () => {
    expect(placementTape(own, [own], [saved("a", "COM3", { ...LAYOUT, counts: { top: 0, right: 0, bottom: 0, left: 0 } })])).toBeUndefined();
    expect(placementTape(own, [own], [saved("a", "COM3", { ...LAYOUT, counts: { top: 1e6, right: 0, bottom: 0, left: 0 } })])).toBeUndefined();
    expect(placementTape(own, [own], [saved("a", "COM3", "broken")])).toBeUndefined();
  });

  it("says what is on the strip and its density, the strip's own before its place's", () => {
    const strip = (tape: object) => [{ ...saved("a", "COM3"), tape }];
    expect(placementTape(own, [own], strip({ leds: 20, ledsPerMeter: 60 }))).toMatchObject({ leds: 20, spare: 8, ledsPerMeter: 60 });
    const placedAt30 = { ...own, ledCount: 9, ledsPerMeter: 30 };
    expect(placementTape(placedAt30, [placedAt30], strip({ ledsPerMeter: 60 }))).toMatchObject({ leds: 12, spare: 0, ledsPerMeter: 60 });
    expect(placementTape(placedAt30, [placedAt30], strip({}))).toMatchObject({ ledsPerMeter: 30 });
    expect(placementTape(own, [own], strip({}))?.ledsPerMeter).toBeUndefined();
  });
});

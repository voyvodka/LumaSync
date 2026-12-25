import { describe, expect, it } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { canEnableLedMode } from "../modeGuard";

const CALIBRATION: LedCalibrationConfig = {
  templateId: "monitor-27-16-9",
  counts: {
    top: 36,
    right: 22,
    bottom: 34,
    left: 22,
  },
  bottomMissing: 2,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 114,
};

const LOCKED = { canEnable: false, reason: "CALIBRATION_REQUIRED" };
const FREE = { canEnable: true, reason: null };

describe("canEnableLedMode", () => {
  it("asks for a layout while a strip that is on is connected", () => {
    expect(canEnableLedMode(undefined, true)).toEqual(LOCKED);
    expect(canEnableLedMode(CALIBRATION, true)).toEqual(FREE);
  });

  // Rust refuses a layout past the cap before it sizes a frame, so offering
  // the mode would only fail: it reads as a calibration to redo.
  it("asks for another one past the LED cap", () => {
    const counts = { top: 2000, right: 100, bottom: 2000, left: 100 };
    expect(canEnableLedMode({ ...CALIBRATION, counts, totalLeds: 4200 }, true)).toEqual(LOCKED);
  });

  // A Hue-only user was locked out of every mode by a strip they do not own, and so was one whose strip is off.
  it("asks for none without a strip to light", () => {
    expect(canEnableLedMode(undefined, false)).toEqual(FREE);
  });
});

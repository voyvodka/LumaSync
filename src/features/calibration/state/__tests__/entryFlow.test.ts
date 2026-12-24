import { describe, expect, it } from "vitest";

import { shouldPromptLedSetupOnConnection } from "../entryFlow";

describe("calibration entry flow", () => {
  it("prompts on a connect the user made when calibration is missing", () => {
    expect(
      shouldPromptLedSetupOnConnection({ hasCalibration: false, alreadyPrompted: false }),
    ).toBe(true);
  });

  it("does not prompt when a calibration is saved", () => {
    expect(
      shouldPromptLedSetupOnConnection({ hasCalibration: true, alreadyPrompted: false }),
    ).toBe(false);
  });

  it("prompts once", () => {
    expect(
      shouldPromptLedSetupOnConnection({ hasCalibration: false, alreadyPrompted: true }),
    ).toBe(false);
  });
});

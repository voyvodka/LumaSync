import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { LED_CALIBRATION_MAX_TOTAL_LEDS } from "@/shared/contracts/calibration";

export const MODE_GUARD_REASONS = {
  CALIBRATION_REQUIRED: "CALIBRATION_REQUIRED",
} as const;

export type ModeGuardReason = (typeof MODE_GUARD_REASONS)[keyof typeof MODE_GUARD_REASONS];

export interface LedModeGuardResult {
  canEnable: boolean;
  reason: ModeGuardReason | null;
}

/** `lightsAStrip`: a strip or WLED panel is switched on and connected. Rust asks for a layout only then too. */
export function canEnableLedMode(calibration: LedCalibrationConfig | undefined, lightsAStrip: boolean): LedModeGuardResult {
  // Rust refuses a layout past the cap, so offering the mode would only fail.
  const usable = calibration !== undefined && calibration.totalLeds <= LED_CALIBRATION_MAX_TOTAL_LEDS;
  if (lightsAStrip && !usable) {
    return {
      canEnable: false,
      reason: MODE_GUARD_REASONS.CALIBRATION_REQUIRED,
    };
  }

  return {
    canEnable: true,
    reason: null,
  };
}

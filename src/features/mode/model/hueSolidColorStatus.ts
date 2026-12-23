import { HUE_SOLID_SKIP_REASON } from "@/shared/contracts/hue";

/** Whether a Solid colour reached the Hue lights, as the colour notice names it.
 * Only `APPLY_SKIPPED_NO_LIGHTS` comes from Rust; the rest never cross the wire. */
export const HUE_SOLID_COLOR_STATUS = {
  APPLIED: "HUE_COLOR_APPLIED",
  APPLY_SKIPPED: "HUE_COLOR_APPLY_SKIPPED",
  APPLY_SKIPPED_NO_LIGHTS: HUE_SOLID_SKIP_REASON.NO_LIGHTS,
} as const;

export type HueSolidColorStatusCode = (typeof HUE_SOLID_COLOR_STATUS)[keyof typeof HUE_SOLID_COLOR_STATUS];

/**
 * True when the bridge did NOT receive the colour — the picker swatch and the
 * bulbs disagree, so the caller must surface a notice.
 */
export function isHueSolidColorUnapplied(code: string): boolean {
  return code === HUE_SOLID_COLOR_STATUS.APPLY_SKIPPED || code === HUE_SOLID_COLOR_STATUS.APPLY_SKIPPED_NO_LIGHTS;
}

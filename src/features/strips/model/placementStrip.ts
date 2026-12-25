import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import { LED_CALIBRATION_MAX_TOTAL_LEDS, type LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

/** What the room draws of a saved strip: which port it is on, and how its LEDs run. */
export type SavedStrip = Pick<LedStrip, "id" | "transport" | "layout">;

/** The saved strip a placement on the room map draws: the one on its port. */
export function placementStrip(placement: UsbStripPlacement, strips: readonly SavedStrip[]): SavedStrip | undefined {
  const { portName } = placement;
  return portName ? strips.find(({ transport }) => transport?.kind === "serial" && transport.portName === portName) : undefined;
}

/** LED Setup's layout of that strip, when it is known and says something: two placements on one port
 *  share it, and which part of it is where nobody has said. */
export function placementLayout(
  placement: UsbStripPlacement,
  placements: readonly UsbStripPlacement[],
  strips: readonly SavedStrip[],
): LedCalibrationConfig | undefined {
  if (placements.some((other) => other.stripId !== placement.stripId && other.portName === placement.portName)) return undefined;
  const layout = normalizeLedCalibrationConfig(placementStrip(placement, strips)?.layout);
  if (!layout) return undefined;
  const { top, right, bottom, left } = layout.counts;
  const leds = top + right + bottom + left;
  return leds > 0 && leds <= LED_CALIBRATION_MAX_TOTAL_LEDS ? layout : undefined;
}

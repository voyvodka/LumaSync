import { normalizeLedCalibrationConfig } from "@/features/calibration/model/contracts";
import { LED_CALIBRATION_MAX_TOTAL_LEDS, type LedCalibrationConfig } from "@/shared/contracts/calibration";
import { resolveStripDensity, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { LedStrip } from "@/shared/contracts/strips";

import { readTape, saidLeds, spareLeds } from "./stripTape";

/** What the room draws of a saved strip: which port it is on, how its LEDs run, and how long it is. */
export type SavedStrip = Pick<LedStrip, "id" | "transport" | "layout" | "tape">;

/** The saved strip a placement on the room map draws: the one on its port. */
export function placementStrip(placement: UsbStripPlacement, strips: readonly SavedStrip[]): SavedStrip | undefined {
  const { portName } = placement;
  return portName ? strips.find(({ transport }) => transport?.kind === "serial" && transport.portName === portName) : undefined;
}

/** What a saved strip says of a placement that is all of it. */
export interface PlacedTape {
  layout: LedCalibrationConfig;
  /** All that are said to be on it. */
  leds: number;
  /** Of those, what its layout leaves over. */
  spare: number;
  ledsPerMeter: number | undefined;
}

/** Whether the placement is the whole of a saved strip: two on one port share it, and which part is where nobody
 *  has said. */
export function isWholeStrip(placement: UsbStripPlacement, placements: readonly UsbStripPlacement[], strips: readonly SavedStrip[]): boolean {
  return placementStrip(placement, strips) !== undefined && !placements.some((other) => other.stripId !== placement.stripId && other.portName === placement.portName);
}

/** That strip's layout and tape, once LED Setup has said how its LEDs run. The placement's own count is a copy of
 *  it for older builds; its density counts while the strip has none. */
export function placementTape(placement: UsbStripPlacement, placements: readonly UsbStripPlacement[], strips: readonly SavedStrip[]): PlacedTape | undefined {
  if (!isWholeStrip(placement, placements, strips)) return undefined;
  const saved = placementStrip(placement, strips);
  const layout = normalizeLedCalibrationConfig(saved?.layout);
  if (!layout) return undefined;
  const { top, right, bottom, left } = layout.counts;
  const lit = top + right + bottom + left;
  if (lit <= 0 || lit > LED_CALIBRATION_MAX_TOTAL_LEDS) return undefined;
  const tape = readTape(saved?.tape);
  return { layout, leds: saidLeds(lit, tape), spare: spareLeds(lit, tape), ledsPerMeter: tape.ledsPerMeter ?? resolveStripDensity(placement) };
}

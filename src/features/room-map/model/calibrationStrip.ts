import { placementsOf, placementStrip, stripOnPort, type SavedStrip } from "@/features/strips/model/placementStrip";
import type { LightId } from "@/shared/contracts/lights";
import type { UsbStripPlacement } from "@/shared/contracts/roomMap";

/** The strip whose layout LED Setup saved: its port, and its light where that is known. */
export interface CalibratedStrip {
  port: string | null;
  id?: LightId;
  /** `false`: a drawing of no strip is not its, since that is the first strip's. */
  primary?: boolean;
}

/**
 * The placement LED Setup's saved layout describes: that of the strip, else for the first strip the only one there is,
 * unless that is another strip's. `null` when it is ambiguous.
 */
export function stripForCalibration(
  placements: readonly UsbStripPlacement[],
  { port, id, primary = true }: CalibratedStrip,
  saved: readonly SavedStrip[],
): UsbStripPlacement | null {
  const strip = saved.find((each) => each.id === id) ?? stripOnPort(saved, port);
  const [own] = strip ? placementsOf(strip, placements, saved) : placements.filter(({ portName }) => port !== null && portName === port);
  if (own) return own;
  const [only] = placements;
  return only && primary && placements.length === 1 && !(strip && placementStrip(only, saved)) ? only : null;
}


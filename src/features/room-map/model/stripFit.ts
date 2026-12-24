import {
  fitStripLength,
  resolveStripDensity,
  stripLengthFromDensity,
  stripRunLength,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { isBacklightStrip } from "./backlight";
import { stripRiseRoom } from "./stripPath";

type FitRoom = Parameters<typeof isBacklightStrip>[1];

/** The strip as long as its LEDs at its density, its end kept between the floor and the ceiling. */
export function fitStrip<T extends UsbStripPlacement>(strip: T, config: FitRoom): T {
  return fitStripLength(strip, stripRiseRoom(config, strip));
}

/**
 * `after` refit to its LEDs at its density when the edit gave it a new LED count or density. A patch
 * naming the same count changes nothing (Onto the wall sends the whole strip), and the TV's
 * backlight keeps its run: its count is the screen's perimeter, and refit it would leave the screen.
 */
export function refitRetapedStrip<T extends UsbStripPlacement>(before: UsbStripPlacement, after: T, config: FitRoom): T {
  const retaped = after.ledCount !== before.ledCount || resolveStripDensity(after) !== resolveStripDensity(before);
  if (!retaped || isBacklightStrip(before, config)) return after;
  return fitStrip(after, config);
}

/** The length the strip's card offers to fit it to: its LEDs at its density, when the drawn run is
 *  more than a centimetre off it and the strip can take it (not locked, not the backlight, a run to
 *  follow, no floor or ceiling in its way). */
export function stripFitOffer(strip: UsbStripPlacement, config: FitRoom): number | undefined {
  const fitTo = stripLengthFromDensity(strip);
  if (fitTo === undefined || strip.locked || isBacklightStrip(strip, config)) return undefined;
  const run = stripRunLength(strip);
  if (run <= 1e-6 || Math.abs(run - fitTo) <= 0.01) return undefined;
  return Math.abs(stripRunLength(fitStrip(strip, config)) - fitTo) <= 0.01 ? fitTo : undefined;
}

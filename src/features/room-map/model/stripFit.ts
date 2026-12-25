import {
  fitStripLength,
  resolveStripDensity,
  resolveStripWrap,
  stripLengthFromDensity,
  stripPoints,
  stripRunLength,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";

import { isBacklightStrip } from "./backlight";
import { insideRoom } from "./roomFootprint";
import { isShapedStrip } from "./stripCorners";
import { heldInRoom, stripRiseRoom } from "./stripPath";

type FitRoom = Parameters<typeof isBacklightStrip>[1];

/** The strip as long as its LEDs at its density, its end kept between the floor and the ceiling. Fitted as
 *  it is drawn: with a point stored over the ceiling, the drawn run came out shorter than the tape. */
export function fitStrip<T extends UsbStripPlacement>(strip: T, config: FitRoom): T {
  const held = heldInRoom(config, strip);
  return fitStripLength(held, stripRiseRoom(config, held));
}

/**
 * `after` refit to its LEDs at its density when the edit gave it a new LED count or density. A patch
 * naming the same count changes nothing (Onto the wall sends the whole strip), and the TV's
 * backlight keeps its run: its count is the screen's perimeter, and refit it would leave the screen.
 * One with corners or heights stays as it was put too: its last leg grew through the wall, or its
 * corners went, for a number typed after the shape was made. Its card says what is missing or over.
 * Round a pole the tape's length changes the climb alone.
 */
export function refitRetapedStrip<T extends UsbStripPlacement>(before: UsbStripPlacement, after: T, config: FitRoom): T {
  const retaped = after.ledCount !== before.ledCount || resolveStripDensity(after) !== resolveStripDensity(before);
  if (!retaped || resolveStripWrap(after) || isShapedStrip(after) || isBacklightStrip(before, config)) return after;
  return fitStrip(after, config);
}

/** The length the strip's card offers to fit it to: its LEDs at its density, when the drawn run is
 *  more than a centimetre off it and the strip can take it (not locked, not the backlight, a run to
 *  follow, no floor or ceiling in its way, and for a shaped one no wall: a straight one is slid back in). */
export function stripFitOffer(strip: UsbStripPlacement, config: FitRoom): number | undefined {
  const fitTo = stripLengthFromDensity(strip);
  if (fitTo === undefined || strip.locked || resolveStripWrap(strip) || isBacklightStrip(strip, config)) return undefined;
  const run = stripRunLength(heldInRoom(config, strip));
  if (run <= 1e-6 || Math.abs(run - fitTo) <= 0.01) return undefined;
  const fitted = fitStrip(strip, config);
  if (isShapedStrip(strip) && !insideRoom(stripPoints(fitted), config)) return undefined;
  return Math.abs(stripRunLength(fitted) - fitTo) <= 0.01 ? fitTo : undefined;
}

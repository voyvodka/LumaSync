import { type SavedStrip, placementTape } from "@/features/strips/model/placementStrip";
import { type StripShape, stripShape } from "@/features/strips/model/stripShape";
import { type RoomMapConfig, resolveScreenAspect, screenHeightPerWidth, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";

/** The strip behind the screen with its shape, or null when none is there or no layout says it. */
export function backlightShape(config: RoomMapConfig, strips: readonly SavedStrip[]): { strip: UsbStripPlacement; shape: StripShape } | null {
  const tv = config.tvAnchor;
  const strip = backlightOf(config)?.strip;
  const tape = strip && placementTape(strip, config.usbStrips, strips);
  if (!tv || !tape) return null;
  const height = tv.width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  return { strip, shape: stripShape(tape.layout, { width: tv.width, height }, tape) };
}

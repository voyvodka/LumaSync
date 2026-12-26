import { placementTape, type SavedStrip } from "@/features/strips/model/placementStrip";
import type { RoomMapConfig, UsbStripPlacement } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";

const lightsTheScreen = (room: RoomMapConfig) => backlightOf(room)?.strip.stripId;

/**
 * The room as it is read: a placement that is a whole saved strip has that strip's LEDs and density, whatever its
 * own copy says, which an undo can bring back older. A density nobody typed in the room marks a strip no hand has
 * placed (`backlightOf`), so it stays unsaid where it would stop the strip from lighting its screen.
 */
export function withStripTapes(room: RoomMapConfig, strips: readonly SavedStrip[]): RoomMapConfig {
  const read = (densityToo: boolean): RoomMapConfig => {
    let changed = false;
    const usbStrips = room.usbStrips.map((strip): UsbStripPlacement => {
      const tape = placementTape(strip, room.usbStrips, strips);
      if (!tape) return strip;
      const density = densityToo || strip.ledsPerMeter !== undefined ? (tape.ledsPerMeter ?? strip.ledsPerMeter) : undefined;
      if (strip.ledCount === tape.leds && strip.ledsPerMeter === density) return strip;
      changed = true;
      return { ...strip, ledCount: tape.leds, ledsPerMeter: density };
    });
    return changed ? { ...room, usbStrips } : room;
  };
  const whole = read(true);
  return whole === room || lightsTheScreen(whole) === lightsTheScreen(room) ? whole : read(false);
}

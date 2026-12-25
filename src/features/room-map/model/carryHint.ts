import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { isBacklightStrip } from "./backlight";
import { parseObjectId } from "./objectId";
import { ROOM_OBJECT_KINDS, type RoomObjectContext } from "./roomObjectKinds";

/** `move`: seen from straight above, where nothing is raised by a drag. */
export type CarryHint = "turn" | "rise" | "move" | "draw";

export function carryHint(config: RoomMapConfig, selectedId: string | null, ctx: RoomObjectContext): CarryHint | null {
  const ref = selectedId ? parseObjectId(selectedId) : null;
  if (!ref) return null;
  switch (ref.kind) {
    case "furniture":
      return ROOM_OBJECT_KINDS.furniture.isLocked(config, ref) || !config.furniture.some((f) => f.id === ref.furnitureId) ? null : "turn";
    case "tv":
      return config.tvAnchor && !ROOM_OBJECT_KINDS.tv.isLocked(config) ? "rise" : null;
    case "hue":
      return config.hueChannels.some((ch) => ch.channelIndex === ref.channelIndex) && !ROOM_OBJECT_KINDS.hue.isLocked(config, ref, ctx) ? "rise" : null;
    case "usb": {
      // Behind the screen it is the screen that is carried.
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      return strip && !strip.locked && !isBacklightStrip(strip, config) ? "rise" : null;
    }
    case "picture":
      return ROOM_OBJECT_KINDS.picture.exists(config, ref) && !ROOM_OBJECT_KINDS.picture.isLocked(config, ref) ? "rise" : null;
    default:
      return null;
  }
}

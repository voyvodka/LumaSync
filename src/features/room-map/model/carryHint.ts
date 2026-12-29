import { isDevice } from "@/features/room-view/model/deviceLooks";
import { resolveHueFixture, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { isBacklightStrip } from "./backlight";
import { isRaisedPiece } from "./furnitureKinds";
import { parseObjectId } from "./objectId";
import { ROOM_OBJECT_KINDS, type RoomObjectContext } from "./roomObjectKinds";

/** `move`: what a drag does not raise, which from straight above is nothing at all. */
export type CarryHint = "turn" | "rise" | "move" | "draw";

export function carryHint(config: RoomMapConfig, selectedId: string | null, ctx: RoomObjectContext): CarryHint | null {
  const ref = selectedId ? parseObjectId(selectedId) : null;
  if (!ref) return null;
  switch (ref.kind) {
    case "furniture":
      return ROOM_OBJECT_KINDS.furniture.isLocked(config, ref) || !config.furniture.some((f) => f.id === ref.furnitureId) ? null : isRaisedPiece(config.furniture.find((f) => f.id === ref.furnitureId)!) ? "rise" : "turn";
    case "tv":
      return config.tvAnchor && !ROOM_OBJECT_KINDS.tv.isLocked(config) ? "rise" : null;
    case "hue": {
      const light = config.hueChannels.find((ch) => ch.channelIndex === ref.channelIndex);
      return light && !ROOM_OBJECT_KINDS.hue.isLocked(config, ref, ctx) ? (isDevice(resolveHueFixture(light) ?? "") ? "turn" : "rise") : null;
    }
    case "usb": {
      // Behind the screen it is the screen that is carried.
      const strip = config.usbStrips.find((s) => s.stripId === ref.stripId);
      return strip && !strip.locked && !isBacklightStrip(strip, config) ? "rise" : null;
    }
    // Along its wall alone: how high it is set is its card's.
    case "window":
    case "door":
      return ROOM_OBJECT_KINDS[ref.kind].exists(config, ref) && !ROOM_OBJECT_KINDS[ref.kind].isLocked(config, ref) ? "move" : null;
    case "picture":
      return ROOM_OBJECT_KINDS.picture.exists(config, ref) && !ROOM_OBJECT_KINDS.picture.isLocked(config, ref) ? "rise" : null;
    default:
      return null;
  }
}

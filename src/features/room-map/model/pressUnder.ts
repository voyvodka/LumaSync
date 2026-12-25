import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { resolveFurnitureType, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { backlightOf } from "./backlight";
import { parseObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { boxAround, pointBox, shared } from "./roomGroups";

/**
 * Whether a press beside `picked`, where one of its handles only reaches, is meant for `under`, which lies there: a
 * light, a strip, a piece beside it or on it. What it stands on lies under all its handles, as a rug does under all in
 * the room and the screen's strip behind the screen, and would leave it none to be taken by.
 */
export function pressIsFor(config: RoomMapConfig, picked: string, under: string): boolean {
  const ref = parseObjectId(under);
  // It has the rest of its length to be taken by, and a handle over it no other place.
  if (ref?.kind === "window" || ref?.kind === "door") return false;
  if (ref?.kind === "usb") return picked !== TV_ANCHOR_OBJECT_ID || backlightOf(config)?.strip.stripId !== ref.stripId;
  if (ref?.kind !== "furniture") return true;
  const piece = config.furniture.find((f) => f.id === ref.furnitureId);
  if (!piece || resolveFurnitureType(piece.type) === "rug") return false;
  const own = parseObjectId(picked);
  const stands = own?.kind === "tv" ? config.tvAnchor : own?.kind === "furniture" ? config.furniture.find((f) => f.id === own.furnitureId) : undefined;
  if (!stands) return true;
  const middle = pointBox({ x: stands.x + stands.width / 2, y: stands.y + stands.height / 2 });
  return !coveredPieces(piece).some((part) => shared(middle, boxAround(part)) >= 0);
}

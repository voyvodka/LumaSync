import { type RoomMapConfig, resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { furnitureObjectId, TV_ANCHOR_OBJECT_ID } from "./objectId";
import { outsideOutline } from "./roomFootprint";

/** The pieces whose middle is past the room's outline, by the test their cards say "Outside" by. */
export function outsidePieces(config: Pick<RoomMapConfig, "furniture" | "tvAnchor" | "dimensions" | "footprint">): string[] {
  const outline = resolveRoomFootprint(config);
  const out = (piece: { x: number; y: number; width: number; height: number }) => outsideOutline(piece.x + piece.width / 2, piece.y + piece.height / 2, outline);
  return [
    ...config.furniture.filter(out).map((piece) => furnitureObjectId(piece.id)),
    ...(config.tvAnchor && out(config.tvAnchor) ? [TV_ANCHOR_OBJECT_ID] : []),
  ];
}

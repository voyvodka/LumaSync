import { classifyFurniture, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { DEFAULT_ROOM_MAP, FURNITURE_TYPES, type FurniturePlacement, type FurnitureType, type FurnitureVariant } from "@/shared/contracts/roomMap";

import { modelSize } from "./furnitureKinds";

/** One type, or one model of it, as the palette offers it: the piece a press adds, and how it reads before
 *  anything stands beside it. */
export interface FurnitureTile {
  type: FurnitureType;
  /** The piece as added, at its own size, for drawing the tile. */
  piece: FurniturePlacement;
  model: FurnitureModel;
}

const tiles = new Map<string, FurnitureTile>();

/** Read alone at its own size, the way the 3D room reads a piece. A table alone is a dining table and storage
 *  alone a cabinet: what stands beside them later is what makes them a coffee table or a TV unit. */
export function furnitureTile(type: FurnitureType, variant?: FurnitureVariant): FurnitureTile {
  const id = `tile-${type}-${variant ?? ""}`;
  const made = tiles.get(id);
  if (made) return made;
  const { width, depth } = modelSize(type, variant);
  const piece: FurniturePlacement = { id, type, ...(variant ? { variant } : {}), x: 0, y: 0, width, height: depth };
  const model = classifyFurniture({ ...DEFAULT_ROOM_MAP, furniture: [piece] }).get(piece.id) ?? { kind: "box" };
  const tile = { type, piece, model };
  tiles.set(id, tile);
  return tile;
}

export const FURNITURE_TILES: readonly FurnitureTile[] = Object.values(FURNITURE_TYPES).map((type) => furnitureTile(type));

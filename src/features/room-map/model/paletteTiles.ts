import { classifyFurniture, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { DEFAULT_ROOM_MAP, FURNITURE_TYPES, type FurniturePlacement, type FurnitureType } from "@/shared/contracts/roomMap";

import { type Extra, EXTRA_SIZE, FURNITURE_DEFAULT_SIZE } from "./furnitureKinds";

/** One type as the palette offers it: the piece a press adds, and how it reads before anything
 *  stands beside it. */
export interface FurnitureTile {
  type: FurnitureType;
  /** The piece as added, at the type's default size, for drawing the tile. */
  piece: FurniturePlacement;
  model: FurnitureModel;
}

/** Every furniture type at its default size with nothing around it, read the way the 3D room reads
 *  a piece. A table alone is a dining table and storage alone a cabinet: what stands beside them
 *  later is what makes them a coffee table or a TV unit. */
export const FURNITURE_TILES: readonly FurnitureTile[] = Object.values(FURNITURE_TYPES).map((type) => tile(type, FURNITURE_DEFAULT_SIZE[type]));

const EXTRA_TILES: Record<Extra, FurnitureTile> = { computer: tile("other", EXTRA_SIZE.computer, "computer"), speaker: tile("other", EXTRA_SIZE.speaker, "speaker") };

function tile(type: FurnitureType, { width, depth }: { width: number; depth: number }, variant?: Extra): FurnitureTile {
  const piece: FurniturePlacement = { id: `tile-${variant ?? type}`, type, ...(variant ? { variant } : {}), x: 0, y: 0, width, height: depth };
  const model = classifyFurniture({ ...DEFAULT_ROOM_MAP, furniture: [piece] }).get(piece.id) ?? { kind: "box" };
  return { type, piece, model };
}

export function furnitureTile(type: FurnitureType, variant?: Extra): FurnitureTile {
  if (variant) return EXTRA_TILES[variant];
  return FURNITURE_TILES.find((t) => t.type === type) ?? FURNITURE_TILES[FURNITURE_TILES.length - 1]!;
}

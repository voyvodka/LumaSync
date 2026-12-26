import { DESK_MIN } from "@/features/room-view/model/deskPlan";
import type { FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { type DeskShape, type FurniturePlacement, resolveDeskStyle } from "@/shared/contracts/roomMap";

import type { PieceBox } from "./pieceGeometry";

/** Sizes land on 5 cm, whatever the grid. */
export const SIZE_STEP_M = 0.05;
/** The least a side is drawn out to. */
export const LEAST_SIDE_M = 0.3;
/** The least a side or a height is typed as. */
export const LEAST_TYPED_M = 0.1;
/** What a desk that lifts reaches, its least and its most. */
export const LIFT_TOP_M = [0.6, 1.3] as const;

export const deskShapeOf = (piece: FurniturePlacement, model: FurnitureModel): DeskShape =>
  model.kind === "desk" ? (resolveDeskStyle(piece)?.shape ?? "straight") : "straight";

/** The least a handle may leave of a piece, from what it was as the handle took it. */
export function leastSize(piece: FurniturePlacement, model: FurnitureModel): (start: PieceBox) => number | readonly [number, number] {
  const shape = deskShapeOf(piece, model);
  // Smaller, a shape has no room for its wing or its curve and would turn straight under the pointer.
  const [leastW, leastH] = DESK_MIN[shape];
  // A speaker is smaller than the least a piece is drawn out to, and stays what it was.
  return (start) => (shape === "straight" ? Math.min(LEAST_SIDE_M, start.w, start.h) : [Math.min(leastW, start.w), Math.min(leastH, start.h)]);
}

const cm = (v: number) => Math.round(v * 100) / 100;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** The place and the size a handle left it at. The place to the millimetre: rounded further, the side that was to stay
 *  went into the wall it stood at. */
export const sizedTo = ({ x, y, w, h }: PieceBox): Pick<FurniturePlacement, "x" | "y" | "width" | "height"> => ({ x: mm(x), y: mm(y), width: cm(w), height: cm(h) });

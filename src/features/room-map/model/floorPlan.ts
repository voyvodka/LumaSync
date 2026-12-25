// A floor plan laid under the room. Its place is stored in pixels of the picture at 80 to a metre, which is part
// of the file's format; over the room it is metres.
import type { ImageLayer, RoomCorner } from "@/shared/contracts/roomMap";

export const PLAN_PX_PER_METRE = 80;

/** Where it lies on the floor, from the room's corner at the TV wall's left. */
export interface PlanRect {
  x: number;
  y: number;
  width: number;
  depth: number;
}

/** The picture's own size in pixels. */
export interface PictureSize {
  width: number;
  height: number;
}

export type PlanCorner = "nw" | "ne" | "sw" | "se";
export const PLAN_CORNERS: readonly PlanCorner[] = ["nw", "ne", "sw", "se"];

const LEAST_SCALE = 0.05;

export function planRect(layer: ImageLayer, size: PictureSize): PlanRect {
  return {
    x: layer.offsetX / PLAN_PX_PER_METRE,
    y: layer.offsetY / PLAN_PX_PER_METRE,
    width: (size.width * (layer.scaleX ?? layer.scale)) / PLAN_PX_PER_METRE,
    depth: (size.height * (layer.scaleY ?? layer.scale)) / PLAN_PX_PER_METRE,
  };
}

export const onPlan = ({ x, y, width, depth }: PlanRect, at: RoomCorner): boolean => at.x >= x && at.x <= x + width && at.y >= y && at.y <= y + depth;

/** What a plan let go at `to` stores; `sized` where a corner was pulled. */
export function planPatch(to: PlanRect, size: PictureSize, sized: boolean): Partial<ImageLayer> {
  return {
    offsetX: to.x * PLAN_PX_PER_METRE,
    offsetY: to.y * PLAN_PX_PER_METRE,
    ...(sized && { scaleX: (to.width * PLAN_PX_PER_METRE) / size.width, scaleY: (to.depth * PLAN_PX_PER_METRE) / size.height }),
  };
}

/** `from` with one corner pulled by `dx`, `dy` metres, the opposite one held. */
export function pulledCorner(from: PlanRect, corner: PlanCorner, dx: number, dy: number, size: PictureSize, keepsRatio: boolean): PlanRect {
  const west = corner.endsWith("w");
  const north = corner.startsWith("n");
  const [least, shallowest] = [size.width, size.height].map((px) => (px * LEAST_SCALE) / PLAN_PX_PER_METRE) as [number, number];
  let width = from.width + (west ? -dx : dx);
  let depth = from.depth + (north ? -dy : dy);
  if (keepsRatio) {
    // The mean of the two ways, so a pull along either side sizes it.
    const factor = Math.max((width / from.width + depth / from.depth) / 2, least / from.width, shallowest / from.depth);
    [width, depth] = [from.width * factor, from.depth * factor];
  }
  width = Math.max(width, least);
  depth = Math.max(depth, shallowest);
  return { x: west ? from.x + from.width - width : from.x, y: north ? from.y + from.depth - depth : from.y, width, depth };
}

// The furniture a picker shows a picture of, and what each of them is made of: how the pictures are drawn, and how a
// test sees that a model is no longer the one in its picture.
import { Color } from "three";

import { furnitureTile } from "../../src/features/room-map/model/paletteTiles";
import * as accents from "../../src/features/room-view/ui/scene/accents";
import { furnitureParts } from "../../src/features/room-view/ui/scene/furniture";
import type { Part } from "../../src/features/room-view/ui/scene/parts";
import { FURNITURE_CATALOGUE, FURNITURE_VARIANTS, type FurnitureType, type FurnitureVariant } from "../../src/shared/contracts/roomMap";

export interface Pictured {
  name: string;
  type: FurnitureType;
  variant: FurnitureVariant;
}

/** A monitor is the screen's to pick, not the furniture's. */
export const PICTURED: readonly Pictured[] = (Object.keys(FURNITURE_CATALOGUE) as FurnitureType[]).flatMap((type) =>
  FURNITURE_CATALOGUE[type].variants.filter((variant) => variant !== FURNITURE_VARIANTS.MONITOR).map((variant) => ({ name: `${type}-${variant}`, type, variant })),
);

/** Alone and at its own size, in the colour it is added in. */
export function partsOf({ type, variant }: Pictured): Part[] {
  const { piece, model } = furnitureTile(type, variant);
  // A desk read alone has a screen on it; a wardrobe's bare top is a cupboard's.
  return furnitureParts(piece, variant === FURNITURE_VARIANTS.DESK ? { kind: "desk", screenX: 0 } : model, accents);
}

/** Vertices, the box in metres and the mean colour, to two places. */
export type Shape = readonly [points: number, width: number, height: number, depth: number, red: number, green: number, blue: number];

export function shapeOf(pictured: Pictured): Shape {
  const colour = new Color();
  const tint = [0, 0, 0];
  const [low, high] = [[Infinity, Infinity, Infinity], [-Infinity, -Infinity, -Infinity]];
  let points = 0;
  for (const { geometry, color } of partsOf(pictured)) {
    const at = geometry.getAttribute("position");
    points += at.count;
    colour.set(color).toArray().forEach((part, i) => (tint[i]! += part * at.count));
    for (let i = 0; i < at.count; i++) {
      [at.getX(i), at.getY(i), at.getZ(i)].forEach((value, axis) => {
        low[axis] = Math.min(low[axis]!, value);
        high[axis] = Math.max(high[axis]!, value);
      });
    }
    geometry.dispose();
  }
  const round = (value: number) => Math.round(value * 100) / 100;
  const [width, height, depth] = high.map((most, axis) => round(most - low[axis]!)) as [number, number, number];
  const [red, green, blue] = tint.map((sum) => round(sum / points)) as [number, number, number];
  return [points, width, height, depth, red, green, blue];
}

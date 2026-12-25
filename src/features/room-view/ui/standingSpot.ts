import { type Camera, Vector3 } from "three";

import type { Pickable } from "../model/picking";

/** Where something stands on screen, in the view's own px: its sides, and the floor and the ceiling
 *  under and over its middle. */
export interface StandingSpot {
  id: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
  floorY: number;
  ceilingY: number;
  stageWidth: number;
  stageHeight: number;
  /** Seen from straight above, where its floor and its ceiling are one spot. */
  above?: boolean;
}

const at = new Vector3();

/** `item`'s box as `camera` shows it; `dx`/`dz` where it was slid since the room was built. */
export function standingSpot(
  item: Pick<Pickable, "id" | "centre" | "half" | "angle">,
  camera: Camera,
  stage: { width: number; height: number },
  roomHeight: number,
  { dx = 0, dz = 0 }: { dx?: number; dz?: number } = {},
): StandingSpot {
  const project = (x: number, y: number, z: number) => {
    at.set(x, y, z).project(camera);
    return { x: ((at.x + 1) / 2) * stage.width, y: ((1 - at.y) / 2) * stage.height };
  };
  const cos = Math.cos(item.angle);
  const sin = Math.sin(item.angle);
  const [hx, hy, hz] = item.half;
  const cx = item.centre.x + dx;
  const cz = item.centre.z + dz;
  const spot: StandingSpot = {
    id: item.id,
    left: Number.POSITIVE_INFINITY,
    right: Number.NEGATIVE_INFINITY,
    top: Number.POSITIVE_INFINITY,
    bottom: Number.NEGATIVE_INFINITY,
    floorY: project(cx, 0, cz).y,
    ceilingY: project(cx, roomHeight, cz).y,
    stageWidth: stage.width,
    stageHeight: stage.height,
  };
  for (const x of [-hx, hx]) {
    for (const y of [-hy, hy]) {
      for (const z of [-hz, hz]) {
        const corner = project(cx + x * cos - z * sin, item.centre.y + y, cz + x * sin + z * cos);
        spot.left = Math.min(spot.left, corner.x);
        spot.right = Math.max(spot.right, corner.x);
        spot.top = Math.min(spot.top, corner.y);
        spot.bottom = Math.max(spot.bottom, corner.y);
      }
    }
  }
  return spot;
}

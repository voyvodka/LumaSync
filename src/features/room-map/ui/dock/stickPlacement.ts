import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

import type { FitInsets } from "../../state/useRoomMapViewport";

/** The stick's own width, a 32 px target, and what its values take beside it. */
const STICK_PX = 32;
const VALUES_PX = 104;
/** Its gap from the light, and from the stage's sides. */
const GAP_PX = 14;
const EDGE_PX = 12;
/** Shorter than this a centimetre is no longer a thing a hand can stop at. */
const SHORTEST_PX = 120;

export interface StickPlace {
  left: number;
  top: number;
  height: number;
  /** The side of the light it stands on, its values on the far side of it. */
  side: "right" | "left";
}

/** Beside the light, from its floor to its ceiling as far as the dock and the top row leave free;
 *  null while the light itself is out of sight. */
export function placeStick(spot: StandingSpot, insets: FitInsets): StickPlace | null {
  const head = insets.top;
  const foot = spot.stageHeight - insets.bottom;
  if (foot - head < SHORTEST_PX) return null;
  if (spot.right < 0 || spot.left > spot.stageWidth || spot.floorY < head || spot.ceilingY > foot) return null;
  const top = Math.min(Math.max(spot.ceilingY, head), foot - SHORTEST_PX);
  const bottom = Math.min(Math.max(spot.floorY, top + SHORTEST_PX), foot);
  const right = spot.right + GAP_PX;
  const last = spot.stageWidth - EDGE_PX - VALUES_PX - STICK_PX;
  const leftOf = spot.left - GAP_PX - STICK_PX;
  const side = right > last && leftOf - VALUES_PX >= EDGE_PX ? "left" : "right";
  return { left: Math.round(side === "left" ? leftOf : Math.max(EDGE_PX, Math.min(right, last))), top: Math.round(top), height: Math.round(bottom - top), side };
}

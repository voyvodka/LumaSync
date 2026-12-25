import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

import { TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import type { FitInsets } from "../../model/flatRoom";

/** The stick's own width, a 32 px target, and what its values take beside it. */
const STICK_PX = 32;
const VALUES_PX = 104;
/** Its gap from the light, and from the stage's sides. */
const GAP_PX = 14;
const EDGE_PX = 12;
/** Shorter than this a centimetre is no longer a thing a hand can stop at. */
const SHORTEST_PX = 120;
/** From straight above its scale is its own, so it is one length. */
const ABOVE_PX = 128;
/** The words at its ends, and at the foot what the keys do, which stands over the dock. */
const ENDS_PX = 20;
const HINT_PX = 34;
/** From straight above the screen's distances stand beside it: the stick goes past them. */
const SCREEN_GAP_PX = 92;

export interface StickPlace {
  left: number;
  top: number;
  height: number;
  /** The side of the light it stands on, its values on the far side of it. */
  side: "right" | "left";
  /** Shares of the room's height at its lower and its upper end: 0 and 1 where neither is cut. */
  low: number;
  high: number;
}

/** Beside the light, from its floor to its ceiling as far as the dock and the top row leave free;
 *  null while the light itself is out of sight. */
export function placeStick(spot: StandingSpot, insets: FitInsets): StickPlace | null {
  const head = insets.top;
  const foot = spot.stageHeight - insets.bottom;
  if (spot.above) return beside(spot, head, foot);
  if (foot - head < SHORTEST_PX) return null;
  if (spot.right < 0 || spot.left > spot.stageWidth || spot.floorY < head || spot.ceilingY > foot) return null;
  const top = Math.min(Math.max(spot.ceilingY, head), foot - SHORTEST_PX);
  const bottom = Math.min(Math.max(spot.floorY, top + SHORTEST_PX), foot);
  // On the room's own scale, so its thumb is level with the light; a room too small on screen for
  // that is spread over the stick's length.
  const room = spot.floorY - spot.ceilingY;
  const shareAt = (y: number) => (spot.floorY - y) / room;
  const [low, high] = room >= SHORTEST_PX ? [shareAt(bottom), shareAt(top)] : [0, 1];
  const right = spot.right + GAP_PX;
  const last = spot.stageWidth - EDGE_PX - VALUES_PX - STICK_PX;
  const leftOf = spot.left - GAP_PX - STICK_PX;
  const side = right > last && leftOf - VALUES_PX >= EDGE_PX ? "left" : "right";
  return { left: Math.round(side === "left" ? leftOf : Math.max(EDGE_PX, Math.min(right, last))), top: Math.round(top), height: Math.round(bottom - top), side, low, high };
}

/** From straight above a light's floor and ceiling are one spot: the stick stands beside it, level with it, on
 *  the side where the room ends sooner and it covers the least of it. */
function beside(spot: StandingSpot, topRow: number, dock: number): StickPlace | null {
  const [head, foot] = [topRow + ENDS_PX, dock - HINT_PX - ENDS_PX];
  if (foot - head < ABOVE_PX || spot.right < 0 || spot.left > spot.stageWidth || spot.bottom < topRow || spot.top > dock) return null;
  const gap = spot.id === TV_ANCHOR_OBJECT_ID ? SCREEN_GAP_PX : GAP_PX;
  const wide = gap + STICK_PX + VALUES_PX + EDGE_PX;
  const fits = { right: spot.stageWidth - spot.right >= wide, left: spot.left >= wide };
  const nearer = spot.left + spot.right >= spot.stageWidth - 1 ? "right" : "left";
  const side = fits[nearer] || !fits[nearer === "right" ? "left" : "right"] ? nearer : nearer === "right" ? "left" : "right";
  const at = side === "right" ? spot.right + gap : spot.left - gap - STICK_PX;
  const [first, last] = [EDGE_PX, spot.stageWidth - EDGE_PX - STICK_PX];
  const top = Math.min(Math.max((spot.top + spot.bottom - ABOVE_PX) / 2, head), foot - ABOVE_PX);
  return {
    left: Math.round(Math.min(Math.max(at, side === "left" ? first + VALUES_PX : first), side === "right" ? last - VALUES_PX : last)),
    top: Math.round(top),
    height: ABOVE_PX,
    side,
    low: 0,
    high: 1,
  };
}

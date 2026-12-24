import type { NudgeDirection } from "./roomObjectKinds";

export type Arrow = Omit<NudgeDirection, "coarse">;

/** Where the opening corner stands between two walls: a camera there, or a little either side of it,
 *  keeps the plan's own directions rather than flipping between two. */
const CORNER_LEAN = 0.1;

/** An arrow key as the plan's direction for a camera turned `azimuth` round the room. A step stays
 *  along a wall, so it takes the wall nearest the way the key points. */
export function arrowOnPlan({ x, y }: Arrow, azimuth: number): Arrow {
  const quarter = Math.round(azimuth / (Math.PI / 2) - CORNER_LEAN);
  let at: Arrow = { x, y };
  for (let turns = ((quarter % 4) + 4) % 4; turns > 0; turns--) at = { x: at.y, y: (0 - at.x) as Arrow["y"] };
  return at;
}

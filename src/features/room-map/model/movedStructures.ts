// What a room is built with, after a wall was pulled or its outline changed: each where it stood, on a wall.
import { type RoomMapConfig, resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { anchorWallItem, sameWalls } from "./roomStructures";
import { type Going, laidOnWalls, onWalls } from "./wallRow";

/** Every place a structure keeps, whatever its kind: one this build does not know is moved by them too. */
const SHIFTED_KEYS = ["x", "y", "x1", "y1", "x2", "y2"] as const;

type Outline = Pick<RoomMapConfig, "footprint" | "dimensions">;

/** A wall item goes back on its own wall: shifted alone, a moved wall left it nearer another, and past the
 *  end of one pulled in under it as near the next. An outline whose walls run other ways has others, and there it
 *  stays where it is unless it has to make way. */
export function moveStructures(stored: unknown, shift: { x: number; y: number }, from: Outline, to: Outline): unknown[] | undefined {
  if (!Array.isArray(stored)) return undefined;
  const after = resolveRoomFootprint(to);
  const same = sameWalls(resolveRoomFootprint(from), after);
  const moved = stored.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const next: Record<string, unknown> = { ...(entry as Record<string, unknown>) };
    for (const key of SHIFTED_KEYS) {
      const value = next[key];
      if (typeof value === "number" && Number.isFinite(value)) next[key] = value + (key.startsWith("x") ? shift.x : shift.y);
    }
    return next;
  });
  const going = onWalls(stored, from).map((item): Going => {
    const at = moved[item.index] as { x: number; y: number };
    const on = same ? item.was : anchorWallItem({ ...at, width: item.stated }, to)!;
    return { ...item, edge: on.edge, centre: on.alongX ? at.x : at.y };
  });
  for (const [index, spot] of laidOnWalls(going, after)) {
    const at = moved[index] as { x: number; y: number; width: number };
    const on = same ? null : anchorWallItem(at, to)!;
    if (on && spot.width === undefined && Math.abs((on.alongX ? spot.x : spot.y) - on.centre) < 1e-3) continue;
    moved[index] = { ...at, ...spot };
  }
  return moved;
}

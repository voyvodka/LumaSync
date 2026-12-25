// A strip laid round a window or a door goes with it when a wall that moves takes it along or pushes it aside.
import { resolveStripWrap, type RoomCorner, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";

import { anchorWallItem, rightOn, type WallAnchor } from "./roomStructures";
import { drawnStripPath, withPoints } from "./stripPath";
import { WALL_INSET_M } from "./stripWall";
import { onWalls } from "./wallRow";

type Outline = Pick<RoomMapConfig, "footprint" | "dimensions">;

/** On the wall's face, by hand too. */
const ON_WALL_M = 0.1;
/** This far off the opening's edges at the most, or it is laid round something else. */
const BESIDE_M = 0.25;

const mm = (v: number) => Math.round(v * 1000) / 1000;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Where the opening `strip` is laid round is stored, and where it stands: up one side, across and down the other. */
function openingRound(strip: UsbStripPlacement, stored: readonly unknown[], room: Outline): { index: number; was: WallAnchor } | null {
  if (resolveStripWrap(strip)) return null;
  const points = drawnStripPath(room, strip);
  if (points.length < 4) return null;
  const heights = points.map((p) => p.z);
  let best: { index: number; was: WallAnchor; off: number } | null = null;
  for (const { index, opening, was } of onWalls(stored, room)) {
    const { sillMeters, bottomMeters, heightMeters } = stored[index] as Record<string, unknown>;
    if (!opening || !finite(heightMeters) || points.some((p) => Math.abs((was.alongX ? p.y : p.x) - was.at) > ON_WALL_M)) continue;
    const bottom = finite(sillMeters) ? sillMeters : finite(bottomMeters) ? bottomMeters : 0;
    const middle = bottom + heightMeters / 2;
    if (Math.max(...heights) < bottom + heightMeters - BESIDE_M || Math.min(...heights) > middle) continue;
    const along = points.map((p) => (was.alongX ? p.x : p.y));
    const [low, high] = [Math.min(...along) - (was.centre - was.width / 2), Math.max(...along) - (was.centre + was.width / 2)].map(Math.abs) as [number, number];
    if (Math.max(low, high) <= BESIDE_M && (!best || low + high < best.off)) best = { index, was, off: low + high };
  }
  return best;
}

/** `strip` where the opening it is laid round went, as far beside it as it was; null for one laid round none. `after`
 *  is the stored list once the walls have moved. */
export function goneWithOpening<T extends UsbStripPlacement>(strip: T, from: Outline & { structures?: unknown }, after: unknown, to: Outline): T | null {
  if (!Array.isArray(from.structures) || !Array.isArray(after)) return null;
  const round = openingRound(strip, from.structures, from);
  const now = round && anchorWallItem(after[round.index] as Parameters<typeof anchorWallItem>[0], to);
  if (!now) return null;
  const { was } = round;
  const put = (p: RoomCorner): RoomCorner => {
    const [along, across] = was.alongX ? [p.x, p.y] : [p.y, p.x];
    const right = (along - was.centre) * rightOn(was);
    // Beside the opening it stays as far off its edge, over it it is as much narrower as that is.
    const half = was.width / 2;
    const beside = Math.abs(right) <= half ? (right * now.width) / was.width : right + Math.sign(right) * (now.width / 2 - half);
    const next = mm(Math.min(Math.max(now.centre + beside * rightOn(now), now.lo + WALL_INSET_M), now.hi - WALL_INSET_M));
    const wall = mm(now.at + (across - was.at) * was.inward * now.inward);
    return now.alongX ? { x: next, y: wall } : { x: wall, y: next };
  };
  return withPoints(strip, put);
}

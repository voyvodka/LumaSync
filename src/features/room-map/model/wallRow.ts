// What hangs on the walls, laid out again once the walls have moved: two that lay clear of each other still do.
import { type RoomCorner, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

import { BETWEEN_OPENINGS } from "./openings";
import { anchorWallItem, WALL_KINDS, type WallAnchor } from "./roomStructures";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const mm = (v: number) => Math.round(v * 1000) / 1000;

export interface OnWall {
  /** Its place in the stored list. */
  index: number;
  /** A window, a door or a niche, set in the wall; a picture hangs before it. */
  opening: boolean;
  /** As wide as it is stored. */
  stated: number;
  was: WallAnchor;
}

/** What of the stored list is on a wall, and where; what cannot be read is left out. */
export function onWalls(stored: readonly unknown[], room: Pick<RoomMapConfig, "footprint" | "dimensions">): OnWall[] {
  return stored.flatMap((entry, index): OnWall[] => {
    const { kind, x, y, width } = (entry ?? {}) as Record<string, unknown>;
    if (!WALL_KINDS.has(kind) || !finite(x) || !finite(y) || !finite(width) || width <= 0) return [];
    const was = anchorWallItem({ x, y, width }, room);
    return was ? [{ index, opening: kind !== STRUCTURE_KINDS.PICTURE, stated: width, was }] : [];
  });
}

/** One with the wall it goes to and where its middle would be there. */
export interface Going extends OnWall {
  edge: number;
  centre: number;
}

export interface Laid extends RoomCorner {
  /** Set where the wall is too short for it beside the others. */
  width?: number;
}

export function wallSpan(corners: readonly RoomCorner[], edge: number): { alongX: boolean; lo: number; hi: number; at: number } {
  const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
  const alongX = a.y === b.y;
  return { alongX, lo: alongX ? Math.min(a.x, b.x) : Math.min(a.y, b.y), hi: alongX ? Math.max(a.x, b.x) : Math.max(a.y, b.y), at: alongX ? a.y : a.x };
}

/** What stays between two in this order: what lay between them, and between openings no more than those are kept apart.
 *  Null for two that lay over each other, which may still. */
function apart(a: Going, b: Going): number | null {
  const openings = a.opening && b.opening;
  if (a.was.edge !== b.was.edge) return openings ? BETWEEN_OPENINGS : null;
  const gap = b.was.centre - a.was.centre - (a.was.width + b.was.width) / 2;
  return gap < -1e-6 ? null : openings ? Math.max(Math.min(gap, BETWEEN_OPENINGS), 0) : 0;
}

/** Each moved no further than it must be to stand clear, none wider than `most`; null where they do not all fit. */
function settled(row: readonly Going[], lo: number, hi: number, most = Number.POSITIVE_INFINITY): { start: number; width: number }[] | null {
  const spots = row.map(({ stated, centre }) => {
    const width = Math.min(stated, hi - lo, most);
    return { start: Math.min(Math.max(mm(centre - width / 2), lo), hi - width), width };
  });
  spots.forEach((spot, i) => {
    for (let p = 0; p < i; p++) {
      const gap = apart(row[p]!, row[i]!);
      if (gap !== null) spot.start = Math.max(spot.start, spots[p]!.start + spots[p]!.width + gap);
    }
  });
  for (let i = spots.length - 1; i >= 0; i--) {
    const spot = spots[i]!;
    spot.start = Math.min(spot.start, hi - spot.width);
    for (let n = i + 1; n < spots.length; n++) {
      const gap = apart(row[i]!, row[n]!);
      if (gap !== null) spot.start = Math.min(spot.start, spots[n]!.start - gap - spot.width);
    }
  }
  return spots.every(({ start }) => start >= lo - 1e-6) ? spots : null;
}

/** On a wall too short for them side by side the openings are made narrower, the widest first. */
function narrowed(row: readonly Going[], lo: number, hi: number) {
  const widest = Math.max(...row.map(({ stated }) => Math.min(stated, hi - lo)));
  for (let most = Math.floor(widest * 100); most > 0; most--) {
    const spots = settled(row, lo, hi, most / 100);
    if (spots) return spots;
  }
  return null;
}

/** Where each is stored on the walls of `corners`, by its place in the list. */
export function laidOnWalls(going: readonly Going[], corners: readonly RoomCorner[]): Map<number, Laid> {
  const laid = new Map<number, Laid>();
  for (const edge of new Set(going.map((g) => g.edge))) {
    const { alongX, lo, hi, at } = wallSpan(corners, edge);
    // In the order they had: by where each would be, two either side of a shortened wall's end changed places.
    const row = going.filter((g) => g.edge === edge).sort((a, b) => (a.was.edge === b.was.edge ? a.was.centre - b.was.centre : a.centre - b.centre));
    const put = (some: readonly Going[], spots: ReturnType<typeof settled>) =>
      some.forEach((g, i) => {
        const own = Math.min(g.stated, hi - lo);
        const { start, width } = spots?.[i] ?? { start: Math.min(Math.max(g.centre - own / 2, lo), hi - own), width: own };
        const middle = mm(start + width / 2);
        laid.set(g.index, { ...(alongX ? { x: middle, y: at } : { x: at, y: middle }), ...(width < own - 1e-6 && { width }) });
      });
    const all = settled(row, lo, hi);
    if (all) put(row, all);
    else {
      // A picture may hang over anything, so it takes no room from a door.
      const [openings, pictures] = [row.filter((g) => g.opening), row.filter((g) => !g.opening)];
      put(openings, settled(openings, lo, hi) ?? narrowed(openings, lo, hi));
      put(pictures, settled(pictures, lo, hi));
    }
  }
  return laid;
}

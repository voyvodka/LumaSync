// Windows and doors in their walls: no two on one stretch of a wall, nor one where a niche is.
import { type DoorStructure, type RoomCorner, type RoomMapConfig, resolveRoomFootprint, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { anchorWallItem, type WallAnchor } from "./roomStructures";

export type Opening = WindowStructure | DoorStructure;
/** One still to be put on a wall. */
export type Unplaced<T> = T extends unknown ? Omit<T, "id" | "x" | "y"> : never;
export type Walls = Pick<RoomMapConfig, "structures" | "dimensions" | "footprint">;

/** Left between two of them, for a door's casing and the board under a window. */
export const BETWEEN_OPENINGS = 0.1;
/** Smaller than this it is no opening. */
export const LEAST_OPENING_M = 0.3;

const cm = (v: number) => Math.round(v * 100) / 100;

/** Wall `edge` as something 0 m wide at its middle is anchored to it. */
export function wallOf(config: Walls, edge: number): WallAnchor | null {
  const corners = resolveRoomFootprint(config);
  const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
  return anchorWallItem({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: 0 }, config);
}

/** Where on a wall one may lie, from its one end to the other, `except` left out. */
export function freeParts(config: Walls, wall: Pick<WallAnchor, "edge" | "lo" | "hi">, except?: string): [number, number][] {
  const taken = resolveRoomStructures(config)
    .flatMap((s) => {
      const on = isWallStructure(s) && s.kind !== STRUCTURE_KINDS.PICTURE && s.id !== except ? anchorWallItem(s, config) : null;
      return on?.edge === wall.edge ? [[on.centre - on.width / 2 - BETWEEN_OPENINGS, on.centre + on.width / 2 + BETWEEN_OPENINGS] as const] : [];
    })
    .sort((a, b) => a[0] - b[0]);
  const parts: [number, number][] = [];
  let from = wall.lo;
  for (const [lo, hi] of [...taken, [wall.hi, wall.hi] as const]) {
    if (lo > from) parts.push([from, lo]);
    from = Math.max(from, hi);
  }
  return parts;
}

/** `item` with its middle as near `along` as wall `edge` has room for it, or null where it has none. One wider than
 *  its own wall stays as wide as that. */
export function openingOn(config: Walls, item: Opening, edge: number, along: number): WallAnchor | null {
  const wall = wallOf(config, edge);
  if (!wall) return null;
  const width = anchorWallItem(item, config)?.edge === edge ? Math.min(item.width, wall.hi - wall.lo) : item.width;
  let centre: number | null = null;
  for (const [lo, hi] of freeParts(config, wall, item.id)) {
    if (hi - lo < width - 1e-6) continue;
    const near = Math.min(Math.max(along, lo + width / 2), Math.max(hi - width / 2, lo + width / 2));
    if (centre === null || Math.abs(near - along) < Math.abs(centre - along)) centre = near;
  }
  return centre === null ? null : { ...wall, centre, width };
}

/** The stretch it lies in, which is as wide as it can be made. */
function stretchOf(config: Walls, item: Opening): { on: WallAnchor; lo: number; hi: number } | null {
  const on = anchorWallItem(item, config);
  const part = on && freeParts(config, on, item.id).find(([lo, hi]) => on.centre >= lo && on.centre <= hi);
  return part ? { on, lo: part[0], hi: part[1] } : null;
}

export function widestOpening(config: Walls, item: Opening): number {
  const stretch = stretchOf(config, item);
  // One an older room has over another is as wide as it is.
  return Math.max(stretch ? Math.floor((stretch.hi - stretch.lo) * 100 + 1e-6) / 100 : 0, item.width);
}

/** `item` made `width` wide about its middle, moved along where that would take it over the next one or past the wall. */
export function widenedOpening(config: Walls, item: Opening, width: number): RoomCorner & { width: number } {
  const stretch = stretchOf(config, item);
  if (!stretch || width <= item.width) return { x: item.x, y: item.y, width };
  const { on, lo, hi } = stretch;
  const centre = cm(Math.min(Math.max(on.centre, lo + width / 2), hi - width / 2));
  return { ...(on.alongX ? { x: centre, y: on.at } : { x: on.at, y: centre }), width };
}

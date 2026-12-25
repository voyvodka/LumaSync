// The room's walls from straight above: which of them the pointer is on, the outline a drag of one leaves, and
// the lengths that change with it.
import type { RoomCorner, RoomDimensions, RoomMapConfig } from "@/shared/contracts/roomMap";
import { resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { snapToStep } from "./pieceGeometry";
import { buildFootprint, type FootprintShape, type FootprintSide, moveFootprintWallClamped } from "./roomFootprint";
import { resizeRoomFromSide, type RoomSideResize } from "./roomResize";

export interface RoomWall {
  /** Its place in the outline. */
  index: number;
  a: RoomCorner;
  b: RoomCorner;
  /** The way out of the room. */
  out: RoomCorner;
  /** On the edge of the room's box, where a drag changes the room's size; null for one inside it. */
  side: FootprintSide | null;
}

/** How long a wall is, and how long it was before the drag. */
export interface WallLength {
  at: RoomCorner;
  out: RoomCorner;
  was: number | null;
  is: number;
}

const length = (a: RoomCorner, b: RoomCorner) => Math.hypot(b.x - a.x, b.y - a.y);

export function roomWalls(corners: readonly RoomCorner[], { widthMeters: w, depthMeters: d }: RoomDimensions): RoomWall[] {
  const pairs = corners.map((a, i) => [a, corners[(i + 1) % corners.length]!] as const);
  const turn = Math.sign(pairs.reduce((sum, [a, b]) => sum + a.x * b.y - b.x * a.y, 0)) || 1;
  return pairs.map(([a, b], index) => {
    const long = length(a, b) || 1;
    const side = a.y === b.y ? (a.y === 0 ? "top" : a.y === d ? "bottom" : null) : a.x === 0 ? "left" : a.x === w ? "right" : null;
    return { index, a, b, out: { x: (turn * (b.y - a.y)) / long, y: (turn * (a.x - b.x)) / long }, side };
  });
}

/** As thick as a wall is drawn, and as much further as makes it a target; into the room only a hair, which is the pieces'. */
const WALL_M = 0.1;
const PAST_PX = 6;
const INTO_PX = 4;

export function wallAt(walls: readonly RoomWall[], p: RoomCorner, pxPerMetre: number): RoomWall | null {
  const [past, into] = [WALL_M + PAST_PX / pxPerMetre, INTO_PX / pxPerMetre];
  let best: { wall: RoomWall; off: number } | null = null;
  for (const wall of walls) {
    const { a, b, out } = wall;
    const off = (p.x - a.x) * out.x + (p.y - a.y) * out.y;
    const [along, end] = [((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / length(a, b), length(a, b)];
    if (off < -into || off > past || along < -WALL_M || along > end + WALL_M) continue;
    if (!best || Math.abs(off) < best.off) best = { wall, off: Math.abs(off) };
  }
  return best?.wall ?? null;
}

/** Where a changed length stands: near the wall's start, clear of the TV wall's name over its middle. */
const SAID_AT = 0.22;

function said(outline: readonly RoomCorner[], dims: RoomDimensions, indexes: readonly number[], was: readonly RoomCorner[] | null): WallLength[] {
  const walls = roomWalls(outline, dims);
  const share = was ? SAID_AT : 0.5;
  const lengths = indexes.map((i): WallLength => {
    const { a, b, out } = walls[i]!;
    const [from, to] = a.x + a.y <= b.x + b.y ? [a, b] : [b, a];
    return {
      at: { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share },
      out,
      was: was && length(was[i]!, was[(i + 1) % was.length]!),
      is: length(a, b),
    };
  });
  // The two sides of a rectangle say the same: once, the one nearer the TV wall or the left.
  return lengths
    .sort((p, q) => p.at.y - q.at.y || p.at.x - q.at.x)
    .filter((l, i, all) => all.findIndex((o) => Math.abs(o.is - l.is) < 1e-6 && Math.abs((o.was ?? 0) - (l.was ?? 0)) < 1e-6) === i);
}

export interface WallPull {
  /** The room's outline as it would be, where it lies over the room of now. */
  outline: RoomCorner[];
  lengths: WallLength[];
  /** For an outer wall, the room it makes. */
  room: RoomSideResize | null;
  /** For one inside, the outline to store. */
  corners: RoomCorner[] | null;
}

const RESIZE_STEP_M = 0.05;

/** `wall` pulled from `from` to `to`, as far as the room allows; null where it goes nowhere. */
export function pullWall(config: Pick<RoomMapConfig, "dimensions" | "footprint">, wall: RoomWall, from: RoomCorner, to: RoomCorner): WallPull | null {
  const { dimensions } = config;
  const corners = resolveRoomFootprint(config);
  const n = corners.length;
  const beside = [(wall.index + n - 1) % n, (wall.index + 1) % n];
  if (wall.side === null) {
    const axis = wall.a.y === wall.b.y ? "y" : "x";
    const moved = moveFootprintWallClamped(corners, dimensions, wall.index, to[axis] - from[axis]);
    if (!moved || moved[wall.index]![axis] === corners[wall.index]![axis]) return null;
    return { outline: moved, lengths: said(moved, dimensions, beside, corners), room: null, corners: moved };
  }
  const pull = snapToStep((to.x - from.x) * wall.out.x + (to.y - from.y) * wall.out.y, RESIZE_STEP_M);
  let room: RoomSideResize | null = null;
  // Pulled past what the outline holds it lands on the last step that holds, wherever the pointer went by then.
  for (let steps = Math.round(Math.abs(pull) / RESIZE_STEP_M); steps > 0 && !room; steps--) {
    room = resizeRoomFromSide(dimensions, config.footprint, wall.side, Math.sign(pull) * steps * RESIZE_STEP_M);
  }
  if (!room || (room.dimensions.widthMeters === dimensions.widthMeters && room.dimensions.depthMeters === dimensions.depthMeters)) return null;
  const { shift } = room;
  const next = resolveRoomFootprint(room);
  const lengths = said(next, room.dimensions, beside, corners).map((l) => ({ ...l, at: { x: l.at.x - shift.x, y: l.at.y - shift.y } }));
  return { outline: next.map((c) => ({ x: c.x - shift.x, y: c.y - shift.y })), lengths, room, corners: null };
}

/** A cut slid along the walls: the outline it makes, and what it leaves of the wall to each side of it. */
export function slidShape(shape: FootprintShape, dims: RoomDimensions): Pick<WallPull, "outline" | "lengths"> {
  const outline = resolveRoomFootprint({ dimensions: dims, footprint: buildFootprint(shape, dims) });
  if (shape.kind !== "U" && shape.kind !== "T") return { outline, lengths: [] };
  const level = shape.side === "top" || shape.side === "bottom";
  const walls = roomWalls(outline, dims);
  const beside = walls.filter((w) => (shape.kind === "U" ? w.side === shape.side : w.side === null && (w.a.y === w.b.y) === level));
  return { outline, lengths: said(outline, dims, beside.map((w) => w.index), null) };
}

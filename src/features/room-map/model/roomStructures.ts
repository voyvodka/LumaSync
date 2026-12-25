// Where a room's structures stand. A window, door or niche stores only a point and a width; the wall
// it is set in is read here, at draw time, so a reshaped room keeps it on a wall.
import { type DoorStructure, type RoomCorner, type RoomMapConfig, resolveRoomFootprint, STRUCTURE_KINDS, type WallStructure } from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

export interface WallAnchor {
  /** The outline's edge, corner `edge` to the next. */
  edge: number;
  /** The wall runs along x (the TV or back wall) rather than along y. */
  alongX: boolean;
  /** Its y when along x, its x when along y. */
  at: number;
  /** The item's middle along the wall, moved in so the whole width fits. */
  centre: number;
  /** Cut to the wall's length when longer. */
  width: number;
  /** Where the wall itself runs from and to, on the same axis as `centre`. */
  lo: number;
  hi: number;
  /** +1 or -1: which way from the wall the room is, on the axis across it. */
  inward: 1 | -1;
}

/** The wall an item is set in: the nearest wall it stands in front of, or else the nearest wall at
 *  all, measured to its ends. */
export function anchorWallItem(item: Pick<WallStructure, "x" | "y" | "width">, config: Pick<RoomMapConfig, "footprint" | "dimensions">): WallAnchor | null {
  const corners = resolveRoomFootprint(config);
  let best: { edge: number; alongX: boolean; at: number; lo: number; hi: number; distance: number } | null = null;
  for (let i = 0; i < corners.length; i++) {
    const a = corners[i]!;
    const b = corners[(i + 1) % corners.length]!;
    const alongX = a.y === b.y;
    const lo = alongX ? Math.min(a.x, b.x) : Math.min(a.y, b.y);
    const hi = alongX ? Math.max(a.x, b.x) : Math.max(a.y, b.y);
    if (hi - lo < 1e-6) continue;
    const at = alongX ? a.y : a.x;
    const along = alongX ? item.x : item.y;
    const across = Math.abs((alongX ? item.y : item.x) - at);
    const past = along < lo ? lo - along : along > hi ? along - hi : 0;
    const distance = Math.hypot(across, past);
    if (!best || distance < best.distance - 1e-9) best = { edge: i, alongX, at, lo, hi, distance };
  }
  if (!best) return null;
  const width = Math.min(item.width, best.hi - best.lo);
  const along = best.alongX ? item.x : item.y;
  const centre = Math.min(Math.max(along, best.lo + width / 2), best.hi - width / 2);
  // A hair to one side of the wall's middle: that side is the room's when it is inside the outline.
  const probe = 0.05;
  const px = best.alongX ? centre : best.at + probe;
  const py = best.alongX ? best.at + probe : centre;
  const inward = inside(px, py, corners) ? 1 : -1;
  return { edge: best.edge, alongX: best.alongX, at: best.at, centre, width, lo: best.lo, hi: best.hi, inward };
}

/** The two ends of a wall item, along its wall. */
export function wallEnds(anchor: WallAnchor): [RoomCorner, RoomCorner] {
  const lo = anchor.centre - anchor.width / 2;
  const hi = anchor.centre + anchor.width / 2;
  return anchor.alongX
    ? [{ x: lo, y: anchor.at }, { x: hi, y: anchor.at }]
    : [{ x: anchor.at, y: lo }, { x: anchor.at, y: hi }];
}

/** A door from above: where its leaf hangs, where the leaf ends standing open square to the wall, and the
 *  side of the gap it shuts against. The last field turns the arc from there to the open leaf. */
export function doorSwing({ hinge: side, swing }: Pick<DoorStructure, "hinge" | "swing">, anchor: WallAnchor): { hinge: RoomCorner; jamb: RoomCorner; leafEnd: RoomCorner; sweep: 0 | 1 } {
  const [lo, hi] = wallEnds(anchor);
  // Left as someone inside sees it, facing the wall; y grows down the plan.
  const leftIsHigh = anchor.alongX ? anchor.inward === -1 : anchor.inward === 1;
  const [hinge, jamb] = (side === "left") === leftIsHigh ? [hi, lo] : [lo, hi];
  const out = anchor.width * (swing === "in" ? anchor.inward : -anchor.inward);
  const leafEnd = anchor.alongX ? { x: hinge.x, y: hinge.y + out } : { x: hinge.x + out, y: hinge.y };
  const turn = (jamb.x - hinge.x) * (leafEnd.y - hinge.y) - (jamb.y - hinge.y) * (leafEnd.x - hinge.x);
  return { hinge, jamb, leafEnd, sweep: turn > 0 ? 1 : 0 };
}

export interface WallOpening {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** To each side of the wall's line: past the gap cut out of it and the glass drawn in one. */
const OPENING_REACH_M = 0.05;

/** The doors and windows as the plan cuts them out of their walls. */
export function wallOpenings(config: Pick<RoomMapConfig, "structures" | "footprint" | "dimensions">): WallOpening[] {
  return resolveRoomStructures(config).flatMap((s) => {
    const anchor = s.kind === STRUCTURE_KINDS.DOOR || s.kind === STRUCTURE_KINDS.WINDOW ? anchorWallItem(s, config) : null;
    if (!anchor) return [];
    const [along, across] = [anchor.centre - anchor.width / 2, anchor.at - OPENING_REACH_M];
    const deep = 2 * OPENING_REACH_M;
    return [anchor.alongX ? { x: along, y: across, width: anchor.width, height: deep } : { x: across, y: along, width: deep, height: anchor.width }];
  });
}

/** How wide the frame round a door is, outside its opening. */
export const DOOR_CASING_M = 0.05;

/** How what hangs on it is turned, as a piece's `rotation` in radians: along the wall its x, into the room its z. */
export const wallFacing = ({ alongX, inward }: Pick<WallAnchor, "alongX" | "inward">): number => ((alongX ? 1 - inward : 2 + inward) * Math.PI) / 2;

export function inside(x: number, y: number, corners: readonly RoomCorner[]): boolean {
  let within = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i++) {
    const a = corners[i]!;
    const b = corners[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) within = !within;
  }
  return within;
}

const SHIFTED_KEYS = ["x", "y", "x1", "y1", "x2", "y2"] as const;
export const WALL_KINDS: ReadonlySet<unknown> = new Set([STRUCTURE_KINDS.WINDOW, STRUCTURE_KINDS.DOOR, STRUCTURE_KINDS.NICHE, STRUCTURE_KINDS.PICTURE]);

type Outline = Pick<RoomMapConfig, "footprint" | "dimensions">;

const heading = (corners: readonly RoomCorner[], i: number) => {
  const [a, b] = [corners[i]!, corners[(i + 1) % corners.length]!];
  return `${Math.sign(b.x - a.x)}${Math.sign(b.y - a.y)}`;
};

/** Whether the walls run the same ways in the same order, so wall `i` of one is wall `i` of the other. */
export const sameWalls = (from: readonly RoomCorner[], to: readonly RoomCorner[]): boolean => from.length === to.length && from.every((_, i) => heading(from, i) === heading(to, i));

/** A wall item goes back on its own wall: shifted alone, a moved wall left it nearer another, and past the
 *  end of one pulled in under it as near the next. An outline whose walls run other ways has others. */
export function moveStructures(stored: unknown, shift: { x: number; y: number }, from: Outline, to: Outline): unknown[] | undefined {
  if (!Array.isArray(stored)) return undefined;
  const before = resolveRoomFootprint(from);
  const after = resolveRoomFootprint(to);
  const same = sameWalls(before, after);
  return stored.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const was = entry as Record<string, unknown>;
    const next: Record<string, unknown> = { ...was };
    for (const key of SHIFTED_KEYS) {
      const value = next[key];
      if (typeof value === "number" && Number.isFinite(value)) next[key] = value + (key.startsWith("x") ? shift.x : shift.y);
    }
    const { x, y, width } = was;
    if (!WALL_KINDS.has(was.kind) || !finite(x) || !finite(y) || !finite(width) || width <= 0 || !same) return next;
    const anchor = anchorWallItem({ x, y, width }, from);
    if (!anchor) return next;
    const a = after[anchor.edge]!;
    const b = after[(anchor.edge + 1) % after.length]!;
    const [axis, across] = anchor.alongX ? (["x", "y"] as const) : (["y", "x"] as const);
    const [lo, hi] = [Math.min(a[axis], b[axis]), Math.max(a[axis], b[axis])];
    const half = Math.min(width, hi - lo) / 2;
    next[axis] = Math.min(Math.max(next[axis] as number, lo + half), hi - half);
    next[across] = a[across];
    return next;
  });
}

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

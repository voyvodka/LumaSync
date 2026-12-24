// What a typed size does to a room, measured from outside: its own reading of the walls and of what lies on
// what, so the rule under test is not asked whether it kept its promise.
import { type RoomCorner, type RoomDimensions, type RoomMapConfig, resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { ROOM_TEMPLATES } from "../../roomTemplates";

export interface Covered {
  id: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** Growth and loss in metres, width and depth. */
export const SIZES: readonly (readonly [number, number])[] = [[1, 0.6], [0.5, 0], [0, 0.5], [2, 1.5], [-0.4, -0.4], [-0.6, 0], [-0.8, -0.6]];

/** The ready rooms people start from. The shop floor of every model is not one, and a blank room has nothing in it. */
export const READY_ROOMS = ROOM_TEMPLATES.filter(({ id }) => id !== "showroom" && id !== "empty");

export function grown({ dimensions: d }: RoomMapConfig, dw: number, dd: number): RoomDimensions {
  const cm = (v: number) => Math.round(v * 100) / 100;
  return { ...d, widthMeters: cm(d.widthMeters + dw), depthMeters: cm(d.depthMeters + dd) };
}

export function covered(id: string, p: { x: number; y: number; width: number; height: number; rotation?: number }): Covered {
  const turn = ((p.rotation ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.abs(Math.cos(turn)), Math.abs(Math.sin(turn))];
  const [x, y] = [p.x + p.width / 2, p.y + p.height / 2];
  const [hx, hy] = [(p.width * c + p.height * s) / 2, (p.width * s + p.height * c) / 2];
  return { id, x0: x - hx, x1: x + hx, y0: y - hy, y1: y + hy };
}

export const piecesOf = (room: RoomMapConfig): Covered[] => [...room.furniture.map((f) => covered(f.id, f)), ...(room.tvAnchor ? [covered("tv", room.tvAnchor)] : [])];

const SIDES = ["x0", "x1", "y0", "y1"] as const;
type Side = (typeof SIDES)[number];
export const TOUCHING_M = 0.06;

/** From that side of the box to the nearest wall past it that runs along it. */
export function wallGap(b: Covered, side: Side, outline: readonly RoomCorner[]): number {
  const across = side[0] === "x";
  let nearest = Infinity;
  outline.forEach((p, i) => {
    const q = outline[(i + 1) % outline.length]!;
    if ((p.x === q.x) !== across) return;
    const [lo, hi] = across ? [Math.min(p.y, q.y), Math.max(p.y, q.y)] : [Math.min(p.x, q.x), Math.max(p.x, q.x)];
    if (Math.min(hi, across ? b.y1 : b.x1) - Math.max(lo, across ? b.y0 : b.x0) < 0.02) return;
    const at = across ? p.x : p.y;
    const gap = side[1] === "0" ? b[side] - at : at - b[side];
    if (gap > -TOUCHING_M && Math.abs(gap) < nearest) nearest = Math.abs(gap);
  });
  return nearest;
}

export const wallsTouched = (b: Covered, outline: readonly RoomCorner[]): Side[] => SIDES.filter((side) => wallGap(b, side, outline) < TOUCHING_M);

function holds(outline: readonly RoomCorner[], x: number, y: number): boolean {
  let inside = false;
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  });
  return inside;
}

/** Every corner, 3 cm in, inside the outline. */
export const isInside = (b: Covered, outline: readonly RoomCorner[]): boolean => {
  const inset = (v: number, middle: number) => v + Math.sign(middle - v) * Math.min(0.03, Math.abs(middle - v));
  const [mx, my] = [(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2];
  return [b.x0, b.x1].every((x) => [b.y0, b.y1].every((y) => holds(outline, inset(x, mx), inset(y, my))));
};

const isRug = ({ id }: Covered) => id.startsWith("rug");

/** Pairs that share more than 5 cm both ways, rugs aside. */
export function overlaps(pieces: readonly Covered[]): Set<string> {
  const found = new Set<string>();
  const solid = pieces.filter((p) => !isRug(p));
  solid.forEach((a, i) => {
    for (const b of solid.slice(i + 1)) {
      if (Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 0.05 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 0.05) found.add(`${a.id}+${b.id}`);
    }
  });
  return found;
}

export interface Measured {
  /** Walls touched before, and how many of those are still touched. */
  touched: number;
  /** `piece.side` for each wall let go of. */
  lost: string[];
  newOverlaps: string[];
  outside: string[];
}

export function measure(before: RoomMapConfig, after: RoomMapConfig): Measured {
  const [from, to] = [resolveRoomFootprint(before), resolveRoomFootprint(after)];
  const [was, now] = [piecesOf(before), piecesOf(after)];
  const contacts = was.flatMap((piece) => wallsTouched(piece, from).map((side) => ({ piece, side })));
  const lay = overlaps(was);
  return {
    touched: contacts.length,
    lost: contacts.filter(({ piece, side }) => wallGap(now.find((p) => p.id === piece.id)!, side, to) >= TOUCHING_M).map(({ piece, side }) => `${piece.id}.${side}`),
    newOverlaps: [...overlaps(now)].filter((pair) => !lay.has(pair)),
    outside: now.filter((piece) => !isInside(piece, to)).map(({ id }) => id),
  };
}

// A desk from above: its run along the back and the wing of a corner one, for the 3D room, the flat picture and whatever
// asks what stands on it. In the piece's own frame: x across, y from the back edge to the sitter (the scene's z).
import { DESK_LEGS, DESK_SHAPES, type DeskLegs, type DeskShape, type FurniturePlacement, resolveDeskStyle } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

export interface LocalRect {
  x: number;
  y: number;
  hw: number;
  hd: number;
}

export type Side = -1 | 1;

export interface DeskPlan {
  /** What its size has room for: a corner too small for its wing is straight. */
  shape: DeskShape;
  runD: number;
  /** Which end the wing goes on from, or 0; `wingW` across it. */
  wing: Side | 0;
  wingW: number;
}

/** The least width and depth a shape is drawn at; a handle and a typed size stop there. */
export const DESK_MIN = {
  straight: [0.1, 0.1],
  curved: [0.9, 0.55],
  cornerLeft: [1.2, 1.0],
  cornerRight: [1.2, 1.0],
} as const satisfies Record<DeskShape, readonly [number, number]>;

/** What picking a shape takes a smaller desk up to, where the room has it. */
export const DESK_START = {
  straight: [0.1, 0.1],
  curved: [0.9, 0.55],
  cornerLeft: [1.6, 1.4],
  cornerRight: [1.6, 1.4],
} as const satisfies Record<DeskShape, readonly [number, number]>;

/** The least width, and depth of the run, each kind of legs is built at: below, a chest or two columns have no room
 *  and splayed legs meet. The frame shrinks with the desk. */
export const LEGS_LEAST: Partial<Record<DeskLegs, readonly [number, number]>> = { wood: [0.4, 0.3], lift: [0.75, 0.38], drawers: [0.75, 0.38] };

export function legsFit(legs: DeskLegs, width: number, runD: number): boolean {
  const [leastW, leastRun] = LEGS_LEAST[legs] ?? [0, 0];
  return width >= leastW - 1e-6 && runD >= leastRun - 1e-6;
}

export const wingSide = (shape: DeskShape): Side | 0 => (shape === DESK_SHAPES.CORNER_LEFT ? -1 : shape === DESK_SHAPES.CORNER_RIGHT ? 1 : 0);

export const wingWidth = (width: number) => clamp(width * 0.36, 0.5, 0.6);

export function deskPlan(width: number, depth: number, shape: DeskShape = DESK_SHAPES.STRAIGHT): DeskPlan {
  const [minW, minD] = DESK_MIN[shape];
  const fits = width >= minW - 1e-6 && depth >= minD - 1e-6;
  const wing = fits ? wingSide(shape) : 0;
  if (wing === 0) return { shape: fits ? shape : DESK_SHAPES.STRAIGHT, runD: depth, wing, wingW: 0 };
  return { shape, runD: clamp(depth * 0.5, 0.55, 0.7), wing, wingW: wingWidth(width) };
}

/** The shape a desk is drawn in at the size it has. */
export const drawnShape = (item: Pick<FurniturePlacement, "width" | "height" | "type" | "variant" | "deskShape" | "deskLegs" | "deskLegTone">): DeskShape =>
  deskPlan(item.width, item.height, resolveDeskStyle(item)?.shape).shape;

/** What a piece covers in its own frame: its box, or a corner desk's run and then its wing before it. */
export function coveredRects(item: Pick<FurniturePlacement, "width" | "height" | "type" | "variant" | "deskShape" | "deskLegs" | "deskLegTone">): LocalRect[] {
  const { width: w, height: d } = item;
  const { runD, wing, wingW } = deskPlan(w, d, resolveDeskStyle(item)?.shape);
  if (wing === 0) return [{ x: 0, y: 0, hw: w / 2, hd: d / 2 }];
  return [
    { x: 0, y: (runD - d) / 2, hw: w / 2, hd: runD / 2 },
    { x: (wing * (w - wingW)) / 2, y: runD / 2, hw: wingW / 2, hd: (d - runD) / 2 },
  ];
}

/** The same on the plan, each as a piece of its own: what a snap meets, and what a new piece keeps clear of. */
export function coveredPieces(item: FurniturePlacement): FurniturePlacement[] {
  const rects = coveredRects(item);
  return rects.length === 1 ? [item] : rects.map((rect) => pieceOf(item, rect));
}

/** One of `item`'s own rectangles as a piece turned as it is. */
export function pieceOf(item: FurniturePlacement, { x, y, hw, hd }: LocalRect): FurniturePlacement {
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const cx = item.x + item.width / 2 + x * Math.cos(a) - y * Math.sin(a);
  const cy = item.y + item.height / 2 + x * Math.sin(a) + y * Math.cos(a);
  return { ...item, x: cx - hw, y: cy - hd, width: hw * 2, height: hd * 2 };
}

/** How far a curved front comes in at its middle. */
export const deskBow = (depth: number) => Math.min(0.1, depth * 0.13);

type Point = readonly [number, number];
const ARC_STEPS = 5;
const CURVE_STEPS = 24;
/** How round the hollow between a wing and its run is. */
export const INNER_CORNER = 0.09;
const QUARTER = Math.PI / 2;

const arc = (cx: number, cy: number, radius: number, from: number, to: number): Point[] =>
  Array.from({ length: ARC_STEPS + 1 }, (_, i) => {
    const a = from + ((to - from) * i) / ARC_STEPS;
    return [cx + radius * Math.cos(a), cy + radius * Math.sin(a)] as const;
  });

/** The front edge from the left end to the right, and the radius of the two corners at the back. */
export function deskFront(width: number, depth: number, { shape, runD, wing, wingW }: DeskPlan): { front: Point[]; r: number } {
  const [hw, hd] = [width / 2, depth / 2];
  const runFront = runD - hd;
  const r = shape === DESK_SHAPES.STRAIGHT ? 0.012 : shape === DESK_SHAPES.CURVED ? 0.05 : 0.03;
  const front = arc(r - hw, (wing < 0 ? hd : runFront) - r, r, 2 * QUARTER, QUARTER);
  if (wing < 0) {
    const inner = wingW - hw;
    front.push(...arc(inner - r, hd - r, r, QUARTER, 0), ...arc(inner + INNER_CORNER, runFront + INNER_CORNER, INNER_CORNER, 2 * QUARTER, 3 * QUARTER));
  }
  if (shape === DESK_SHAPES.CURVED) {
    // Straight at each end, then in toward the screen and out again.
    const [from, bow] = [hw * 0.82, deskBow(depth)];
    for (let i = 0; i <= CURVE_STEPS; i++) {
      const t = (2 * i) / CURVE_STEPS - 1;
      front.push([t * from, runFront - bow * (0.5 + 0.5 * Math.cos(Math.PI * t)) ** 0.8]);
    }
  }
  if (wing > 0) {
    const inner = hw - wingW;
    front.push(...arc(inner - INNER_CORNER, runFront + INNER_CORNER, INNER_CORNER, 3 * QUARTER, 4 * QUARTER), ...arc(inner + r, hd - r, r, 2 * QUARTER, QUARTER));
  }
  front.push(...arc(hw - r, (wing > 0 ? hd : runFront) - r, r, QUARTER, 0));
  return { front, r };
}

/** The whole top's outline, from its left end along the front and round by the back. */
export function deskOutline(width: number, depth: number, plan: DeskPlan): Point[] {
  const { front, r } = deskFront(width, depth, plan);
  const [hw, hd] = [width / 2, depth / 2];
  return [...front, ...arc(hw - r, r - hd, r, 0, -QUARTER), ...arc(r - hw, r - hd, r, -QUARTER, -2 * QUARTER)];
}

/** Where a desk's chest and its lifting columns stand. */
export interface DeskStand {
  /** At that end of the run or at the front of the wing; null where a computer has taken every place. */
  chest: { side: Side; at: "run" | "wing" } | null;
  /** `across`: its foot lies across the wing rather than from the back to the front. */
  columns: Array<{ x: number; z: number; across: boolean }>;
}

export const CHEST_WIDTH = 0.38;
/** Half a column across, and what is left between it and a computer. */
const COLUMN_HALF = 0.0375;
const APART = 0.012;
const SEARCH_STEP = 0.01;

type Span = readonly [number, number];

/** The place nearest `want` from `lo` to `hi` where a column meets none of `taken`; `want` where there is none. */
function clearOf(want: number, lo: number, hi: number, taken: readonly Span[]): number {
  const free = (at: number) => at >= lo - 1e-9 && at <= hi + 1e-9 && taken.every(([a, b]) => at + COLUMN_HALF + APART <= a || at - COLUMN_HALF - APART >= b);
  for (let off = 0; off <= hi - lo; off += SEARCH_STEP) for (const at of [want - off, want + off]) if (free(at)) return at;
  return want;
}

/** Worked out from the computers now `beneath` the desk, so its legs keep clear of one put there before them,
 *  after them, or dragged along under it. */
export function deskStand(width: number, depth: number, { runD, wing, wingW }: DeskPlan, legs: DeskLegs, beneath: readonly LocalRect[] = []): DeskStand {
  const [hw, hd] = [width / 2, depth / 2];
  const runFront = runD - hd;
  if (legs === DESK_LEGS.DRAWERS) {
    const meets = (side: Side, inFrom: number, y0: number, y1: number) =>
      beneath.some((b) => side * b.x + b.hw > hw - inFrom && side * b.x - b.hw < hw && b.y - b.hd < y1 && b.y + b.hd > y0);
    const run = ([1, -1] as const).find((side) => side !== wing && !meets(side, CHEST_WIDTH + 0.03, -hd, runFront));
    if (run) return { chest: { side: run, at: "run" }, columns: [] };
    const onWing = wing !== 0 && !meets(wing, wingW, hd - CHEST_WIDTH - 0.04, hd);
    return { chest: onWing ? { side: wing, at: "wing" } : null, columns: [] };
  }
  if (legs !== DESK_LEGS.LIFT) return { chest: null, columns: [] };
  const underRun = beneath.filter((b) => b.y - b.hd < runFront);
  /** In from that end, what is taken. */
  const from = (side: Side): Span[] => underRun.map((b) => [hw - side * b.x - b.hw, hw - side * b.x + b.hw]);
  const middle = runD / 2 - hd;
  const usual = Math.min(0.3, width * 0.17);
  if (wing === 0) {
    // As far in at both ends, so what one gives way to moves the other as well.
    const inset = clearOf(usual, 0.06, width * 0.35, [...from(-1), ...from(1)]);
    return { chest: null, columns: [-1, 1].map((side) => ({ x: side * (hw - inset), z: middle, across: false })) };
  }
  const run = ([-1, 1] as const).map((side) => {
    const inset = side === wing ? clearOf(wingW / 2, 0.06, wingW, from(side)) : clearOf(usual, 0.06, width * 0.35, from(side));
    return { x: side * (hw - inset), z: middle, across: false };
  });
  const underWing = beneath.filter((b) => wing * b.x + b.hw > hw - wingW).map((b): Span => [b.y - b.hd, b.y + b.hd]);
  const front = { x: wing * (hw - wingW / 2), z: clearOf(hd - Math.min(0.24, (depth - runD) * 0.35), runFront + 0.05, hd - 0.05, underWing), across: true };
  return { chest: null, columns: [...run, front] };
}

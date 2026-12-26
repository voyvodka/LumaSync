import { FURNITURE_VARIANTS, resolveStripWrap, stripPoints, translateStrip, type UsbStripPlacement } from "@/shared/contracts/roomMap";

// A piece on the plan as its box: `x`/`y` the unrotated top-left, `w` across and `h` deep, turned `r`
// degrees about its centre, all in room metres.
export interface PieceBox {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
}

/** `box` as the hand has it: carried, and turned about its middle. */
export const carried = (box: PieceBox, by: { dx: number; dy: number; turn: number } | null): PieceBox =>
  by ? { ...box, x: box.x + by.dx, y: box.y + by.dy, r: (((box.r + by.turn) % 360) + 360) % 360 } : box;

/** Half the width and depth of what the turned box covers on the plan. */
export function coveredHalf(box: Pick<PieceBox, "w" | "h" | "r">): { hx: number; hy: number } {
  const t = (box.r * Math.PI) / 180;
  const c = Math.abs(Math.cos(t));
  const s = Math.abs(Math.sin(t));
  return { hx: (box.w * c + box.h * s) / 2, hy: (box.w * s + box.h * c) / 2 };
}

/** The box moved, not resized, so what it covers stays inside the room; one larger than the room is centred. */
export function clampInsideRoom(box: PieceBox, room: { width: number; depth: number }): PieceBox {
  const { hx, hy } = coveredHalf(box);
  const cx = box.x + box.w / 2;
  const cy = box.y + box.h / 2;
  const nx = hx * 2 >= room.width ? room.width / 2 : Math.min(Math.max(cx, hx), room.width - hx);
  const ny = hy * 2 >= room.depth ? room.depth / 2 : Math.min(Math.max(cy, hy), room.depth - hy);
  return { ...box, x: nx - box.w / 2, y: ny - box.h / 2 };
}

export function snapToStep(value: number, step: number): number {
  return step > 0 ? Math.round(value / step) * step : value;
}

/**
 * The box after a handle with signs `sx`/`sy` travelled (`dx`, `dy`) metres on the plan: it grows
 * along the handle's own axes and the opposite side or corner stays where it was. ⇧ keeps the
 * proportions from a corner; sizes land on `step` when it is set. A side the handle does not move
 * stays as it is, under `min` too: a TV 8 cm deep keeps its depth when its length changes. `min` is
 * one for both sides, or the width's and the depth's. What `fits` turns down is grown as far as it allows, each side by
 * itself, to the centimetre.
 */
export function resizeFromHandle(
  start: PieceBox,
  signs: { sx: -1 | 0 | 1; sy: -1 | 0 | 1 },
  dx: number,
  dy: number,
  options: { min: number | readonly [number, number]; step: number; keepRatio: boolean; fits?: (box: PieceBox) => boolean },
): PieceBox {
  const [minW, minH] = typeof options.min === "number" ? [options.min, options.min] : options.min;
  const t = (start.r * Math.PI) / 180;
  const cos = Math.cos(t);
  const sin = Math.sin(t);
  // The travel in the piece's own axes.
  const lx = dx * cos + dy * sin;
  const ly = -dx * sin + dy * cos;
  let w = signs.sx === 0 ? start.w : start.w + signs.sx * lx;
  let h = signs.sy === 0 ? start.h : start.h + signs.sy * ly;
  const whole = options.keepRatio && signs.sx !== 0 && signs.sy !== 0;
  if (whole) {
    const k = Math.max(w / start.w, h / start.h);
    w = start.w * k;
    h = start.h * k;
  }
  if (signs.sx !== 0) w = Math.max(minW, snapToStep(w, options.step));
  if (signs.sy !== 0) h = Math.max(minH, snapToStep(h, options.step));
  // The fixed point: the side or corner opposite the handle, in the plan's frame.
  const ax = (-signs.sx * start.w) / 2;
  const ay = (-signs.sy * start.h) / 2;
  const cx0 = start.x + start.w / 2;
  const cy0 = start.y + start.h / 2;
  const anchorX = cx0 + ax * cos - ay * sin;
  const anchorY = cy0 + ax * sin + ay * cos;
  const sized = (w: number, h: number): PieceBox => {
    const bx = (-signs.sx * w) / 2;
    const by = (-signs.sy * h) / 2;
    const cx = anchorX - (bx * cos - by * sin);
    const cy = anchorY - (bx * sin + by * cos);
    return { ...start, x: cx - w / 2, y: cy - h / 2, w, h };
  };
  const { fits } = options;
  if (!fits || fits(sized(w, h))) return sized(w, h);
  if (whole) {
    const k = furthest(1, Math.max(w / start.w, h / start.h), (by) => fits(sized(start.w * by, start.h * by)));
    const across = Math.max(start.w, cmDown(start.w * k));
    return sized(across, (across * start.h) / start.w);
  }
  w = furthest(start.w, w, (side) => fits(sized(side, start.h)));
  if (w > start.w) w = Math.max(start.w, cmDown(w));
  h = furthest(start.h, h, (side) => fits(sized(w, side)));
  if (h > start.h) h = Math.max(start.h, cmDown(h));
  return sized(w, h);
}

const cmDown = (v: number) => Math.floor(v * 100 + 1e-6) / 100;

/** As far from `from`, which is good, toward `to` as `good` holds, to a tenth of a millimetre. */
function furthest(from: number, to: number, good: (at: number) => boolean): number {
  if (good(to)) return to;
  let [near, far] = [from, to];
  while (Math.abs(far - near) > 1e-4) {
    const at = (near + far) / 2;
    if (good(at)) near = at;
    else far = at;
  }
  return near;
}

/** On the grid line within `reach` of it, else where it is: snapping to every step jumped half a metre. */
export function toGrid(value: number, step: number, reach: number): number {
  const onLine = snapToStep(value, step);
  return Math.abs(onLine - value) <= reach ? onLine : value;
}

/** How far a box from `from`, `size` long, is off the grid line one of its sides is near, the nearer of the two;
 *  0 with none in reach. The lines are counted from 0, the room's middle. */
export function sideToGrid(from: number, size: number, step: number, reach: number): number {
  const [a, b] = [from, from + size].map((side) => toGrid(side, step, reach) - side) as [number, number];
  return a !== 0 && (b === 0 || Math.abs(a) <= Math.abs(b)) ? a : b;
}

/** How deep a monitor's panel is on the plan, the followed one's and any other's. */
export const PANEL_DEPTH_M = 0.05;

/** What a wall holds a piece by: all of it, and a monitor by its panel over the middle of its foot. Held by the foot,
 *  one that hangs on a wall came 7.5 cm off it with the next edit. */
export function wallHeld<T extends { y: number; height: number; variant?: string }>(piece: T): T {
  if (piece.variant !== FURNITURE_VARIANTS.MONITOR || piece.height <= PANEL_DEPTH_M) return piece;
  return { ...piece, y: piece.y + (piece.height - PANEL_DEPTH_M) / 2, height: PANEL_DEPTH_M };
}

/** A piece carried and put down with its middle at (`centreX`, `centreY`) on the
 *  plan, turned `turnDeg` more: it lands inside the room, to the centimetre. */
export function landCarriedPiece<T extends { x: number; y: number; width: number; height: number; rotation?: number }>(
  piece: T,
  centreX: number,
  centreY: number,
  turnDeg: number,
  room: { width: number; depth: number },
): T {
  const rotation = ((((piece.rotation ?? 0) + turnDeg) % 360) + 360) % 360;
  const { height } = wallHeld(piece);
  const box = clampInsideRoom({ x: centreX - piece.width / 2, y: centreY - height / 2, w: piece.width, h: height, r: rotation }, room);
  return { ...piece, x: Math.round(box.x * 100) / 100, y: Math.round((box.y - (piece.height - height) / 2) * 100) / 100, rotation };
}

export interface RoomBox {
  width: number;
  depth: number;
}

export function roomBoxOf(config: { dimensions: { widthMeters: number; depthMeters: number } }): RoomBox {
  return { width: config.dimensions.widthMeters, depth: config.dimensions.depthMeters };
}

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** A placed piece slid inside the room and never resized: a turn or a move passes through angles
 *  where a long piece does not fit, and cutting it there kept it short for good. */
export function slidInside<T extends { x: number; y: number; width: number; height: number; rotation?: number }>(
  piece: T,
  room: RoomBox,
): T {
  const held = wallHeld(piece);
  const box = clampInsideRoom({ x: piece.x, y: held.y, w: piece.width, h: held.height, r: piece.rotation ?? 0 }, room);
  const x = mm(box.x);
  const y = mm(box.y + piece.y - held.y);
  return x === piece.x && y === piece.y ? piece : { ...piece, x, y };
}

/** An edited piece kept inside: cut to the room only when its size is what changed. */
export function keepEditedInside<T extends { x: number; y: number; width: number; height: number; rotation?: number }>(
  before: T,
  after: T,
  room: RoomBox,
): T {
  const resized = before.width !== after.width || before.height !== after.height;
  return resized ? keepPlacedInside(after, room) : slidInside(after, room);
}

/**
 * A placed rectangle (furniture, the TV) kept inside the room whatever put it there — a typed X of
 * −5 sent a sofa off the plan, out of reach of the pointer. A square-turned piece longer than the
 * room is cut to it first; at any other angle one too big is centred.
 */
export function keepPlacedInside<T extends { x: number; y: number; width: number; height: number; rotation?: number }>(
  piece: T,
  room: RoomBox,
): T {
  const r = (((piece.rotation ?? 0) % 360) + 360) % 360;
  const held = wallHeld(piece);
  let { width, height } = held;
  if (r % 180 === 0) {
    width = Math.min(width, room.width);
    height = Math.min(height, room.depth);
  } else if (r % 180 === 90) {
    width = Math.min(width, room.depth);
    height = Math.min(height, room.width);
  }
  const box = clampInsideRoom({ x: piece.x, y: held.y, w: width, h: height, r }, room);
  const next = { ...piece, x: mm(box.x), y: mm(box.y + piece.y - held.y), width: mm(width), height: mm(held === piece ? height : piece.height) };
  return next.x === piece.x && next.y === piece.y && next.width === piece.width && next.height === piece.height
    ? piece
    : next;
}

/** How far a strip reaches out of the points of its run: half its pole, and nothing for one on none. */
export const stripExtent = (strip: UsbStripPlacement): number => (resolveStripWrap(strip)?.diameterMeters ?? 0) / 2;

/** A strip slid, whole, so its ends and corners are inside the room, and all of its pole; one longer than
 *  the room starts at its near wall. */
export function keepStripInside<T extends UsbStripPlacement>(strip: T, room: RoomBox): T {
  const points = stripPoints(strip);
  const out = stripExtent(strip);
  const shift = (values: number[], span: number) => {
    const lo = Math.min(...values) - out;
    const hi = Math.max(...values) + out;
    if (lo < 0 || hi - lo > span) return -lo;
    return hi > span ? span - hi : 0;
  };
  const dx = shift(points.map((p) => p.x), room.width);
  const dy = shift(points.map((p) => p.y), room.depth);
  if (dx === 0 && dy === 0) return strip;
  return translateStrip(strip, dx, dy);
}

interface Footprint {
  x: number;
  y: number;
  width: number;
  height: number;
  rotation?: number;
}

const GAP_M = 0.05;
const STEP_M = 0.1;

/**
 * The top-left for a new `w` × `h` piece nearest the room's middle where it covers nothing in
 * `around` and `fits` says it may stand, by the box it covers; `null` when
 * the room has no such place. A new plant used to land on the coffee table, over its lights.
 */
export function freeSpotFor(
  w: number,
  h: number,
  room: RoomBox,
  around: readonly Footprint[],
  fits: (box: { x0: number; x1: number; y0: number; y1: number }) => boolean = () => true,
): { x: number; y: number } | null {
  const boxes = around.map((p) => {
    const { hx, hy } = coveredHalf({ w: p.width, h: p.height, r: p.rotation ?? 0 });
    return { cx: p.x + p.width / 2, cy: p.y + p.height / 2, hx, hy };
  });
  const candidates: { x: number; y: number; d: number }[] = [];
  for (let x = 0; x + w <= room.width + 1e-9; x += STEP_M) {
    for (let y = 0; y + h <= room.depth + 1e-9; y += STEP_M) {
      const cx = x + w / 2;
      const cy = y + h / 2;
      candidates.push({ x, y, d: Math.hypot(cx - room.width / 2, cy - room.depth / 2) });
    }
  }
  candidates.sort((a, b) => a.d - b.d);
  for (const c of candidates) {
    const cx = c.x + w / 2;
    const cy = c.y + h / 2;
    const clear = boxes.every(
      (b) => Math.abs(cx - b.cx) >= w / 2 + b.hx + GAP_M || Math.abs(cy - b.cy) >= h / 2 + b.hy + GAP_M,
    );
    if (!clear) continue;
    if (!fits({ x0: c.x, x1: c.x + w, y0: c.y, y1: c.y + h })) continue;
    return { x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100 };
  }
  return null;
}

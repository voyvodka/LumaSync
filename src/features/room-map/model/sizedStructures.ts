// What a room is built with, after its width or depth was typed: each on the wall it is set in.
import { type LightStructure, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

import { type Body, boxAround, goingAlong, pieceAround, placeBox, pointBox, type Shift, type SizedWalls, TOUCH_M } from "./roomGroups";
import { anchorWallItem, WALL_KINDS } from "./roomStructures";

const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const mm = (v: number) => Math.round(v * 1000) / 1000;
type Point = { x: number; y: number };

interface Hung {
  index: number;
  edge: number;
  alongX: boolean;
  was: number;
  start: number;
  width: number;
}

/** Each wall item's new middle: its share along its wall, or off a corner by as much as it was. Two that lay
 *  clear of each other still do where the wall has room for both: a door drawn through a window is a hole
 *  through a hole. */
function alongWalls(stored: readonly unknown[], { before, to }: SizedWalls): Map<number, Point> {
  const span = (edge: number, alongX: boolean) => {
    const [a, b] = [to[edge]!, to[(edge + 1) % to.length]!];
    return alongX ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] as const : [Math.min(a.y, b.y), Math.max(a.y, b.y)] as const;
  };
  const hung: Hung[] = [];
  stored.forEach((entry, index) => {
    const { kind, x, y, width: stated } = (entry ?? {}) as Record<string, unknown>;
    if (!WALL_KINDS.has(kind) || !finite(x) || !finite(y) || !finite(stated) || stated <= 0) return;
    const on = anchorWallItem({ x, y, width: stated }, before);
    if (!on) return;
    const [lo, hi] = span(on.edge, on.alongX);
    const width = Math.min(stated, hi - lo);
    const free = hi - lo - width;
    const [was, after] = [on.centre - on.width / 2 - on.lo, on.hi - on.centre - on.width / 2];
    const off = was < TOUCH_M ? was : after < TOUCH_M ? free - after : (was / (was + after)) * free;
    hung.push({ index, edge: on.edge, alongX: on.alongX, was, start: lo + Math.min(Math.max(off, 0), free), width });
  });
  const middles = new Map<number, Point>();
  for (const edge of new Set(hung.map((h) => h.edge))) {
    const row = hung.filter((h) => h.edge === edge).sort((a, b) => a.was - b.was);
    const { alongX } = row[0]!;
    const [lo, hi] = span(edge, alongX);
    const clear = (a: Hung, b: Hung) => a.was + a.width <= b.was + 1e-6;
    row.forEach((h, i) => {
      h.start = Math.max(h.start, ...row.slice(0, i).filter((p) => clear(p, h)).map((p) => p.start + p.width));
    });
    for (let i = row.length - 1; i >= 0; i--) {
      const h = row[i]!;
      const end = Math.min(hi, ...row.slice(i + 1).filter((n) => clear(h, n)).map((n) => n.start));
      h.start = Math.max(lo, Math.min(h.start, end - h.width));
      const middle = mm(h.start + h.width / 2);
      middles.set(h.index, alongX ? { x: middle, y: to[edge]!.y } : { x: to[edge]!.x, y: middle });
    }
  }
  return middles;
}

/** A beam's ends each keep to their own wall, so one from wall to wall still is; a level one stays level. */
function beamMoved({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }, walls: SizedWalls): Record<string, number> {
  const whole = placeBox({ x0: Math.min(x1, x2), x1: Math.max(x1, x2), y0: Math.min(y1, y2), y1: Math.max(y1, y2) }, walls);
  const [a, b] = [placeBox(pointBox({ x: x1, y: y1 }), walls), placeBox(pointBox({ x: x2, y: y2 }), walls)];
  const [plumb, level] = [Math.abs(x1 - x2) < 0.01, Math.abs(y1 - y2) < 0.01];
  return { x1: mm(x1 + (plumb ? whole : a).x), x2: mm(x2 + (plumb ? whole : b).x), y1: mm(y1 + (level ? whole : a).y), y2: mm(y2 + (level ? whole : b).y) };
}

/** Every entry by the points it is stored under, a kind this build cannot draw too. */
export function sizedStructures(stored: unknown, walls: SizedWalls, bodies: readonly Body[], shifts: ReadonlyMap<string, Shift>): RoomMapConfig["structures"] {
  if (!Array.isArray(stored)) return undefined;
  const middles = alongWalls(stored, walls);
  const { widthMeters, depthMeters } = walls.after.dimensions;
  return stored.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const was = entry as Record<string, unknown>;
    const middle = middles.get(index);
    if (middle) return { ...was, ...middle };
    const next = { ...was };
    const { x, y, x1, y1, x2, y2, width, depth, rotation } = was;
    if (finite(x) && finite(y)) {
      const column = was.kind === STRUCTURE_KINDS.COLUMN && finite(width) && finite(depth);
      const box = column ? boxAround({ x: x - width / 2, y: y - depth / 2, width, height: depth, rotation: finite(rotation) ? rotation : 0 }) : pointBox({ x, y });
      const lamp = (was as Partial<LightStructure>).kind === STRUCTURE_KINDS.LIGHT ? pieceAround(bodies, { x, y }, 0) : null;
      // Over a piece it stays over it, whatever wall is near.
      const by = lamp ? shifts.get(lamp.id)! : goingAlong(box, null, walls);
      Object.assign(next, { x: Math.min(Math.max(mm(x + by.x), 0), widthMeters), y: Math.min(Math.max(mm(y + by.y), 0), depthMeters) });
    }
    if (finite(x1) && finite(y1) && finite(x2) && finite(y2)) Object.assign(next, beamMoved({ x1, y1, x2, y2 }, walls));
    return next;
  }) as RoomMapConfig["structures"];
}

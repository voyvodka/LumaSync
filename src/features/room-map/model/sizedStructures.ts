// What a room is built with, after its width or depth was typed: each on the wall it is set in.
import { type LightStructure, type RoomMapConfig, STRUCTURE_KINDS } from "@/shared/contracts/roomMap";

import { type Body, boxAround, goingAlong, pieceAround, placeBox, pointBox, type Shift, type SizedWalls, TOUCH_M } from "./roomGroups";
import { type Going, type Laid, laidOnWalls, onWalls, wallSpan } from "./wallRow";

type Outline = Pick<RoomMapConfig, "footprint" | "dimensions">;
const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const mm = (v: number) => Math.round(v * 1000) / 1000;

/** Each wall item's new place: its share along its wall, or off a corner by as much as it was. */
function alongWalls(stored: readonly unknown[], room: Outline, { before, to }: SizedWalls): Map<number, Laid> {
  // Which wall it was on is the room's own to say, where the new size loses the outline and `before` is its box.
  const own = onWalls(stored, room);
  const going = onWalls(stored, before).map(({ was, ...item }, i): Going => {
    const { stated } = item;
    const { lo, hi } = wallSpan(to, was.edge);
    const width = Math.min(stated, hi - lo);
    const free = hi - lo - width;
    const [low, high] = [was.centre - was.width / 2 - was.lo, was.hi - was.centre - was.width / 2];
    const off = low < TOUCH_M ? low : high < TOUCH_M ? free - high : (low / (low + high)) * free;
    return { ...item, was: own[i]!.was, edge: was.edge, centre: lo + Math.min(Math.max(off, 0), free) + width / 2 };
  });
  return laidOnWalls(going, to);
}

/** A beam's ends each keep to their own wall, so one from wall to wall still is; a level one stays level. */
function beamMoved({ x1, y1, x2, y2 }: { x1: number; y1: number; x2: number; y2: number }, walls: SizedWalls): Record<string, number> {
  const whole = placeBox({ x0: Math.min(x1, x2), x1: Math.max(x1, x2), y0: Math.min(y1, y2), y1: Math.max(y1, y2) }, walls);
  const [a, b] = [placeBox(pointBox({ x: x1, y: y1 }), walls), placeBox(pointBox({ x: x2, y: y2 }), walls)];
  const [plumb, level] = [Math.abs(x1 - x2) < 0.01, Math.abs(y1 - y2) < 0.01];
  return { x1: mm(x1 + (plumb ? whole : a).x), x2: mm(x2 + (plumb ? whole : b).x), y1: mm(y1 + (level ? whole : a).y), y2: mm(y2 + (level ? whole : b).y) };
}

/** Every entry by the points it is stored under, a kind this build cannot draw too. */
export function sizedStructures(stored: unknown, room: Outline, walls: SizedWalls, bodies: readonly Body[], shifts: ReadonlyMap<string, Shift>): RoomMapConfig["structures"] {
  if (!Array.isArray(stored)) return undefined;
  const laid = alongWalls(stored, room, walls);
  const { widthMeters, depthMeters } = walls.after.dimensions;
  return stored.map((entry: unknown, index) => {
    if (typeof entry !== "object" || entry === null) return entry;
    const was = entry as Record<string, unknown>;
    const spot = laid.get(index);
    if (spot) return { ...was, ...spot };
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

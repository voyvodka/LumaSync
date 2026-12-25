// A strip shaped by its squares in the 3D room: which square a press takes, and what the strip becomes as
// one is dragged across the level it stands at, or up and down. On the plan's metres, heights over the floor.
import { backlightOf } from "@/features/room-map/model/backlight";
import { stripPointStopped } from "@/features/room-map/model/innerStop";
import { insideRoom } from "@/features/room-map/model/roomFootprint";
import type { SnapGuide } from "@/features/room-map/model/snapGeometry";
import { addStripCorner } from "@/features/room-map/model/stripCorners";
import { ceilingOf, drawnStripPath, movePoint, pointsAt, withPointHeight } from "@/features/room-map/model/stripPath";
import { WALL_INSET_M } from "@/features/room-map/model/stripWall";
import { MAX_STRIP_CORNERS, type RoomCorner, type RoomMapConfig, resolveRoomFootprint, type StripPoint, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

type Room = Pick<RoomMapConfig, "footprint" | "dimensions">;

/** A square on one of the strip's points, 0 its start; or in the middle of leg `index`, where a corner can be drawn out. */
export interface StripGrip {
  kind: "point" | "leg";
  index: number;
  at: StripPoint;
}

export interface GripOnScreen {
  grip: StripGrip;
  x: number;
  y: number;
}

/** Squares this near on screen are one spot: a click there goes from one to the next. */
const SAME_SPOT_PX = 4;
/** Half a square as it is drawn: a press on one is the square's, whatever runs under it. */
const SQUARE_PX = 8;
/** This near its line a press is on the tape, well within what the strip is picked by. */
const TAPE_PX = 8;
/** Less of a leg than this between its squares is not worth aiming at. */
const FREE_PX = 16;
/** Two runs meet at a height or a place this close: rounding, not a lean. */
const LEVEL_M = 1e-3;

export function stripGrips(room: Room, strip: UsbStripPlacement): StripGrip[] {
  const points = drawnStripPath(room, strip);
  const legs = points.length - 2 >= MAX_STRIP_CORNERS ? [] : points.slice(1);
  return [
    ...legs.map((b, index): StripGrip => {
      const a = points[index]!;
      return { kind: "leg", index, at: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 } };
    }),
    ...points.map((at, index): StripGrip => ({ kind: "point", index, at })),
  ];
}

/** Whether a press is on the tape clear of its squares. Along the tape a square takes no more than a sixth
 *  of its leg, so a third of every leg is left to carry the strip by: on a shelf's boards, short on screen,
 *  the squares' whole reach took every press. */
function onBareTape(onScreen: readonly GripOnScreen[], { x, y }: { x: number; y: number }, reach: number): boolean {
  if (onScreen.some((g) => Math.max(Math.abs(g.x - x), Math.abs(g.y - y)) <= SQUARE_PX)) return false;
  const points = onScreen.filter((g) => g.grip.kind === "point");
  return points.some((a) => {
    const leg = a.grip.index;
    const b = points.find((g) => g.grip.index === leg + 1);
    const length = b ? Math.hypot(b.x - a.x, b.y - a.y) : 0;
    const taken = Math.min(reach, Math.max(SQUARE_PX, length / 6));
    if (!b || length - 2 * taken < FREE_PX) return false;
    const [ux, uy] = [(b.x - a.x) / length, (b.y - a.y) / length];
    const along = (x - a.x) * ux + (y - a.y) * uy;
    if (Math.abs((x - a.x) * uy - (y - a.y) * ux) > TAPE_PX || along <= taken || along >= length - taken) return false;
    const bends = onScreen.some((g) => g.grip.kind === "leg" && g.grip.index === leg);
    return !bends || Math.abs(along - length / 2) > taken;
  });
}

/**
 * The square a press within `reach` pixels takes: a point before the middle of a leg, the nearest one. Of
 * several on one spot the picked one, else the highest; `next` is the one a click goes on to.
 * None on the tape between them, which carries the whole strip.
 */
export function gripUnder(
  onScreen: readonly GripOnScreen[],
  pointer: { x: number; y: number },
  reach: number,
  strip: UsbStripPlacement,
  picked: number | null,
): { grip: StripGrip; next?: number } | null {
  if (onBareTape(onScreen, pointer, reach)) return null;
  const near = onScreen
    .map((g) => ({ ...g, d: Math.hypot(g.x - pointer.x, g.y - pointer.y) }))
    .filter((g) => g.d <= reach)
    .sort((a, b) => a.d - b.d);
  const point = near.find((g) => g.grip.kind === "point");
  if (!point) return near[0] ? { grip: near[0].grip } : null;
  const here = near.filter((g) => g.grip.kind === "point" && Math.hypot(g.x - point.x, g.y - point.y) <= SAME_SPOT_PX).map((g) => g.grip);
  if (here.length === 1) return { grip: point.grip };
  const order = pointsAt(strip, point.grip.index);
  const rank = (g: StripGrip) => (order.includes(g.index) ? order.indexOf(g.index) : order.length + g.index);
  here.sort((a, b) => b.at.z - a.at.z || rank(a) - rank(b));
  const held = here.findIndex((g) => g.index === picked);
  return held < 0 ? { grip: here[0]! } : { grip: here[held]!, next: here[(held + 1) % here.length]!.index };
}

/** The strip a drag of `grip` starts from, and the point it holds: from the middle of a leg, with a corner put there. */
export function gripped<T extends UsbStripPlacement>(strip: T, grip: StripGrip): { strip: T; point: number } | null {
  if (grip.kind === "point") return { strip, point: grip.index };
  const bent = addStripCorner(strip, grip.index);
  return bent && { strip: bent, point: grip.index + 1 };
}

interface Caught {
  at: number;
  by: number;
  /** The point it is level with, where it is not a wall. */
  with?: StripPoint;
}

const nearest = (value: number, reach: number, lines: readonly { at: number; with?: StripPoint }[]): Caught | null =>
  lines.reduce<Caught | null>((best, line) => {
    const by = Math.abs(line.at - value);
    // Of a wall and a point level with it, the one with a line to show.
    return by <= reach && (!best || by < best.by - 1e-6 || (by < best.by + 1e-6 && !best.with)) ? { ...line, by } : best;
  }, null);

const beside = (path: readonly StripPoint[], point: number) => [path[point - 1], path[point + 1]].filter((p): p is StripPoint => p !== undefined);

/** Where a tape stuck to each wall in front of `p` runs, by the axis across it. */
function wallLines(room: Room, p: RoomCorner, reach: number): { x: { at: number }[]; y: { at: number }[] } {
  const corners = resolveRoomFootprint(room);
  const lines = { x: [] as { at: number }[], y: [] as { at: number }[] };
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    const alongX = a.y === b.y;
    const [lo, hi, along, wall] = alongX ? [Math.min(a.x, b.x), Math.max(a.x, b.x), p.x, a.y] : [Math.min(a.y, b.y), Math.max(a.y, b.y), p.y, a.x];
    if (along < lo - reach || along > hi + reach) return;
    const [middle, off] = [(lo + hi) / 2, wall + WALL_INSET_M];
    const inward = insideRoom([alongX ? { x: middle, y: off } : { x: off, y: middle }], room) ? 1 : -1;
    lines[alongX ? "y" : "x"].push({ at: wall + inward * WALL_INSET_M });
  });
  return lines;
}

export interface PointMove {
  strip: UsbStripPlacement;
  at: StripPoint;
  /** Level with the point beside it: a line between them, at the height `at` has. */
  guides: SnapGuide[];
}

/**
 * The strip with its point at `to` on the plan, at the height `to.z` when it has been raised, else at the
 * one it has. Within `reach` metres it lands on a wall, or level or plumb with the points beside it; both at
 * once put it over or under one of them, so the run between goes straight up. `reach` 0 leaves it free.
 */
export function slidePoint(room: Room, from: UsbStripPlacement, point: number, to: RoomCorner & { z?: number }, reach: number): PointMove {
  const p = stripPointStopped(from, point, to, room);
  const neighbours = beside(drawnStripPath(room, from), point);
  const walls = reach > 0 ? wallLines(room, p, reach) : { x: [], y: [] };
  const catches = (axis: "x" | "y") => (reach > 0 ? nearest(p[axis], reach, [...walls[axis], ...neighbours.map((n) => ({ at: n[axis], with: n }))]) : null);
  let [x, y] = [catches("x"), catches("y")];
  const caught = { x: x?.at ?? p.x, y: y?.at ?? p.y };
  const at = stripPointStopped(from, point, caught, room);
  // Level with one beside it, but past a wall: it stays where the wall has it.
  if (Math.hypot(at.x - caught.x, at.y - caught.y) > 1e-3) [x, y] = [null, null];
  const moved = put(room, from, point, { ...(x || y ? at : p), z: to.z });
  const guides = ([[x, "x", "y"], [y, "y", "x"]] as const).flatMap(([caught, axis, along]): SnapGuide[] => {
    if (!caught?.with) return [];
    const [a, b] = [caught.with[along], moved.at[along]];
    return Math.abs(a - b) < LEVEL_M ? [] : [{ axis, position: caught.at, span: [Math.min(a, b), Math.max(a, b)] }];
  });
  return { ...moved, guides };
}

/** The strip with its point raised or lowered to `at.z`, from the floor to just under the ceiling. Within
 *  `reach` metres it stops at the height of a point beside it, or at the floor. */
export function raisePoint(room: Room, from: UsbStripPlacement, point: number, at: StripPoint, reach: number): PointMove {
  const neighbours = beside(drawnStripPath(room, from), point);
  const top = ceilingOf(room);
  const z = clamp(at.z, 0, top);
  const caught = reach > 0 ? nearest(z, reach, [{ at: 0 }, { at: top }, ...neighbours.map((n) => ({ at: n.z, with: n }))]) : null;
  const moved = put(room, from, point, { ...at, z: caught?.at ?? z });
  const { x, y } = moved.at;
  const other = caught?.with;
  if (!other) return { ...moved, guides: [] };
  const [dx, dy] = [Math.abs(other.x - x), Math.abs(other.y - y)];
  // A guide runs along the walls, so a run across the room at a slant shows none.
  const guides: SnapGuide[] =
    dy < LEVEL_M && dx > LEVEL_M
      ? [{ axis: "y", position: y, span: [Math.min(x, other.x), Math.max(x, other.x)] }]
      : dx < LEVEL_M && dy > LEVEL_M
        ? [{ axis: "x", position: x, span: [Math.min(y, other.y), Math.max(y, other.y)] }]
        : [];
  return { ...moved, guides };
}

const mm = (v: number) => Math.round(v * 1000) / 1000;

function put(room: Room, from: UsbStripPlacement, point: number, to: RoomCorner & { z?: number }): { strip: UsbStripPlacement; at: StripPoint } {
  const placed = movePoint(room, from, point, to);
  const strip = to.z === undefined ? placed : withPointHeight(room, placed, point, mm(to.z));
  return { strip, at: drawnStripPath(room, strip)[point]! };
}

/** Whether two shapes are drawn as one: a point brought back to where it was is no edit. */
export function sameRun(room: Room, a: UsbStripPlacement, b: UsbStripPlacement): boolean {
  const [p, q] = [drawnStripPath(room, a), drawnStripPath(room, b)];
  return p.length === q.length && p.every((at, i) => (["x", "y", "z"] as const).every((k) => Math.abs(at[k] - q[i]![k]) < LEVEL_M / 2));
}

/** The one strip `next` draws in another way than `built`, which can be drawn alone in the room as it stands;
 *  none when the screen's light is in it, whose shape and glow are the screen's. */
export function redrawnStrip(built: RoomMapConfig, next: RoomMapConfig): UsbStripPlacement | null {
  const keys = new Set([...Object.keys(built), ...Object.keys(next)] as (keyof RoomMapConfig)[]);
  if ([...keys].some((key) => key !== "usbStrips" && built[key] !== next[key]) || built.usbStrips.length !== next.usbStrips.length) return null;
  const changed = next.usbStrips.filter((strip, i) => strip !== built.usbStrips[i]);
  const [strip] = changed;
  if (!strip || changed.length !== 1 || built.usbStrips[next.usbStrips.indexOf(strip)]!.stripId !== strip.stripId) return null;
  const [was, is] = [backlightOf(built)?.strip.stripId, backlightOf(next)?.strip.stripId];
  return was === is && is !== strip.stripId ? strip : null;
}

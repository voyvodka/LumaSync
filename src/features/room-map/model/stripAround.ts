// One press for a strip near a door, a desk or a bookshelf: its points laid from the piece's own size. Each
// can be moved afterwards like any other.
import { deskBow, type DeskPlan, deskPlan, INNER_CORNER } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, DESK_TOP, DESK_TOP_THICK, type FurnitureModel, modelTop, onAnyPiece } from "@/features/room-view/model/furnitureModel";
import { shelfBoards } from "@/features/room-view/model/shelfPlan";
import {
  type FurniturePlacement,
  MAX_STRIP_CORNERS,
  resolveDeskStyle,
  resolveFurnitureTop,
  resolveRoomFootprint,
  resolveStripWrap,
  type RoomCorner,
  type RoomMapConfig,
  STRUCTURE_KINDS,
  type StripPoint,
  stripPoints,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { clamp } from "@/shared/lib/math";

import { backlightOf } from "./backlight";
import { insideRoom } from "./roomFootprint";
import { anchorWallItem, DOOR_CASING_M } from "./roomStructures";
import { ceilingOf, drawnStripPath, withHeights } from "./stripPath";
import { WALL_INSET_M } from "./stripWall";

export type AroundKind = "door" | "desk" | "shelf";

/** How near a strip has to come for the offer. */
const NEAR_M = 0.4;
/** Between the frame of a door and the tape beside it. */
const BESIDE_FRAME = 0.015;
/** How far out of a desk's edge its tape is laid: a run across the hollow of a curved front leaves it by up
 *  to 7 mm. */
const OFF_DESK = 0.01;
/** In front of a shelf's boards, and in from its sides. */
const OFF_SHELF = 0.015;
const IN_SHELF = 0.02;
/** A strip along this many boards has all the corners it may. */
const MOST_BOARDS = MAX_STRIP_CORNERS / 2 + 1;
/** A strip and a piece this alike lie as one. */
const SAME_M = 0.005;
const SAMPLE_M = 0.05;
/** A strip this near an edge all its length is laid along it. */
const LAID_M = 0.05;

type Local = readonly [x: number, y: number];

const mm = (v: number) => Math.round(v * 1000) / 1000;

function placed(item: FurniturePlacement, [x, y]: Local, z: number): StripPoint {
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  const [c, s] = [Math.cos(a), Math.sin(a)];
  return { x: mm(item.x + item.width / 2 + x * c - y * s), y: mm(item.y + item.height / 2 + x * s + y * c), z: mm(z) };
}

/** Whether a run goes through any of the furniture. */
type Taken = (a: StripPoint, b: StripPoint) => boolean;

/** The furniture but `own`, which the run is laid along: flush beside it, a cabinet swallowed the tape. */
function takenBy(config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>, own?: FurniturePlacement): Taken {
  const inside = onAnyPiece({ ...config, furniture: config.furniture.filter((item) => item !== own) }, models, 0);
  return (a, b) => {
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z) / SAMPLE_M));
    return Array.from({ length: steps + 1 }, (_, i) => i / steps).some((k) => inside({ x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, z: a.z + (b.z - a.z) * k }));
  };
}

/** Up one side of the door, over it and down the other. At a corner of the room, or with a piece close
 *  beside it, the side is on its frame; none with a piece over the frame too. */
function doorPath(door: { x: number; y: number; width: number; heightMeters: number }, config: RoomMapConfig, taken: Taken): StripPoint[] | null {
  const wall = anchorWallItem(door, config);
  if (!wall) return null;
  const line = mm(wall.at + wall.inward * WALL_INSET_M);
  const top = Math.min(mm(door.heightMeters + DOOR_CASING_M + BESIDE_FRAME), ceilingOf(config));
  const at = (along: number, z: number): StripPoint => (wall.alongX ? { x: along, y: line, z } : { x: line, y: along, z });
  const upright = (side: 1 | -1) =>
    [DOOR_CASING_M + BESIDE_FRAME, DOOR_CASING_M / 2]
      .map((out) => mm(clamp(wall.centre + side * (wall.width / 2 + out), wall.lo + WALL_INSET_M, wall.hi - WALL_INSET_M)))
      .find((along) => !taken(at(along, 0), at(along, top)));
  const [from, to] = [upright(-1), upright(1)];
  return from === undefined || to === undefined ? null : [at(from, 0), at(from, top), at(to, top), at(to, 0)];
}

/** The front of a desk from its left end to its right, `OFF_DESK` out of it. */
function deskFrontLine(width: number, depth: number, { shape, runD, wing, wingW }: DeskPlan): Local[] {
  const [hw, hd] = [width / 2, depth / 2];
  const out = OFF_DESK;
  const run = runD - hd + out;
  const [left, right] = [-hw - out, hw + out];
  if (shape === "curved") {
    const bow = (t: number) => deskBow(depth) * (0.5 + 0.5 * Math.cos(Math.PI * t)) ** 0.8;
    return [[left, run], ...[-1, -0.5, 0, 0.5, 1].map((t): Local => [t * hw * 0.82, run - bow(t)]), [right, run]];
  }
  if (wing === 0) return [[left, run], [right, run]];
  // Round the hollow between the wing and the run, which the top fills with a curve.
  const inner = hw - wingW - out;
  const [radius, bend] = [INNER_CORNER - out, (INNER_CORNER - out) * Math.SQRT1_2];
  const [cx, cy] = [inner - radius, run + radius];
  const front: Local[] = [[left, run], [cx, run], [cx + bend, cy - bend], [inner, cy], [inner, hd + out], [right, hd + out]];
  return wing > 0 ? front : front.map(([x, y]): Local => [-x, y]).reverse();
}

/** Along the desk's front and back by its sides, a side with a wall or another piece against it left out. */
function deskPath(item: FurniturePlacement, config: RoomMapConfig, taken: Taken): StripPoint[] {
  const { width, height: depth } = item;
  const z = (resolveFurnitureTop(item) ?? DESK_TOP) - DESK_TOP_THICK / 2;
  const front = deskFrontLine(width, depth, deskPlan(width, depth, resolveDeskStyle(item)?.shape));
  const at = (p: Local) => placed(item, p, z);
  const back = WALL_INSET_M - depth / 2;
  const side = ([x, y]: Local): { corner: StripPoint; end: StripPoint[] } => {
    const [end, corner] = [at([x, back]), at([x, y])];
    if (insideRoom([end, corner], config) && !taken(end, corner)) return { corner, end: [end] };
    return { corner: at([Math.sign(x) * (width / 2 - WALL_INSET_M), y]), end: [] };
  };
  const [left, right] = [side(front[0]!), side(front[front.length - 1]!)];
  return [...left.end, left.corner, ...front.slice(1, -1).map(at), right.corner, ...right.end];
}

/** To and fro along the boards, up a side between two of them. */
function shelfPath(item: FurniturePlacement, top: number, flip: boolean): StripPoint[] {
  const x = (flip ? -1 : 1) * Math.max(item.width / 2 - IN_SHELF, 0);
  // A shelf's front is the side its plan calls the back.
  const y = -item.height / 2 - OFF_SHELF;
  return shelfBoards(top)
    .slice(0, MOST_BOARDS)
    .flatMap((z, i) => (i % 2 === 0 ? [-x, x] : [x, -x]).map((at) => placed(item, [at, y], z)));
}

function laid<T extends UsbStripPlacement>(strip: T, points: readonly StripPoint[]): T {
  const [start, end] = [points[0]!, points[points.length - 1]!];
  const corners = points.slice(1, -1).map(({ x, y }) => ({ x, y }));
  const level = { ...strip, startX: start.x, startY: start.y, endX: end.x, endY: end.y, corners: corners.length > 0 ? corners : null };
  return withHeights(level, points.map((p) => p.z));
}

const apart = (p: RoomCorner, a: RoomCorner, b: RoomCorner): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const length = dx * dx + dy * dy;
  const k = length > 0 ? clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / length, 0, 1) : 0;
  return Math.hypot(p.x - a.x - dx * k, p.y - a.y - dy * k);
};

const inBox = (item: FurniturePlacement, p: RoomCorner): boolean => {
  const [dx, dy] = [p.x - item.x - item.width / 2, p.y - item.y - item.height / 2];
  const a = ((item.rotation ?? 0) * Math.PI) / 180;
  return Math.abs(dx * Math.cos(a) + dy * Math.sin(a)) <= item.width / 2 && Math.abs(dy * Math.cos(a) - dx * Math.sin(a)) <= item.height / 2;
};

/** The strip's run on the plan, a point every `SAMPLE_M`. */
function samplesOf(strip: UsbStripPlacement): RoomCorner[] {
  const points = stripPoints(strip);
  return points.slice(1).flatMap((b, i) => {
    const a = points[i]!;
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / SAMPLE_M));
    return Array.from({ length: steps + 1 }, (_, k) => ({ x: a.x + ((b.x - a.x) * k) / steps, y: a.y + ((b.y - a.y) * k) / steps }));
  });
}

const fromRun = (p: RoomCorner, run: readonly RoomCorner[]): number => Math.min(...run.slice(1).map((b, i) => apart(p, run[i]!, b)));

/** How far the strip lies from the run on the plan: at its nearest, none over the piece itself, and over its
 *  whole length. */
function awayFrom(strip: UsbStripPlacement, run: readonly RoomCorner[], item?: FurniturePlacement): { least: number; mean: number } {
  const samples = samplesOf(strip);
  const distances = samples.map((p) => fromRun(p, run));
  return { least: item && samples.some((p) => inBox(item, p)) ? 0 : Math.min(...distances), mean: distances.reduce((sum, d) => sum + d, 0) / distances.length };
}

/** The same shape, wherever each lies and however high. */
const sameShape = (a: readonly StripPoint[], b: readonly StripPoint[]) =>
  alike(a.map((p) => ({ x: p.x - a[0]!.x, y: p.y - a[0]!.y, z: p.z - a[0]!.z })), b.map((p) => ({ x: p.x - b[0]!.x, y: p.y - b[0]!.y, z: p.z - b[0]!.z })));
const alike = (a: readonly StripPoint[], b: readonly StripPoint[]) => a.length === b.length && a.every((p, i) => Math.hypot(p.x - b[i]!.x, p.y - b[i]!.y, p.z - b[i]!.z) <= SAME_M);

/**
 * The one door, desk or bookshelf a strip lies nearest, and the strip laid round it, along its edge or in
 * front of it, from the end its start is nearer. None out of reach, none where it is laid so already, and
 * none a piece leaves no room in the room for; none for one round a pole. `fromOther`: it has the shape of the run
 * round another piece, so it was laid there and carried here whole.
 */
export function stripAround<T extends UsbStripPlacement>(strip: T, config: RoomMapConfig): { kind: AroundKind; strip: T; fromOther: boolean } | null {
  if (resolveStripWrap(strip)) return null;
  const models = classifyFurniture(config);
  /** Each run with the one from its other end. */
  const runs: { kind: AroundKind; ways: [StripPoint[], StripPoint[]]; item?: FurniturePlacement }[] = [];
  for (const s of resolveRoomStructures(config)) {
    const path = s.kind === STRUCTURE_KINDS.DOOR ? doorPath(s, config, takenBy(config, models)) : null;
    if (path) runs.push({ kind: "door", ways: [path, [...path].reverse()] });
  }
  for (const item of config.furniture) {
    const model = models.get(item.id);
    if (model?.kind === "desk") {
      const path = deskPath(item, config, takenBy(config, models, item));
      runs.push({ kind: "desk", ways: [path, [...path].reverse()], item });
    }
    if (model?.kind === "bookshelf") {
      const top = baseOf(model) + (resolveFurnitureTop(item) ?? modelTop(model));
      runs.push({ kind: "shelf", ways: [shelfPath(item, top, false), shelfPath(item, top, true)], item });
    }
  }
  const now = drawnStripPath(config, strip);
  let best: ((typeof runs)[number] & { mean: number }) | null = null;
  for (const run of runs) {
    if (!insideRoom(run.ways[0], config)) continue;
    const { least, mean } = awayFrom(strip, run.ways[0], run.item);
    if (least <= NEAR_M && (!best || mean < best.mean)) best = { ...run, mean };
  }
  if (!best || best.ways.some((way) => alike(way, now))) return null;
  const here = best;
  const fromOther = runs.some((run) => run.ways[0] !== here.ways[0] && run.ways.some((way) => sameShape(way, now)));
  const from = (way: StripPoint[]) => Math.hypot(way[0]!.x - now[0]!.x, way[0]!.y - now[0]!.y, way[0]!.z - now[0]!.z);
  const [one, other] = best.ways;
  return { kind: best.kind, strip: laid(strip, from(other) < from(one) - SAME_M ? other : one), fromOther };
}

/** All round a desk's top, by its sides and back too. */
function deskEdge(item: FurniturePlacement): RoomCorner[] {
  const [hw, hd] = [item.width / 2, item.height / 2];
  const front = deskFrontLine(item.width, item.height, deskPlan(item.width, item.height, resolveDeskStyle(item)?.shape));
  return [...front, [hw, -hd] as const, [-hw, -hd] as const, front[0]!].map((p) => placed(item, p, 0));
}

/**
 * The desk a strip is laid along, round it or by one edge, and so goes with: near the edge all its length, and no
 * higher than the top. None for one that has another place to keep: the screen's light, one round a pole or along a
 * wall of the room, and one that lies along two desks.
 */
export function deskLaidAlong(strip: UsbStripPlacement, config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): FurniturePlacement | null {
  if (resolveStripWrap(strip) || backlightOf(config)?.strip === strip) return null;
  const samples = samplesOf(strip);
  const along = (run: readonly RoomCorner[]) => samples.every((p) => fromRun(p, run) <= LAID_M);
  const corners = resolveRoomFootprint(config);
  if (along([...corners, corners[0]!])) return null;
  const high = Math.max(...drawnStripPath(config, strip).map((p) => p.z));
  const desks = config.furniture.filter((item) => models.get(item.id)?.kind === "desk" && high <= (resolveFurnitureTop(item) ?? DESK_TOP) + LAID_M && along(deskEdge(item)));
  return desks.length === 1 ? desks[0]! : null;
}

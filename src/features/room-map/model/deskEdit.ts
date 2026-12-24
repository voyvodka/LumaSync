// What an edit of a desk takes along: the place a corner's wing needs beside the sitter, the desk it is joined
// with, what stands on a part that goes, and the monitor on a top that is raised.
import { coveredPieces, coveredRects, DESK_MIN, DESK_START, deskPlan, type Side, wingSide, wingWidth } from "@/features/room-view/model/deskPlan";
import { classifyFurniture, DESK_TOP, monitorOnDesk } from "@/features/room-view/model/furnitureModel";
import {
  DESK_SHAPES,
  type DeskShape,
  FURNITURE_VARIANTS,
  type FurniturePlacement,
  resolveDeskStyle,
  resolveFurnitureTop,
  resolveFurnitureType,
  resolveFurnitureVariant,
  resolveRoomFootprint,
  ROOM_FOOTPRINT_MIN_WALL_M,
  type RoomMapConfig,
  STRUCTURE_KINDS,
} from "@/shared/contracts/roomMap";
import { clamp, roundTo } from "@/shared/lib/math";

import { tvEdited } from "./backlight";
import { fromBack, isExtra, withoutWing } from "./furnitureKinds";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { lightHeightMetres, SITTING_METRES } from "./lightSeat";
import { furnitureObjectId } from "./objectId";
import { coveredHalf, keepEditedInside, roomBoxOf } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";

/** Left free to each side of the screen's middle, for the knees and the arms of who sits there. */
const KNEES = 0.35;
/** Between a chair and the wing beside it, and a wing and what stands in front of it. */
const CLEAR = 0.02;
/** A chair is at the desk with its back edge this near the run's front. */
const CHAIR_REACH = 0.6;
/** Two desks this near, this level at the back and this alike in height are one L already, where the second is no
 *  wider than one can be. */
const JOINT = { gap: 0.08, back: 0.1, height: 0.03, widest: 0.85 } as const;
/** A place is looked for in strides no wall is short enough to hide between, then in centimetres. */
const STRIDES = [ROOM_FOOTPRINT_MIN_WALL_M - 0.01, 0.01] as const;
/** Short of a wall by this, a rounded sum does not read as past it. */
const IN = 1e-6;
const WING_FURTHEST = 2;

const mm = (v: number) => roundTo(v, 3);
const topOf = (desk: FurniturePlacement) => resolveFurnitureTop(desk) ?? DESK_TOP;

interface Box {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
}

/** What `f` covers in the desk's own frame: x across from its middle, y from its middle to the sitter. */
function boxIn(desk: FurniturePlacement, f: FurniturePlacement): Box {
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const [dx, dy] = [f.x + f.width / 2 - desk.x - desk.width / 2, f.y + f.height / 2 - desk.y - desk.height / 2];
  const [x, y] = [dx * Math.cos(a) + dy * Math.sin(a), -dx * Math.sin(a) + dy * Math.cos(a)];
  const { hx, hy } = coveredHalf({ w: f.width, h: f.height, r: (f.rotation ?? 0) - (desk.rotation ?? 0) });
  return { x0: x - hx, x1: x + hx, y0: y - hy, y1: y + hy };
}

/** A desk turned about under the screen, put as its sitter has it: the screen faces the room whichever way the
 *  desk is turned, and a wing or a curve at the wall was on nobody's side. */
function facingSitter(config: RoomMapConfig, desk: FurniturePlacement): FurniturePlacement {
  const turned = Math.cos(((desk.rotation ?? 0) * Math.PI) / 180) < -0.99;
  const model = turned ? classifyFurniture(config).get(desk.id) : undefined;
  return model?.kind === "desk" && model.screenX !== null ? { ...desk, rotation: undefined } : desk;
}

/** The desk pushed against this one where its wing would go, which the wing takes in: a corner built from two
 *  desks becomes one. Not a locked one, nor one with a shape or a height of its own, nor one too wide for a wing. */
export function joinedDesk(config: RoomMapConfig, item: FurniturePlacement, shape: DeskShape): FurniturePlacement | null {
  const side = wingSide(shape);
  if (side === 0) return null;
  const desk = facingSitter(config, item);
  const models = classifyFurniture(config);
  const joined = config.furniture.find((f) => {
    const model = models.get(f.id);
    if (f.id === desk.id || f.locked || model?.kind !== "desk" || model.screenX !== null) return false;
    if ((resolveDeskStyle(f)?.shape ?? DESK_SHAPES.STRAIGHT) !== DESK_SHAPES.STRAIGHT || Math.abs(topOf(f) - topOf(desk)) >= JOINT.height) return false;
    const box = boxIn(desk, f);
    const gap = side < 0 ? -desk.width / 2 - box.x1 : box.x0 - desk.width / 2;
    if (box.x1 - box.x0 > JOINT.widest) return false;
    return Math.abs(gap) <= JOINT.gap && Math.abs(box.y0 + desk.height / 2) <= JOINT.back && box.y1 > desk.height / 2 + JOINT.back;
  });
  return joined ?? null;
}

/** What a wing stops at, in the desk's own frame: every piece on the floor and every column, a rug, what stands
 *  beneath a desk and the chairs at this one aside. */
function standingRound(config: RoomMapConfig, desk: FurniturePlacement, passed: ReadonlySet<string>): Box[] {
  const pieces = config.furniture
    .filter((f) => f.id !== desk.id && !passed.has(f.id) && resolveFurnitureType(f.type) !== "rug" && !isExtra(resolveFurnitureVariant(f)))
    .flatMap(coveredPieces);
  const columns = (config.structures ?? [])
    .filter((s) => s.kind === STRUCTURE_KINDS.COLUMN)
    .map((s): FurniturePlacement => ({ id: s.id, type: "other", x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation }));
  return [...pieces, ...columns].map((f) => boxIn(desk, f));
}

/** Whether a stretch of the desk's own frame, a level or an upright line, is all inside the room. */
function lineInRoom(config: RoomMapConfig, desk: FurniturePlacement): (x0: number, y0: number, x1: number, y1: number) => boolean {
  const outline = resolveRoomFootprint(config);
  const { widthMeters, depthMeters } = config.dimensions;
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const [cx, cy] = [desk.x + desk.width / 2, desk.y + desk.height / 2];
  return (x0, y0, x1, y1) => {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / ROOM_FOOTPRINT_MIN_WALL_M));
    for (let i = 0; i <= steps; i++) {
      const [x, y] = [x0 + ((x1 - x0) * i) / steps, y0 + ((y1 - y0) * i) / steps];
      const [px, py] = [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)];
      if (px < -1e-6 || py < -1e-6 || px > widthMeters + 1e-6 || py > depthMeters + 1e-6 || outsideOutline(px, py, outline)) return false;
    }
    return true;
  };
}

/** As far from `from` toward `to` as every place on the way is `clear`. */
function goOut(from: number, to: number, clear: (at: number) => boolean): number {
  let at = from;
  for (const stride of STRIDES) {
    while (at < to - 1e-6) {
      const next = Math.min(at + stride, to);
      if (!clear(next)) break;
      at = next;
    }
  }
  return at;
}

/** How far two boxes lie over each other, the shallower way; negative apart. */
const overlap = (a: Box, b: Box) => Math.min(a.x1 - b.x0, b.x1 - a.x0, a.y1 - b.y0, b.y1 - a.y0);

/** `run`, a desk with no wing, given one. A wing goes on outward, clear of who sits at the screen and no further
 *  than the room and what stands there leave; the desk's other end stays. `about` begins with both ends where
 *  the same desk mirrored about its sitter has them. Null where the room has no place for one. */
function withWing(config: RoomMapConfig, run: FurniturePlacement, shape: DeskShape, wanted: number, about: boolean, joined: FurniturePlacement | null): ReturnType<typeof fromBack> | null {
  const side = wingSide(shape) as Side;
  const model = classifyFurniture(config).get(run.id);
  const [hw, hd] = [run.width / 2, run.height / 2];
  const front = Math.min(hd, 0.7 - hd);
  const chairs = config.furniture
    .filter((f) => resolveFurnitureType(f.type) === "chair")
    .map((f) => ({ id: f.id, box: boxIn(run, f) }))
    .filter(({ box: b }) => Math.abs(b.x0 + b.x1) / 2 < hw && b.y0 < front + CHAIR_REACH && b.y1 > front - 0.2);
  const chair = chairs[0]?.box;
  const middle = (model?.kind === "desk" ? model.screenX : null) ?? (chair ? (chair.x0 + chair.x1) / 2 : 0);
  const round = standingRound(config, run, new Set([...chairs.map((c) => c.id), ...(joined ? [joined.id] : [])]));
  const inRoom = lineInRoom(config, run);
  const [leastW, leastD] = DESK_MIN[shape];

  /** Where the end on `way` can go to, what stands up to `depth` from the back being in its way. */
  const furthest = (way: Side, depth: number) => {
    const beside = round.filter((b) => b.y0 < depth - hd - 1e-6 && b.y1 > 1e-6 - hd && (way > 0 ? b.x0 >= hw - CLEAR : b.x1 <= CLEAR - hw));
    const piece = Math.min(...beside.map((b) => (way > 0 ? b.x0 : -b.x1)), hw + WING_FURTHEST);
    return goOut(hw, Math.max(piece, hw), (at) => inRoom(way * (at - IN), 0.01 - hd, way * (at - IN), hd - 0.01));
  };

  /** Beside what stands within `reach` of the back; anything further from it is stopped at on the way there. */
  const within = (reach: number) => {
    const [most, mostOther] = [furthest(side, reach), furthest(side === 1 ? -1 : 1, run.height)];
    let [end, other] = about ? [hw + 2 * side * middle, hw - 2 * side * middle] : [hw, hw];
    if (joined) {
      const box = boxIn(run, joined);
      end = side < 0 ? -box.x0 : box.x1;
    } else {
      const besideChair = chair ? (side > 0 ? chair.x1 : -chair.x0) + CLEAR : Number.NEGATIVE_INFINITY;
      const inner = Math.max(side * middle + KNEES, besideChair);
      // The wing is a share of the whole, which it makes wider: a few rounds settle it.
      const least = end;
      for (let i = 0; i < 8; i++) end = Math.max(least, inner + wingWidth(end + other));
    }
    [end, other] = [Math.min(end, most), Math.min(other, mostOther)];
    // What the least width still wants: at the wing's end, else at the other.
    end += clamp(DESK_START[shape][0] - end - other, 0, Math.max(most - end, 0));
    other += clamp(DESK_START[shape][0] - end - other, 0, Math.max(mostOther - other, 0));
    const width = end + other;
    if (width < leastW - 1e-6) return null;

    const [from, to] = side < 0 ? [-end, wingWidth(width) - end] : [end - wingWidth(width), end];
    const before = round.filter((b) => b.x0 < to - 1e-6 && b.x1 > from + 1e-6 && b.y0 >= hd - CLEAR);
    const free = Math.min(wanted, ...before.map((b) => b.y0 + hd - CLEAR));
    const depth = goOut(run.height, free, (at) => inRoom(from + 0.01, at - IN - hd, to - 0.01, at - IN - hd));
    if (depth < leastD - 1e-6) return null;

    const { runD, wingW } = deskPlan(width, depth, shape);
    const made: Box[] = [
      { x0: side < 0 ? -end : -other, x1: side < 0 ? other : end, y0: -hd, y1: runD - hd },
      { x0: side < 0 ? -end : end - wingW, x1: side < 0 ? wingW - end : end, y0: runD - hd, y1: depth - hd },
    ];
    const was: Box = { x0: -hw, x1: hw, y0: -hd, y1: hd };
    if (round.some((b) => overlap(b, was) <= CLEAR && made.some((part) => overlap(b, part) > CLEAR + 1e-6))) return null;
    return fromBack(run, (side * (end - other)) / 2, width, depth);
  };
  return within(wanted) ?? within(leastD);
}

/** Whether the plan point is over the desk's top. */
function pointOn(desk: FurniturePlacement, x: number, y: number): boolean {
  const at = boxIn(desk, { id: "", type: "other", x, y, width: 0, height: 0 });
  return coveredRects(desk).some((r) => Math.abs(at.x0 - r.x) <= r.hw + 1e-6 && Math.abs(at.y0 - r.y) <= r.hd + 1e-6);
}

/** What stood on any of `tops` and has nothing of `desk` under it, slid onto the nearest of it: it fell to the
 *  floor there, or hung in the air. */
function slidOnto(config: RoomMapConfig, desk: FurniturePlacement, tops: readonly FurniturePlacement[]): FurniturePlacement[] {
  const models = classifyFurniture(config);
  const on = new Set(tops.map((f) => furnitureObjectId(f.id)));
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  return config.furniture.flatMap((f) => {
    const model = models.get(f.id);
    if (f.locked || !model || !("on" in model) || model.on === null || !on.has(model.on)) return [];
    if (pointOn(desk, f.x + f.width / 2, f.y + f.height / 2)) return [];
    const box = boxIn(desk, f);
    const [x, y, hx, hy] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, (box.x1 - box.x0) / 2, (box.y1 - box.y0) / 2];
    const [dx, dy] = coveredRects(desk)
      .map((r) => [clamp(x, r.x - Math.max(r.hw - hx, 0), r.x + Math.max(r.hw - hx, 0)) - x, clamp(y, r.y - Math.max(r.hd - hy, 0), r.y + Math.max(r.hd - hy, 0)) - y] as const)
      .reduce((best, by) => (Math.hypot(...by) < Math.hypot(...best) ? by : best));
    return [{ ...f, x: mm(f.x + dx * Math.cos(a) - dy * Math.sin(a)), y: mm(f.y + dx * Math.sin(a) + dy * Math.cos(a)) }];
  });
}

/** Whether a Hue light stands on `top` where `desk` has nothing. A light is put where the real one is, so it is
 *  not slid along as a speaker is. */
function strandsLight(config: RoomMapConfig, top: FurniturePlacement, desk: FurniturePlacement): boolean {
  return config.hueChannels.some((channel) => {
    const { widthMeters, depthMeters } = config.dimensions;
    const { x, y } = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
    const above = lightHeightMetres(channel, config) - topOf(top);
    return above > -SITTING_METRES && above <= SITTING_METRES && pointOn(top, x, y) && !pointOn(desk, x, y);
  });
}

export interface Reshaped {
  patch: Partial<FurniturePlacement>;
  /** The desk it takes in, gone from the room with it. */
  joined: FurniturePlacement | null;
  /** What stood where neither has a top any more, on the part that is left. */
  moved: FurniturePlacement[];
}

/** A desk with another top, its back edge where it was; null for a corner the room has no place for. */
export function reshapeDesk(config: RoomMapConfig, item: FurniturePlacement, shape: DeskShape): Reshaped | null {
  const straight = shape === DESK_SHAPES.STRAIGHT;
  const desk = straight ? item : facingSitter(config, item);
  const said: Partial<FurniturePlacement> = {
    variant: FURNITURE_VARIANTS.DESK,
    deskShape: straight ? undefined : shape,
    ...(desk === item ? {} : { rotation: undefined }),
  };
  const run = { ...desk, ...withoutWing(desk) };
  const made = (box: ReturnType<typeof fromBack>, joined: FurniturePlacement | null): Reshaped => {
    const { x, y, width, height } = keepEditedInside(desk, { ...desk, ...box }, roomBoxOf(config));
    const patch = { ...said, x: mm(x), y: mm(y), width: mm(width), height: mm(height) };
    return { patch, joined, moved: slidOnto(config, { ...item, ...patch }, joined ? [item, joined] : [item]) };
  };
  const [leastW, leastD] = DESK_START[shape];
  const side = wingSide(shape);
  if (side === 0) return made(fromBack(run, 0, Math.max(run.width, leastW), Math.max(run.height, leastD)), null);

  // The same desk the other way round is about who sits at it.
  const about = wingSide(resolveDeskStyle(desk)?.shape ?? DESK_SHAPES.STRAIGHT) === -side;
  const wanted = Math.max(desk.height, leastD);
  const joined = joinedDesk(config, { ...run, deskShape: undefined }, shape);
  if (joined) {
    // As far into the room as the two came, or it is not taken in.
    const reach = boxIn(run, joined).y1 + run.height / 2;
    const box = withWing(config, run, shape, Math.max(wanted, reach), about, joined);
    const one = box && box.height >= reach - JOINT.back ? made(box, joined) : null;
    if (one && !strandsLight(config, joined, { ...item, ...one.patch })) return one;
  }
  const box = withWing(config, run, shape, wanted, about, null);
  return box && made(box, null);
}

/** The room with one piece changed. A desk raised takes along the monitor on it, whose height is stored from the
 *  floor and stayed there until the top reached it; a locked one stays, as it does when the desk is carried. */
export function furnitureEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>): Partial<RoomMapConfig> {
  const before = config.furniture.find((f) => f.id === id);
  if (!before) return {};
  const after = { ...before, ...patch };
  const furniture = config.furniture.map((f) => (f === before ? keepEditedInside(f, after, roomBoxOf(config)) : f));
  const tv = config.tvAnchor;
  const held = "topMeters" in patch && tv?.mountHeightMeters != null && !tv.locked ? monitorOnDesk(config) : null;
  if (!held || held.desk.id !== id) return { furniture };
  // Named with no rise too, for a drag that comes back to where it began.
  const rise = topOf(after) - topOf(before);
  const mount = tv!.mountHeightMeters!;
  const mountHeightMeters = Math.abs(rise) < 1e-6 ? mount : mm(clamp(Math.max(mount, held.lowest) + rise, 0, config.dimensions.heightMeters));
  return { furniture, ...tvEdited(config, { mountHeightMeters }) };
}

/** What a desk's edit does beside it: `remove` out of the room, each of `put` in it or where it says. */
export interface BesideDesk {
  remove?: string;
  put?: readonly FurniturePlacement[];
}

/** The room with a desk edited in one step: the desk its wing took in, or gives back, and what stood on either. */
export function deskEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>, { remove, put = [] }: BesideDesk = {}): Partial<RoomMapConfig> {
  const edited = furnitureEdited(config, id, patch);
  const furniture = (edited.furniture ?? config.furniture).filter((f) => f.id !== remove).map((f) => put.find((p) => p.id === f.id) ?? f);
  return { ...edited, furniture: [...furniture, ...put.filter((p) => !furniture.includes(p))] };
}

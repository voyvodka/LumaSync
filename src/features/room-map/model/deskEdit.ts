// What an edit of a desk takes along: the place a corner's wing needs beside the sitter, the desk it is joined
// with, what stands on a part that goes, and the monitor on a top that is raised.
import { coveredPieces, coveredRects, DESK_MIN, DESK_START, deskPlan, drawnShape, type LocalRect, type Side, wingSide, wingWidth } from "@/features/room-view/model/deskPlan";
import { classifyFurniture, DESK_TOP, monitorOnDesk } from "@/features/room-view/model/furnitureModel";
import { ridersOf } from "@/features/room-view/model/riders";
import { MONITOR_SETBACK } from "@/features/room-view/model/screenHold";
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
  resolveScreenRotation,
  ROOM_FOOTPRINT_MIN_WALL_M,
  type RoomMapConfig,
  screenTurn,
  STRUCTURE_KINDS,
} from "@/shared/contracts/roomMap";
import { clamp, roundTo } from "@/shared/lib/math";

import { tvEdited } from "./backlight";
import { takenAlong } from "./carryLanding";
import { fromBack, standsOnTop, withoutWing } from "./furnitureKinds";
import { pieceStopped } from "./innerStop";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { everySegment } from "./hueLamps";
import { lampsLifted, lightHeightMetres, SITTING_METRES } from "./lightSeat";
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
/** The run of a corner is no deeper. */
const RUN_DEEPEST = 0.7;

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

/** A desk turned about under the screen, put as its sitter has it, who is where the screen faces: a wing or a curve
 *  behind the screen was on nobody's side. */
function facingSitter(config: RoomMapConfig, desk: FurniturePlacement): FurniturePlacement {
  const faces = config.tvAnchor ? screenTurn(config.tvAnchor) : 0;
  const turned = Math.cos((((desk.rotation ?? 0) - faces) * Math.PI) / 180) < -0.99;
  const model = turned ? classifyFurniture(config).get(desk.id) : undefined;
  return model?.kind === "desk" && model.screenX !== null ? { ...desk, rotation: faces === 0 ? undefined : (faces + 360) % 360 } : desk;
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
 *  on a desk or beneath one and the chairs at this one aside. */
function standingRound(config: RoomMapConfig, desk: FurniturePlacement, passed: ReadonlySet<string>): Box[] {
  const pieces = config.furniture
    .filter((f) => f.id !== desk.id && !passed.has(f.id) && resolveFurnitureType(f.type) !== "rug" && !standsOnTop(resolveFurnitureVariant(f)))
    .flatMap(coveredPieces);
  const columns = (config.structures ?? [])
    .filter((s) => s.kind === STRUCTURE_KINDS.COLUMN)
    .map((s): FurniturePlacement => ({ id: s.id, type: "other", x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation }));
  return [...pieces, ...columns].map((f) => boxIn(desk, f));
}

/** Whether a stretch of the desk's own frame, a level or an upright line, is all inside the room, its ends to the
 *  millimetre: an edited piece that is not is slid in, and with it went the edge and the end that were to stay. */
function lineInRoom(config: RoomMapConfig, desk: FurniturePlacement): (x0: number, y0: number, x1: number, y1: number) => boolean {
  const outline = resolveRoomFootprint(config);
  const { widthMeters, depthMeters } = config.dimensions;
  const inBox = ([px, py]: readonly [number, number]) => px >= -0.001 && py >= -0.001 && px <= widthMeters + 0.001 && py <= depthMeters + 0.001;
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const [cx, cy] = [desk.x + desk.width / 2, desk.y + desk.height / 2];
  const onPlan = (x: number, y: number) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)] as const;
  return (x0, y0, x1, y1) => {
    if (!inBox(onPlan(x0, y0)) || !inBox(onPlan(x1, y1))) return false;
    // The outline from a centimetre in: an end lies on the wall the desk is against.
    const length = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0));
    const steps = Math.max(1, Math.ceil(length / ROOM_FOOTPRINT_MIN_WALL_M));
    for (let i = 0; i <= steps; i++) {
      const t = 0.01 / length + ((1 - 0.02 / length) * i) / steps;
      if (outsideOutline(...onPlan(x0 + (x1 - x0) * t, y0 + (y1 - y0) * t), outline)) return false;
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

/** Whether two boxes share more than `CLEAR` both ways. */
const lieOver = (a: Box, b: Box) =>
  Math.min(Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) > CLEAR + 1e-6;

/** The sides of `part` that stick out of `was`; one it does not stick out at is less than nothing across. */
const beyond = (part: Box, was: Box): Box[] => [
  { ...part, x1: Math.min(part.x1, was.x0) },
  { ...part, x0: Math.max(part.x0, was.x1) },
  { ...part, y1: Math.min(part.y1, was.y0) },
  { ...part, y0: Math.max(part.y0, was.y1) },
];

/** `run`, a desk with no wing, given one. A wing goes on outward, clear of who sits at the screen and no further
 *  than the room and what stands there leave; the desk's other end stays. `about` begins with both ends where
 *  the same desk mirrored about its sitter has them, and `was` is what the desk covered, which the new one may lie
 *  over again. Null where the room has no place for one. */
function withWing(config: RoomMapConfig, run: FurniturePlacement, shape: DeskShape, wanted: number, about: boolean, joined: FurniturePlacement | null, was: readonly FurniturePlacement[]): ReturnType<typeof fromBack> | null {
  const side = wingSide(shape) as Side;
  const model = classifyFurniture(config).get(run.id);
  const [hw, hd] = [run.width / 2, run.height / 2];
  const front = Math.min(hd, RUN_DEEPEST - hd);
  const chairs = config.furniture
    .filter((f) => resolveFurnitureType(f.type) === "chair")
    .map((f) => ({ id: f.id, box: boxIn(run, f) }))
    .filter(({ box: b }) => Math.abs(b.x0 + b.x1) / 2 < hw && b.y0 < front + CHAIR_REACH && b.y1 > front - 0.2);
  // Every chair there, so that none is a matter of which was put down first.
  const [firstChair, lastChair] = [Math.min(...chairs.map((c) => c.box.x0)), Math.max(...chairs.map((c) => c.box.x1))];
  const middle = (model?.kind === "desk" ? (model.screenX ?? model.keys?.x) : null) ?? (chairs.length > 0 ? (firstChair + lastChair) / 2 : 0);
  const round = standingRound(config, run, new Set([...chairs.map((c) => c.id), ...(joined ? [joined.id] : [])]));
  const inRoom = lineInRoom(config, run);
  const [leastW, leastD] = DESK_MIN[shape];
  const before = [...was, ...(joined ? [joined] : [])].map((f) => boxIn(run, f));

  /** Where the end on `way` can go to, what stands up to `depth` from the back being in its way. */
  const furthest = (way: Side, depth: number) => {
    const beside = round
      .map((b) => (way > 0 ? b : { ...b, x0: -b.x1, x1: -b.x0 }))
      // One that begins before that end lies under the desk, or stands in front of it and is the wing's to stop at.
      .filter((b) => b.y0 < depth - hd - 1e-6 && b.y1 > 1e-6 - hd && b.x1 > hw + CLEAR && (b.x0 >= hw - CLEAR || b.y0 < hd - CLEAR));
    const piece = Math.min(...beside.map((b) => b.x0), hw + WING_FURTHEST);
    return goOut(hw, piece, (at) => inRoom(way * (at - IN), -hd, way * (at - IN), hd));
  };

  /** Beside what stands within `reach` of the back; anything further from it is stopped at on the way there. */
  const within = (reach: number) => {
    let [end, other] = about ? [hw + 2 * side * middle, Math.min(hw - 2 * side * middle, furthest(side === 1 ? -1 : 1, RUN_DEEPEST))] : [hw, hw];
    if (joined) {
      const box = boxIn(run, joined);
      end = side < 0 ? -box.x0 : box.x1;
    } else {
      const inner = Math.max(side * middle + KNEES, (side > 0 ? lastChair : -firstChair) + CLEAR);
      // The wing is a share of the whole, which it makes wider: a few rounds settle it.
      const least = Math.max(end, DESK_START[shape][0] - other);
      end = least;
      for (let i = 0; i < 8; i++) end = Math.max(least, inner + wingWidth(end + other));
    }
    const most = furthest(side, reach);
    // The desk taken in is gone, so the wing goes as far out as it did or does not take it.
    if (joined && end > most + CLEAR) return null;
    end = Math.min(end, most);
    const width = end + other;
    if (width < leastW - 1e-6) return null;

    const [from, to] = side < 0 ? [-end, wingWidth(width) - end] : [end - wingWidth(width), end];
    const ahead = round.filter((b) => b.x0 < to - CLEAR - 1e-6 && b.x1 > from + CLEAR + 1e-6 && b.y1 > hd + CLEAR);
    const free = Math.min(wanted, ...ahead.map((b) => b.y0 + hd - CLEAR));
    // The open corner's end too: the box round both is what is kept in the room.
    const depth = goOut(run.height, free, (at) => inRoom(from, at - IN - hd, to, at - IN - hd) && inRoom(-side * other, -hd, -side * other, at - IN - hd));
    if (depth < leastD - 1e-6) return null;

    const { runD } = deskPlan(width, depth, shape);
    const added = (part: Box) => before.reduce((parts, b) => parts.flatMap((p) => beyond(p, b)), [part]);
    const wing = added({ x0: from, x1: to, y0: runD - hd, y1: depth - hd });
    const top = [...wing, ...added({ x0: side < 0 ? -end : -other, x1: side < 0 ? other : end, y0: -hd, y1: runD - hd })];
    if (round.some((b) => top.some((part) => lieOver(part, b))) || chairs.some((c) => wing.some((part) => lieOver(part, c.box)))) return null;
    return fromBack(run, (side * (end - other)) / 2, width, depth);
  };
  return within(wanted) ?? within(leastD);
}

/** Whether the plan point is over the desk's top. */
function pointOn(desk: FurniturePlacement, x: number, y: number): boolean {
  const at = boxIn(desk, { id: "", type: "other", x, y, width: 0, height: 0 });
  return coveredRects(desk).some((r) => Math.abs(at.x0 - r.x) <= r.hw + 1e-6 && Math.abs(at.y0 - r.y) <= r.hd + 1e-6);
}

/** Where on `rects` a thing of that size is nearest to `want` and clear of what is `taken`; over that where nowhere is. */
function nearestSeat(rects: readonly LocalRect[], want: { x: number; y: number }, hx: number, hy: number, taken: readonly Box[]): { x: number; y: number } {
  const places = rects.flatMap((r) => {
    const [spanX, spanY] = [Math.max(r.hw - hx, 0), Math.max(r.hd - hy, 0)];
    const xs = [want.x, ...taken.flatMap((b) => [b.x0 - hx - CLEAR, b.x1 + hx + CLEAR])].map((x) => clamp(x, r.x - spanX, r.x + spanX));
    const ys = [want.y, ...taken.flatMap((b) => [b.y0 - hy - CLEAR, b.y1 + hy + CLEAR])].map((y) => clamp(y, r.y - spanY, r.y + spanY));
    return xs.flatMap((x) => ys.map((y) => ({ x, y })));
  });
  const clear = places.filter(({ x, y }) => taken.every((b) => x + hx <= b.x0 + IN || x - hx >= b.x1 - IN || y + hy <= b.y0 + IN || y - hy >= b.y1 - IN));
  const far = (p: { x: number; y: number }) => Math.hypot(p.x - want.x, p.y - want.y);
  return (clear.length > 0 ? clear : places).reduce((best, p) => (far(p) < far(best) - IN ? p : best));
}

/** What stood on any of `tops` and has nothing of `desk` under it, slid onto the nearest free place on it: it fell
 *  to the floor there, or hung in the air. A screen goes to where a desk's stands, at the back of the run. */
function slidOnto(config: RoomMapConfig, desk: FurniturePlacement, tops: readonly FurniturePlacement[]): Pick<Reshaped, "moved" | "screen"> {
  const models = classifyFurniture(config);
  const on = new Set(tops.map((f) => furnitureObjectId(f.id)));
  const standing = config.furniture.filter((f) => {
    const model = models.get(f.id);
    return model && "on" in model && model.on !== null && on.has(model.on);
  });
  const tv = config.tvAnchor;
  const glass = tv && { id: "", type: "other" as const, x: tv.x, y: tv.y, width: tv.width, height: tv.height, locked: tv.locked, ...(screenTurn(tv) !== 0 && { rotation: resolveScreenRotation(tv) }) };
  const held = glass && tops.some((top) => {
    const model = models.get(top.id);
    return model?.kind === "desk" && model.screenX !== null && pointOn(top, glass.x + glass.width / 2, glass.y + glass.height / 2);
  });
  const stays = (f: FurniturePlacement) => f.locked || pointOn(desk, f.x + f.width / 2, f.y + f.height / 2);

  const taken = [...standing, ...(held ? [glass] : [])].filter(stays).map((f) => boxIn(desk, f));
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const rects = coveredRects(desk);
  const slid = (f: FurniturePlacement, onto: readonly LocalRect[], inFromBack?: number) => {
    const box = boxIn(desk, f);
    const [x, y, hx, hy] = [(box.x0 + box.x1) / 2, (box.y0 + box.y1) / 2, (box.x1 - box.x0) / 2, (box.y1 - box.y0) / 2];
    const want = { x, y: inFromBack === undefined ? y : Math.max(inFromBack, hy) - desk.height / 2 };
    const at = nearestSeat(onto, want, hx, hy, taken);
    taken.push({ x0: at.x - hx, x1: at.x + hx, y0: at.y - hy, y1: at.y + hy });
    const [dx, dy] = [at.x - x, at.y - y];
    return { x: mm(f.x + dx * Math.cos(a) - dy * Math.sin(a)), y: mm(f.y + dx * Math.sin(a) + dy * Math.cos(a)) };
  };
  const screen = held && !stays(glass) ? slid(glass, rects.slice(0, 1), MONITOR_SETBACK) : null;
  // By name, so that whichever was put there first each lands in the same place.
  const moved = standing.filter((f) => !stays(f)).sort((one, two) => (one.id < two.id ? -1 : 1)).map((f) => ({ ...f, ...slid(f, rects) }));
  return { moved, screen };
}

/** Whether a Hue light stands on `top` where `desk` has nothing. A light is put where the real one is, so it is
 *  not slid along as a speaker is. */
function strandsLight(config: RoomMapConfig, top: FurniturePlacement, desk: FurniturePlacement): boolean {
  return everySegment(config).some((channel) => {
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
  /** What stood where neither has a top any more, on the part that is left, and the screen's place there. */
  moved: FurniturePlacement[];
  screen: { x: number; y: number } | null;
  /** A Hue light stood there too, and stays: its place is the real one's. */
  strands: boolean;
}

/** A desk with another top, its back edge where it was; null for a corner the room has no place for. */
export function reshapeDesk(config: RoomMapConfig, item: FurniturePlacement, shape: DeskShape): Reshaped | null {
  const straight = shape === DESK_SHAPES.STRAIGHT;
  const desk = straight ? item : facingSitter(config, item);
  const said: Partial<FurniturePlacement> = {
    variant: FURNITURE_VARIANTS.DESK,
    deskShape: straight ? undefined : shape,
    ...(desk === item ? {} : { rotation: desk.rotation }),
  };
  const run = { ...desk, ...withoutWing(desk) };
  const made = (box: ReturnType<typeof fromBack>, joined: FurniturePlacement | null): Reshaped => {
    const { x, y, width, height } = keepEditedInside(desk, { ...desk, ...box }, roomBoxOf(config));
    const patch = { ...said, x: mm(x), y: mm(y), width: mm(width), height: mm(height) };
    const after = { ...item, ...patch };
    return { patch, joined, ...slidOnto(config, after, joined ? [item, joined] : [item]), strands: strandsLight(config, item, after) };
  };
  const [leastW, leastD] = DESK_START[shape];
  const side = wingSide(shape);
  if (side === 0) return made(fromBack(run, 0, Math.max(run.width, leastW), Math.max(run.height, leastD)), null);

  // The same desk the other way round is about who sits at it.
  const about = wingSide(drawnShape(desk)) === -side;
  const wanted = Math.max(desk.height, leastD);
  const was = coveredPieces(item);
  const joined = joinedDesk(config, { ...run, deskShape: undefined }, shape);
  if (joined) {
    // As far into the room as the two came, or it is not taken in.
    const reach = boxIn(run, joined).y1 + run.height / 2;
    const box = withWing(config, run, shape, Math.max(wanted, reach), about, joined, was);
    const one = box && box.height >= reach - JOINT.back ? made(box, joined) : null;
    if (one && !strandsLight(config, joined, { ...item, ...one.patch })) return one;
  }
  const box = withWing(config, run, shape, wanted, about, null, was);
  return box && made(box, null);
}

/** The room with one piece changed, and what stands on it taken round where that is its angle alone. */
export function furnitureEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>): Partial<RoomMapConfig> {
  const before = config.furniture.find((f) => f.id === id);
  const edited = pieceEdited(config, id, patch);
  if (!before || !("rotation" in patch) || (patch.width ?? before.width) !== before.width || (patch.height ?? before.height) !== before.height) return edited;
  const objectId = furnitureObjectId(id);
  return takenAlong(config, objectId, edited, (patch.rotation ?? 0) - (before.rotation ?? 0), ridersOf(config, new Set([objectId])));
}

/** A piece raised takes along the lamps on it, and a desk the monitor on it, whose height is stored from the
 *  floor and stayed there until the top reached it; a locked one stays, as it does when the desk is carried. */
function pieceEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>): Partial<RoomMapConfig> {
  const before = config.furniture.find((f) => f.id === id);
  if (!before) return {};
  // A monitor's size keeps its middle, as the screen's does; a handle says where it leaves the box.
  const about = resolveFurnitureVariant(before) === FURNITURE_VARIANTS.MONITOR && patch.width !== undefined && patch.x === undefined;
  const after = { ...before, ...patch, ...(about && { x: before.x - (patch.width! - before.width) / 2 }) };
  const furniture = config.furniture.map((f) => (f === before ? pieceStopped(f, keepEditedInside(f, after, roomBoxOf(config)), config) : f));
  const hueChannels = lampsLifted(config, furniture);
  const lamps = hueChannels === config.hueChannels && !("topMeters" in patch) ? {} : { hueChannels };
  const tv = config.tvAnchor;
  const held = "topMeters" in patch && tv?.mountHeightMeters != null && !tv.locked ? monitorOnDesk(config) : null;
  if (!held || held.desk.id !== id) return { furniture, ...lamps };
  // Named with no rise too, for a drag that comes back to where it began.
  const rise = topOf(after) - topOf(before);
  const [mount, ceiling] = [tv!.mountHeightMeters!, config.dimensions.heightMeters];
  // A height under the lowest a top leaves is not drawn, and is kept for when the top is down again; one that would
  // be past the ceiling is left there too rather than cut to it.
  const drawnLowest = mount < held.lowest || (mount + rise > ceiling && mount < held.lowest + rise);
  const mountHeightMeters = drawnLowest ? mount : Math.min(roundTo(mount + rise, 6), ceiling);
  return { furniture, ...lamps, ...tvEdited(config, { mountHeightMeters }) };
}

/** What a desk's edit does beside it: `remove` out of the room, each of `put` in it or where it says, and the
 *  screen's place. */
export interface BesideDesk {
  remove?: string;
  put?: readonly FurniturePlacement[];
  screen?: { x: number; y: number } | null;
}

/** The room with a desk edited in one step: the desk its wing took in, or gives back, and what stood on either. */
export function deskEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>, { remove, put = [], screen }: BesideDesk = {}): Partial<RoomMapConfig> {
  // Put as its sitter has it, a desk turned about says another angle and nothing on it has moved.
  const edited = pieceEdited(config, id, patch);
  const furniture = (edited.furniture ?? config.furniture).filter((f) => f.id !== remove).map((f) => put.find((p) => p.id === f.id) ?? f);
  return { ...edited, furniture: [...furniture, ...put.filter((p) => !furniture.includes(p))], ...(screen && tvEdited({ ...config, ...edited }, screen)) };
}

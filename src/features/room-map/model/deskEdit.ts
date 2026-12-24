// What an edit of a desk takes along: the place a corner's wing needs beside the sitter, the desk it is joined
// with, and the monitor on a top that is raised.
import { coveredPieces, DESK_MIN, DESK_START, type Side, wingSide, wingWidth } from "@/features/room-view/model/deskPlan";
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
  type RoomMapConfig,
} from "@/shared/contracts/roomMap";
import { clamp, roundTo } from "@/shared/lib/math";

import { tvEdited } from "./backlight";
import { fromBack, isExtra, withoutWing } from "./furnitureKinds";
import { coveredHalf, keepEditedInside, roomBoxOf } from "./pieceGeometry";
import { outsideOutline } from "./roomFootprint";

/** Left free to each side of the screen's middle, for the knees and the arms of who sits there. */
const KNEES = 0.35;
/** Between a chair and the wing beside it, and a wing and what stands in front of it. */
const CLEAR = 0.02;
/** A chair is at the desk with its back edge this near the run's front. */
const CHAIR_REACH = 0.6;
/** Two desks this near, this level at the back and this alike in height are one L already. */
const JOINT = { gap: 0.08, back: 0.1, height: 0.03 } as const;
const WING_STEP = 0.01;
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

/** The desk pushed against this one where its wing would go, which the wing takes in: a corner built from two
 *  desks becomes one. Not a locked one, nor one with a shape or a height of its own. */
export function joinedDesk(config: RoomMapConfig, desk: FurniturePlacement, shape: DeskShape): FurniturePlacement | null {
  const side = wingSide(shape);
  if (side === 0) return null;
  const models = classifyFurniture(config);
  const joined = config.furniture.find((f) => {
    const model = models.get(f.id);
    if (f.id === desk.id || f.locked || model?.kind !== "desk" || model.screenX !== null) return false;
    if ((resolveDeskStyle(f)?.shape ?? DESK_SHAPES.STRAIGHT) !== DESK_SHAPES.STRAIGHT || Math.abs(topOf(f) - topOf(desk)) >= JOINT.height) return false;
    const box = boxIn(desk, f);
    const gap = side < 0 ? -desk.width / 2 - box.x1 : box.x0 - desk.width / 2;
    return Math.abs(gap) <= JOINT.gap && Math.abs(box.y0 + desk.height / 2) <= JOINT.back && box.y1 > desk.height / 2 + JOINT.back;
  });
  return joined ?? null;
}

/** A desk turned about under the screen, put as its sitter has it: the screen faces the room whichever way the
 *  desk is turned, and a wing or a curve at the wall was on nobody's side. */
function facingSitter(config: RoomMapConfig, desk: FurniturePlacement): FurniturePlacement {
  const turned = Math.cos(((desk.rotation ?? 0) * Math.PI) / 180) < -0.99;
  const model = turned ? classifyFurniture(config).get(desk.id) : undefined;
  return model?.kind === "desk" && model.screenX !== null ? { ...desk, rotation: undefined } : desk;
}

/** What a wing stops at: every piece on the floor, a rug and what stands beneath a desk aside. */
const standingRound = (config: RoomMapConfig, desk: FurniturePlacement, joined: FurniturePlacement | null): FurniturePlacement[] =>
  config.furniture
    .filter((f) => f.id !== desk.id && f.id !== joined?.id && resolveFurnitureType(f.type) !== "rug" && !isExtra(resolveFurnitureVariant(f)))
    .flatMap(coveredPieces);

/** How far the desk's `side` can go out before a wall or another piece, over `depth` from its back. */
function roomBeside(config: RoomMapConfig, desk: FurniturePlacement, side: Side, depth: number, round: readonly Box[]): number {
  const [hw, hd] = [desk.width / 2, desk.height / 2];
  const outline = resolveRoomFootprint(config);
  const { widthMeters, depthMeters } = config.dimensions;
  const a = ((desk.rotation ?? 0) * Math.PI) / 180;
  const inRoom = (x: number, y: number) => {
    const px = desk.x + hw + x * Math.cos(a) - y * Math.sin(a);
    const py = desk.y + hd + x * Math.sin(a) + y * Math.cos(a);
    return px >= -1e-6 && py >= -1e-6 && px <= widthMeters + 1e-6 && py <= depthMeters + 1e-6 && !outsideOutline(px, py, outline);
  };
  const beside = round.filter((b) => b.y0 < depth - hd - 1e-6 && b.y1 > 1e-6 - hd && (side > 0 ? b.x0 >= hw - CLEAR : b.x1 <= CLEAR - hw));
  let out = 0;
  while (out < WING_FURTHEST) {
    const next = out + WING_STEP;
    const edge = side * (hw + next);
    if (!inRoom(edge, 0.01 - hd) || !inRoom(edge, Math.min(depth - hd, hd) - 0.01)) break;
    if (beside.some((b) => (side > 0 ? b.x0 < edge - 1e-6 : b.x1 > edge + 1e-6))) break;
    out = next;
  }
  return out;
}

export interface Reshaped {
  patch: Partial<FurniturePlacement>;
  /** The desk it takes in, gone from the room with it. */
  joined: FurniturePlacement | null;
}

/** A desk with another top, its back edge where it was. A wing goes on outward, clear of who sits at the screen
 *  and no further than the room and what stands there leave; the desk's other end stays. */
export function reshapeDesk(config: RoomMapConfig, item: FurniturePlacement, shape: DeskShape): Reshaped {
  const straight = shape === DESK_SHAPES.STRAIGHT;
  const desk = straight ? item : facingSitter(config, item);
  const said: Partial<FurniturePlacement> = {
    variant: FURNITURE_VARIANTS.DESK,
    deskShape: straight ? undefined : shape,
    ...(desk === item ? {} : { rotation: undefined }),
  };
  const placed = (box: ReturnType<typeof fromBack>): Partial<FurniturePlacement> => {
    const { x, y, width, height } = keepEditedInside(desk, { ...desk, ...box }, roomBoxOf(config));
    return { ...said, x: mm(x), y: mm(y), width: mm(width), height: mm(height) };
  };
  const [leastW, leastD] = DESK_START[shape];
  const side = wingSide(shape);
  if (side === 0) {
    const flat = { ...desk, ...withoutWing(desk) };
    return { patch: placed(fromBack(flat, 0, Math.max(flat.width, leastW), Math.max(flat.height, leastD))), joined: null };
  }

  const model = classifyFurniture(config).get(desk.id);
  const [hw, hd] = [desk.width / 2, desk.height / 2];
  const chair = config.furniture
    .filter((f) => resolveFurnitureType(f.type) === "chair")
    .map((f) => boxIn(desk, f))
    .find((b) => Math.abs(b.x0 + b.x1) / 2 < hw && b.y0 < Math.min(hd, 0.7 - hd) + CHAIR_REACH && b.y1 > Math.min(hd, 0.7 - hd) - 0.2);
  const middle = (model?.kind === "desk" ? model.screenX : null) ?? (chair ? (chair.x0 + chair.x1) / 2 : 0);
  if (wingSide(resolveDeskStyle(desk)?.shape ?? DESK_SHAPES.STRAIGHT) === -side) {
    // The same desk the other way round, about who sits at it.
    return { patch: placed(fromBack(desk, 2 * middle, desk.width, Math.max(desk.height, leastD))), joined: null };
  }

  const joined = joinedDesk(config, desk, shape);
  const round = standingRound(config, desk, joined).map((f) => boxIn(desk, f));
  const wanted = Math.max(desk.height, leastD);
  const beside = (way: Side) => hw + roomBeside(config, desk, way, wanted, round);
  // How far each end is from the desk's middle as it stood.
  let [end, other] = [hw, hw];
  if (joined) {
    const box = boxIn(desk, joined);
    end = side < 0 ? -box.x0 : box.x1;
  } else {
    const besideChair = chair ? (side > 0 ? chair.x1 : -chair.x0) + CLEAR : Number.NEGATIVE_INFINITY;
    const inner = Math.max(side * middle + KNEES, besideChair);
    // The wing is a share of the whole, which it makes wider: a few rounds settle it.
    for (let i = 0; i < 8; i++) end = Math.max(hw, inner + wingWidth(end + other));
    end = clamp(end, hw, beside(side));
  }
  // What the least width still wants: at the wing's end, else at the other.
  end += clamp(leastW - end - other, 0, Math.max(beside(side) - end, 0));
  other += clamp(leastW - end - other, 0, Math.max(beside(side === 1 ? -1 : 1) - other, 0));
  const width = Math.max(end + other, DESK_MIN[shape][0]);

  // Toward the room it stops at what stands before the wing.
  const wing = side < 0 ? { from: -end, to: wingWidth(width) - end } : { from: end - wingWidth(width), to: end };
  const chairs = new Set(config.furniture.filter((f) => resolveFurnitureType(f.type) === "chair").map((f) => f.id));
  const before = standingRound(config, desk, joined)
    .filter((f) => !chairs.has(f.id))
    .map((f) => boxIn(desk, f))
    .filter((b) => b.x0 < wing.to - 1e-6 && b.x1 > wing.from + 1e-6 && b.y0 >= hd - CLEAR);
  const free = Math.min(...before.map((b) => b.y0 + hd - CLEAR));
  const depth = Math.min(wanted, Math.max(free, desk.height, DESK_MIN[shape][1]));
  return { patch: placed(fromBack(desk, (side * (end - other)) / 2, width, depth)), joined };
}

/** The room with one piece changed. A desk raised takes along the monitor on it, whose height is stored from the
 *  floor and stayed there until the top reached it. */
export function furnitureEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>): Partial<RoomMapConfig> {
  const before = config.furniture.find((f) => f.id === id);
  if (!before) return {};
  const after = { ...before, ...patch };
  const furniture = config.furniture.map((f) => (f === before ? keepEditedInside(f, after, roomBoxOf(config)) : f));
  const tv = config.tvAnchor;
  const held = "topMeters" in patch && tv?.mountHeightMeters != null ? monitorOnDesk(config) : null;
  if (!held || held.desk.id !== id) return { furniture };
  // Named with no rise too, for a drag that comes back to where it began.
  const rise = topOf(after) - topOf(before);
  const mount = tv!.mountHeightMeters!;
  const mountHeightMeters = Math.abs(rise) < 1e-6 ? mount : mm(clamp(Math.max(mount, held.lowest) + rise, 0, config.dimensions.heightMeters));
  return { furniture, ...tvEdited(config, { mountHeightMeters }) };
}

/** The room with a desk edited in one step, `remove` taken out of it and `add` put in: the desk its wing took in,
 *  or gives back. */
export function deskEdited(config: RoomMapConfig, id: string, patch: Partial<FurniturePlacement>, { remove, add }: { remove?: string; add?: FurniturePlacement } = {}): Partial<RoomMapConfig> {
  const edited = furnitureEdited(config, id, patch);
  const furniture = (edited.furniture ?? config.furniture).filter((f) => f.id !== remove && f.id !== add?.id);
  return { ...edited, furniture: add ? [...furniture, add] : furniture };
}

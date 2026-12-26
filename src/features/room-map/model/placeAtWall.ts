// Where the library puts what belongs against a wall, and the screen. In the library's own chunk: nothing else asks.
import { curtainRun } from "@/features/room-view/model/curtains";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { wallBehind } from "@/features/room-view/model/deskWall";
import { baseOf, classifyFurniture, drawnTop, modelTop, screenKindOf, unitPlaced } from "@/features/room-view/model/furnitureModel";
import { screenReach } from "@/features/room-view/model/screenFrame";
import { MONITOR_SETBACK, screenHold } from "@/features/room-view/model/screenHold";
import {
  type FurniturePlacement,
  type FurnitureType,
  type FurnitureVariant,
  resolveFurnitureType,
  resolveRoomFootprint,
  type RoomMapConfig,
  SCREEN_KINDS,
  type ScreenKind,
  STRUCTURE_KINDS,
  type TvAnchorPlacement,
  withScreenRotation,
} from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { tvEdited } from "./backlight";
import { floorSpot } from "./floorSpot";
import { modelSize, type NewPiece } from "./furnitureKinds";
import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { everySegment } from "./hueLamps";
import { boxInside, shiftInside } from "./insideWalls";
import { SCREEN_FOOTPRINT } from "./libraryDrop";
import { lightHeightMetres } from "./lightSeat";
import { monitorOn } from "./monitorSpot";
import { furnitureTile } from "./paletteTiles";
import { boxAround, type Box } from "./roomGroups";
import { anchorWallItem, type WallAnchor, wallFacing } from "./roomStructures";

/** Between a piece and what stands beside it. */
const GAP = 0.05;
/** What a small lamp takes up around its middle. */
const LAMP = 0.1;
const HANGS_OUT = 0.05;
/** A table this near the TV wall reads as a desk once a screen stands on it. */
const AT_TV_WALL = 0.15;
const TV_FROM_WALL = 0.1;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** Something a piece may not stand in, from `low` to `high` over the floor. */
interface Taken extends Box {
  low: number;
  high: number;
}

const around = (x: number, y: number, hx: number, hy: number): Box => ({ x0: x - hx, x1: x + hx, y0: y - hy, y1: y + hy });

/** What a wall's item keeps free before it: `half` to each side of its middle, `out` into the room. */
function beforeWall({ alongX, at, centre, inward }: WallAnchor, half: number, out: number): Box {
  const [a, b] = [Math.min(at, at + inward * out), Math.max(at, at + inward * out)];
  return alongX ? { x0: centre - half, x1: centre + half, y0: a, y1: b } : { x0: a, x1: b, y0: centre - half, y1: centre + half };
}

function takenIn(config: RoomMapConfig, screenToo: boolean): Taken[] {
  const taken: Taken[] = [];
  const add = (box: Box, low: number, high: number) => taken.push({ ...box, low, high });
  const models = classifyFurniture(config);
  for (const f of config.furniture.flatMap(coveredPieces)) {
    const model = models.get(f.id);
    if (model && model.kind !== "rug") add(boxAround(f), baseOf(model), baseOf(model) + drawnTop(f, model));
  }
  const screen = screenToo ? screenHold(config, models) : null;
  if (screen) {
    const covers = screenReach(screen.width, screen.turn ?? 0);
    add(around(screen.x, screen.y, Math.max(covers.x, LAMP), Math.max(covers.y, LAMP)), screen.mount - screen.height / 2, screen.mount + screen.height / 2);
    if (screen.unit) add(boxAround(unitPlaced(screen.unit)), 0, screen.support);
  }
  for (const s of resolveRoomStructures(config)) {
    if (s.kind === STRUCTURE_KINDS.COLUMN) add(boxAround({ x: s.x - s.width / 2, y: s.y - s.depth / 2, width: s.width, height: s.depth, rotation: s.rotation }), 0, Number.POSITIVE_INFINITY);
    const on = isWallStructure(s) ? anchorWallItem(s, config) : null;
    if (!on || !isWallStructure(s)) continue;
    // A door whose leaf opens the other way is still walked through.
    if (s.kind === STRUCTURE_KINDS.DOOR) add(beforeWall(on, on.width / 2, on.width), 0, s.heightMeters);
    else if (s.kind !== STRUCTURE_KINDS.WINDOW) add(beforeWall(on, on.width / 2, HANGS_OUT), s.bottomMeters, s.bottomMeters + s.heightMeters);
    else if (s.curtains) add(beforeWall(on, curtainRun(s, on.width, on.width, on.width).rod.to, HANGS_OUT), 0, s.sillMeters + s.heightMeters);
    else add(beforeWall(on, on.width / 2, HANGS_OUT), s.sillMeters, s.sillMeters + s.heightMeters);
  }
  const { widthMeters, depthMeters } = config.dimensions;
  for (const channel of everySegment(config)) {
    const lamp = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
    const height = lightHeightMetres(channel, config);
    add(around(lamp.x, lamp.y, LAMP, LAMP), height - LAMP, height + LAMP);
  }
  return taken;
}

/** The walls as a new piece tries them: the TV's, the left, the right and the back one; of two that face the
 *  same way, the outer first. */
function wallsInOrder(config: RoomMapConfig): WallAnchor[] {
  const corners = resolveRoomFootprint(config);
  const rank = ({ alongX, inward }: WallAnchor) => (alongX ? (inward === 1 ? 0 : 3) : inward === 1 ? 1 : 2);
  return corners
    .flatMap((a, i) => {
      const b = corners[(i + 1) % corners.length]!;
      return anchorWallItem({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, width: 0.01 }, config) ?? [];
    })
    .sort((a, b) => rank(a) - rank(b) || (a.at - b.at) * a.inward);
}

/** A desk is sat at from its front, which its own turn has away from the TV wall; everything else is built the
 *  other way round, its back away from it. */
const backTurn = (type: FurnitureType) => (type === "table" ? 0 : 180);

/**
 * A new piece with its back to a wall, on the first with a free stretch for it: clear of the doors, of a window it
 * would stand before, and of what stands within its depth. In the corner of that stretch, or as near `middle` as
 * it can be. Null in a room with no such stretch.
 */
export function placeAtWall(
  config: RoomMapConfig,
  type: FurnitureType,
  variant?: FurnitureVariant,
  { middle, onlyTvWall = false, screenToo = true }: { middle?: number; onlyTvWall?: boolean; screenToo?: boolean } = {},
): NewPiece | null {
  const { width, depth } = modelSize(type, variant);
  const top = modelTop(furnitureTile(type, variant).model);
  const corners = resolveRoomFootprint(config);
  const taken = takenIn(config, screenToo).filter(({ low, high }) => low < top - 0.01 && high > 0.01);
  for (const wall of wallsInOrder(config)) {
    if (onlyTvWall && !(wall.alongX && wall.inward === 1)) break;
    const standing = (from: number): Box => beforeWall({ ...wall, centre: from + width / 2 }, width / 2, depth);
    const strip = beforeWall({ ...wall, centre: (wall.lo + wall.hi) / 2 }, (wall.hi - wall.lo) / 2, depth);
    const [lo, hi, near, far] = wall.alongX ? (["x0", "x1", "y0", "y1"] as const) : (["y0", "y1", "x0", "x1"] as const);
    const before = taken.filter((t) => t[near] < strip[far] - 1e-6 && t[far] > strip[near] + 1e-6).sort((a, b) => a[lo] - b[lo]);
    const starts: number[] = [];
    let free = wall.lo;
    for (const next of [...before, null]) {
      const [first, last] = [free, (next ? next[lo] - GAP : wall.hi) - width];
      if (last >= first - 1e-6) starts.push(middle === undefined || !wall.alongX ? first : Math.min(Math.max(middle - width / 2, first), last));
      if (next) free = Math.max(free, next[hi] + GAP);
    }
    if (middle !== undefined) starts.sort((a, b) => Math.abs(a + width / 2 - middle) - Math.abs(b + width / 2 - middle));
    const from = starts.find((start) => boxInside(standing(start), corners));
    if (from === undefined) continue;
    const box = standing(from);
    const rotation = (Math.round((wallFacing(wall) * 180) / Math.PI) + backTurn(type)) % 360;
    return {
      type,
      ...(variant && { variant }),
      x: mm((box.x0 + box.x1 - width) / 2),
      y: mm((box.y0 + box.y1 - depth) / 2),
      width,
      height: depth,
      ...(rotation && { rotation }),
    };
  }
  return null;
}

/** Under a screen that hangs there with no desk yet, else at the TV wall's middle. */
export function placeDesk(config: RoomMapConfig, onlyTvWall = false): NewPiece | null {
  const hold = screenHold(config);
  const waits = hold?.kind === SCREEN_KINDS.MONITOR && !hold.desk;
  const middle = waits ? hold.x : config.dimensions.widthMeters / 2;
  return placeAtWall(config, "table", "desk", { middle, onlyTvWall, screenToo: !waits });
}

export interface PlacedScreen {
  screen: TvAnchorPlacement;
  /** The desk that comes with it, in a room with none. */
  desk?: NewPiece;
}

/** The desk a screen goes on: the nearest the TV wall, and a table there no one has said is another. */
function deskFor(config: RoomMapConfig) {
  const models = classifyFurniture(config);
  return config.furniture
    .filter((f) => models.get(f.id)?.kind === "desk" || (resolveFurnitureType(f.type) === "table" && f.variant === undefined && boxAround(f).y0 <= AT_TV_WALL))
    .sort((a, b) => boxAround(a).y0 - boxAround(b).y0)[0];
}

/** A screen with its middle there, facing where a piece at `faces` does. */
const screenAt = (kind: ScreenKind, x: number, y: number, faces = 180): TvAnchorPlacement => {
  const { width, depth } = SCREEN_FOOTPRINT[kind];
  return withScreenRotation({ x: mm(x - width / 2), y: mm(y - depth / 2), width, height: depth, screenKind: kind }, faces);
};

/** The middle of what a piece covers, `from` its back edge, for one turned as it stands. */
function offBack(piece: Pick<FurniturePlacement, "x" | "y" | "width" | "height" | "rotation">, from: number, back: 1 | -1): { x: number; y: number } {
  const a = ((piece.rotation ?? 0) * Math.PI) / 180;
  const out = back * (piece.height / 2 - Math.min(from, piece.height / 2));
  return { x: piece.x + piece.width / 2 - Math.sin(a) * out, y: piece.y + piece.height / 2 + Math.cos(a) * out };
}

/** Whether a piece stands at the TV wall, along it: a screen there faces the room, whichever way round the piece was put. */
const atTvWall = (piece: Parameters<typeof boxAround>[0]) => (piece.rotation ?? 0) % 180 === 0 && boxAround(piece).y0 <= AT_TV_WALL;

/** Moved off a wall it would go through. */
function inRoom(config: RoomMapConfig, screen: TvAnchorPlacement): TvAnchorPlacement {
  const by = shiftInside(boxAround(screen), resolveRoomFootprint(config));
  return by ? { ...screen, x: mm(screen.x + by.x), y: mm(screen.y + by.y) } : screen;
}

/** Where a pressed screen goes: a monitor on a desk, and on one of its own in a room with none; a TV on its unit,
 *  or null to be hung on the wall. */
export function placeScreen(config: RoomMapConfig, kind: ScreenKind): PlacedScreen | null {
  if (kind === SCREEN_KINDS.TV) {
    const units = config.furniture.filter((f) => resolveFurnitureType(f.type) === "storage" && f.variant === "tvUnit");
    for (const unit of units.sort((a, b) => boxAround(a).y0 - boxAround(b).y0)) {
      const { x0, x1, y0, y1 } = boxAround(unit);
      // One by itself in the room is as old rooms stored it, its back to nothing that says which side is its front.
      const loose = (unit.rotation ?? 0) % 180 === 0 && wallBehind(unit, config) > unit.height / 2 + AT_TV_WALL;
      const at = offBack(unit, TV_FROM_WALL, 1);
      const placed = atTvWall(unit)
        ? screenAt(kind, (x0 + x1) / 2, Math.min(y0 + TV_FROM_WALL, (y0 + y1) / 2))
        : loose ? screenAt(kind, (x0 + x1) / 2, (y0 + y1) / 2) : screenAt(kind, at.x, at.y, unit.rotation ?? 0);
      const screen = inRoom(config, placed);
      const [x, y] = [screen.x + screen.width / 2, screen.y + screen.height / 2];
      if (x >= x0 && x <= x1 && y >= y0 && y <= y1) return { screen };
    }
    return null;
  }
  const there = deskFor(config);
  const desk = there ? undefined : (placeDesk(config, true) ?? deskOnFloor(config));
  // On the run of a corner desk, not over the chair in its open corner.
  const run = coveredPieces(there ?? { ...desk!, id: "" })[0]!;
  const { x0, x1, y0, y1 } = boxAround(run);
  const back = offBack(run, MONITOR_SETBACK, -1);
  // Toward who sits at the desk: from the TV wall that is the room.
  const placed = atTvWall(run) ? screenAt(kind, (x0 + x1) / 2, Math.min(y0 + MONITOR_SETBACK, (y0 + y1) / 2)) : screenAt(kind, back.x, back.y, (run.rotation ?? 0) + 180);
  return { screen: inRoom(config, placed), ...(desk && { desk }) };
}

export interface PlacedMonitor {
  piece: NewPiece;
  /** The desk that comes with it, in a room with none. */
  desk?: NewPiece;
}

/** One more monitor, in a room that has its screen: on that screen's desk where it is on one, else on the desk a first
 *  monitor would go on, and on one it brings in a room with none. The followed screen stays as it is. Null where the
 *  desk has no place for it. */
export function placeMonitor(config: RoomMapConfig): PlacedMonitor | null {
  const there = screenHold(config)?.desk ?? deskFor(config);
  if (there) {
    const piece = monitorOn(config, there);
    return piece && { piece };
  }
  const desk = placeDesk(config, true) ?? deskOnFloor(config);
  const brought = { ...desk, id: "brought-desk" };
  const piece = monitorOn({ ...config, furniture: [...config.furniture, brought] }, brought);
  return piece && { piece, desk };
}

/** With the TV wall full, on the floor. */
function deskOnFloor(config: RoomMapConfig): NewPiece {
  const { width, depth } = modelSize("table", "desk");
  const others = config.furniture.filter((f) => resolveFurnitureType(f.type) !== "rug").flatMap(coveredPieces);
  return { type: "table", variant: "desk", ...floorSpot(config, width, depth, others), width, height: depth };
}

/** The screen there is as the other kind, where it stands. Its size follows only while it is still the one its
 *  own kind comes in. */
export function screenAs(config: RoomMapConfig, kind: ScreenKind): TvAnchorPlacement | null {
  const tv = config.tvAnchor;
  if (!tv) return null;
  const own = SCREEN_FOOTPRINT[screenKindOf(config)];
  const next = SCREEN_FOOTPRINT[kind];
  const untouched = tv.screenAspect === undefined && Math.abs(tv.width - own.width) <= 0.01 && Math.abs(tv.height - own.depth) <= 0.01;
  return tvEdited(config, { screenKind: kind, ...(untouched && { width: next.width, height: next.depth, y: tv.y + (tv.height - next.depth) / 2 }) }).tvAnchor ?? null;
}

// The free stretch of wall a picture is hung on, or a window or a door is set in.
import { baseOf, classifyFurniture, modelTop } from "@/features/room-view/model/furnitureModel";
import { curtainRun } from "@/features/room-view/model/curtains";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type RoomCorner, type RoomMapConfig, resolveFurnitureTop, resolveRoomFootprint, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { lightHeightMetres } from "./lightSeat";
import { BETWEEN_OPENINGS, type Opening, openingOn, type Unplaced } from "./openings";
import { coveredHalf } from "./pieceGeometry";
import { anchorWallItem } from "./roomStructures";
import { pointOn, type WallItem } from "./wallItems";

const GAP = 0.08;
/** How far off what is beside it a centred one goes, along a very long wall. */
const FURTHEST = 0.6;
/** A piece this near a wall stands against it. */
const AGAINST = 0.15;
const LAMP = 0.1;

interface Taken {
  from: number;
  to: number;
  low: number;
  high: number;
}

export interface Hanging {
  width: number;
  bottomMeters: number;
  heightMeters: number;
  /** Set in the wall: beside the others there, whatever their height, and not over or under one. */
  opening?: boolean;
  /** How far into the room it is kept clear of what stands there, for a door to be opened and walked through. */
  before?: number;
}

const curtainHalf = (window: Pick<WindowStructure, "curtains">, width: number) => (window.curtains ? curtainRun(window, width, width, width).rod.to : width / 2);

/** What hangs on wall `edge` or stands before it, along the wall and up it. */
function takenOn(config: RoomMapConfig, edge: number, alongX: boolean, at: number, { opening = false, before = AGAINST }: Pick<Hanging, "opening" | "before">): Taken[] {
  const taken: Taken[] = [];
  const add = (middle: number, half: number, low: number, high: number) => taken.push({ from: middle - half, to: middle + half, low, high });
  for (const s of resolveRoomStructures(config)) {
    const on = isWallStructure(s) ? anchorWallItem(s, config) : null;
    if (!on || on.edge !== edge || !isWallStructure(s)) continue;
    if (opening && s.kind !== STRUCTURE_KINDS.PICTURE) {
      add(on.centre, s.kind === STRUCTURE_KINDS.WINDOW ? curtainHalf(s, on.width) : on.width / 2, 0, Number.POSITIVE_INFINITY);
    } else if (s.kind === STRUCTURE_KINDS.WINDOW) {
      add(on.centre, curtainHalf(s, on.width), s.curtains ? 0 : s.sillMeters, s.sillMeters + s.heightMeters + 0.1);
    } else add(on.centre, on.width / 2, s.kind === STRUCTURE_KINDS.DOOR ? 0 : s.bottomMeters, (s.kind === STRUCTURE_KINDS.DOOR ? 0 : s.bottomMeters) + s.heightMeters);
  }
  const models = classifyFurniture(config);
  const near = (x: number, y: number, hx: number, hy: number, reach: number) => Math.abs((alongX ? y : x) - at) < (alongX ? hy : hx) + reach;
  for (const f of config.furniture.flatMap(coveredPieces)) {
    const model = models.get(f.id);
    if (!model || model.kind === "rug") continue;
    const [x, y] = [f.x + f.width / 2, f.y + f.height / 2];
    const { hx, hy } = coveredHalf({ w: f.width, h: f.height, r: f.rotation ?? 0 });
    if (near(x, y, hx, hy, before)) add(alongX ? x : y, alongX ? hx : hy, baseOf(model), baseOf(model) + (resolveFurnitureTop(f) ?? modelTop(model)));
  }
  const screen = screenHold(config, models);
  if (screen && near(screen.x, screen.y, screen.width / 2, 0, 0.4)) {
    add(alongX ? screen.x : screen.y, alongX ? screen.width / 2 : 0.1, screen.mount - screen.height / 2, screen.mount + screen.height / 2);
  }
  const { widthMeters, depthMeters } = config.dimensions;
  for (const channel of config.hueChannels) {
    const lamp = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
    const height = lightHeightMetres(channel, config);
    if (near(lamp.x, lamp.y, 0, 0, before)) add(alongX ? lamp.x : lamp.y, LAMP, height - LAMP, height + LAMP);
  }
  return taken;
}

/** Where `item` can hang clear of everything: on the wall `from` is on, or the next one round where that has
 *  no room; null in a room with no such place. In the free stretch nearest `from`, as near it as can be, or
 *  with `centred` in the stretch's middle. */
export function freeWallSpot(config: RoomMapConfig, item: Hanging, from: { x: number; y: number }, centred = false): { x: number; y: number } | null {
  const start = anchorWallItem({ ...from, width: item.width }, config);
  if (!start) return null;
  const corners = resolveRoomFootprint(config);
  const reach = item.width / 2 + (item.opening ? BETWEEN_OPENINGS : GAP);
  for (let turn = 0; turn < corners.length; turn++) {
    // From the TV wall to the left one first: the room is seen from its other two, which are cut away.
    const edge = (start.edge - turn + corners.length) % corners.length;
    const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
    const alongX = a.y === b.y;
    const [lo, hi] = alongX ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] : [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    const at = alongX ? a.y : a.x;
    const near = turn === 0 ? start.centre : (lo + hi) / 2;
    const taken = takenOn(config, edge, alongX, at, item)
      .filter((t) => t.low < item.bottomMeters + item.heightMeters && t.high > item.bottomMeters)
      .sort((p, q) => p.from - q.from);
    let best: { along: number; off: number } | null = null;
    let free = lo;
    for (const { from: next, to } of [...taken, { from: hi, to: hi }]) {
      const [first, last] = [free + reach, next - reach];
      free = Math.max(free, to);
      if (last < first - 1e-9) continue;
      const nearest = Math.min(Math.max(near, first), last);
      const off = Math.abs(nearest - near);
      if (best && off > best.off + 1e-6) continue;
      const middle = (first + last) / 2;
      const along = !centred ? nearest : near < first ? Math.min(middle, first + FURTHEST) : near > last ? Math.max(middle, last - FURTHEST) : middle;
      best = { along: Math.round(along * 100) / 100, off };
    }
    if (best) return alongX ? { x: best.along, y: at } : { x: at, y: best.along };
  }
  return null;
}

/** A window as something to find room for, its curtains with it, or a door with the way to it. */
export const openingHanging = (item: Unplaced<Opening>): Hanging =>
  item.kind === STRUCTURE_KINDS.DOOR
    ? { width: item.width, bottomMeters: 0, heightMeters: item.heightMeters, opening: true, before: item.width }
    : { width: 2 * curtainHalf(item, item.width), bottomMeters: item.sillMeters, heightMeters: item.heightMeters, opening: true };

/** Where a copy of `item` goes: the free wall nearest it. Where none is free of furniture a window or a door goes over
 *  that, and a picture over its original; null for an opening no wall has a stretch for. */
export function copySpot(config: RoomMapConfig, item: WallItem): RoomCorner | null {
  if (item.kind === STRUCTURE_KINDS.PICTURE) return freeWallSpot(config, item, item) ?? { x: item.x, y: item.y };
  const free = freeWallSpot(config, openingHanging(item), item);
  if (free) return free;
  const own = anchorWallItem(item, config);
  const walls = resolveRoomFootprint(config).length;
  for (let turn = 0; own && turn < walls; turn++) {
    const on = openingOn(config, { ...item, id: "" }, (own.edge - turn + walls) % walls, own.centre);
    if (on) return pointOn(on);
  }
  return null;
}

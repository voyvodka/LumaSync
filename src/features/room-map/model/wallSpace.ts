// The free stretch of wall a picture is hung on, or a window or a door is set in.
import { baseOf, classifyFurniture, drawnTop, type FurnitureModel } from "@/features/room-view/model/furnitureModel";
import { curtainRun } from "@/features/room-view/model/curtains";
import { coveredPieces } from "@/features/room-view/model/deskPlan";
import { pictureDrawn } from "@/features/room-view/model/pictureDrawn";
import { screenReach } from "@/features/room-view/model/screenFrame";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type RoomMapConfig, resolveRoomFootprint, resolveStripWrap, type RoomCorner, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";
import { everySegment } from "./hueLamps";
import { lightHeightMetres } from "./lightSeat";
import { BETWEEN_OPENINGS, type Opening, type Unplaced } from "./openings";
import { coveredHalf } from "./pieceGeometry";
import { anchorWallItem, DOOR_CASING_M } from "./roomStructures";
import { drawnStripPath } from "./stripPath";

/** Left between a picture and what is beside it. */
export const GAP = 0.08;
/** How far off what is beside it a centred one goes, along a very long wall. */
const FURTHEST = 0.6;
/** A piece this near a wall stands against it. */
const AGAINST = 0.15;
const LAMP = 0.1;
/** To each side of a strip's line, for the light it throws. */
const TAPE = 0.05;
/** How much nearer another place has to be, and how much more than room enough it has to have, for one shown already to
 *  be left for it: a hand that trembles over the border moves nothing. */
const NEARER = 0.15;
const TO_SPARE = 0.05;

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

type Models = ReadonlyMap<string, FurnitureModel>;

/** Half of the wall a window takes, its curtains with it. */
export const curtainHalf = (window: Pick<WindowStructure, "curtains">, width: number) => (window.curtains ? curtainRun(window, width, width, width).rod.to : width / 2);

/** What hangs on wall `edge` or stands before it, along the wall and up it. */
function takenOn(config: RoomMapConfig, models: Models, edge: number, alongX: boolean, at: number, { opening = false, before = AGAINST }: Pick<Hanging, "opening" | "before">): Taken[] {
  const taken: Taken[] = [];
  const add = (middle: number, half: number, low: number, high: number) => taken.push({ from: middle - half, to: middle + half, low, high });
  for (const s of resolveRoomStructures(config)) {
    const on = isWallStructure(s) ? anchorWallItem(s, config) : null;
    if (!on || on.edge !== edge || !isWallStructure(s)) continue;
    if (opening && s.kind !== STRUCTURE_KINDS.PICTURE) {
      add(on.centre, s.kind === STRUCTURE_KINDS.WINDOW ? curtainHalf(s, on.width) : on.width / 2, 0, Number.POSITIVE_INFINITY);
    } else if (s.kind === STRUCTURE_KINDS.WINDOW) {
      add(on.centre, curtainHalf(s, on.width), s.curtains ? 0 : s.sillMeters, s.sillMeters + s.heightMeters + 0.1);
    } else if (s.kind === STRUCTURE_KINDS.DOOR) add(on.centre, on.width / 2, 0, s.heightMeters + DOOR_CASING_M);
    else {
      const { bottomMeters, heightMeters } = s.kind === STRUCTURE_KINDS.PICTURE ? pictureDrawn(config, s, models) : s;
      add(on.centre, on.width / 2, bottomMeters, bottomMeters + heightMeters);
    }
  }
  const near = (x: number, y: number, hx: number, hy: number, reach: number) => Math.abs((alongX ? y : x) - at) < (alongX ? hy : hx) + reach;
  for (const f of config.furniture.flatMap(coveredPieces)) {
    const model = models.get(f.id);
    if (!model || model.kind === "rug") continue;
    const [x, y] = [f.x + f.width / 2, f.y + f.height / 2];
    const { hx, hy } = coveredHalf({ w: f.width, h: f.height, r: f.rotation ?? 0 });
    if (near(x, y, hx, hy, before)) add(alongX ? x : y, alongX ? hx : hy, baseOf(model), baseOf(model) + drawnTop(f, model));
  }
  const screen = screenHold(config, models);
  const covers = screen && screenReach(screen.width, screen.turn ?? 0);
  if (screen && covers && near(screen.x, screen.y, covers.x, covers.y, 0.4)) {
    add(alongX ? screen.x : screen.y, Math.max(alongX ? covers.x : covers.y, 0.1), screen.mount - screen.height / 2, screen.mount + screen.height / 2);
  }
  const { widthMeters, depthMeters } = config.dimensions;
  for (const channel of everySegment(config)) {
    const lamp = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
    const height = lightHeightMetres(channel, config);
    if (near(lamp.x, lamp.y, 0, 0, before)) add(alongX ? lamp.x : lamp.y, LAMP, height - LAMP, height + LAMP);
  }
  // Hung over one, a picture would stand in its light.
  for (const strip of opening ? [] : config.usbStrips) {
    if (resolveStripWrap(strip)) continue;
    drawnStripPath(config, strip).forEach((b, i, path) => {
      const a = path[Math.max(i - 1, 0)]!;
      if (![a, b].every((p) => near(p.x, p.y, 0, 0, AGAINST))) return;
      const [from, to] = alongX ? [a.x, b.x] : [a.y, b.y];
      add((from + to) / 2, Math.abs(to - from) / 2 + TAPE, Math.min(a.z, b.z) - TAPE, Math.max(a.z, b.z) + TAPE);
    });
  }
  return taken;
}

/** A free part of a wall, as where the middle of what is to hang there can be. */
export interface Stretch {
  edge: number;
  alongX: boolean;
  at: number;
  first: number;
  last: number;
}

/** The free parts of wall `edge` for `item`, from its one end to the other. */
export function stretchesOn(config: RoomMapConfig, item: Hanging, edge: number, models: Models = classifyFurniture(config)): Stretch[] {
  const corners = resolveRoomFootprint(config);
  const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
  const alongX = a.y === b.y;
  const [lo, hi] = alongX ? [Math.min(a.x, b.x), Math.max(a.x, b.x)] : [Math.min(a.y, b.y), Math.max(a.y, b.y)];
  const at = alongX ? a.y : a.x;
  const reach = item.width / 2 + (item.opening ? BETWEEN_OPENINGS : GAP);
  const { bottomMeters: low, heightMeters } = item.opening ? item : pictureDrawn(config, item, models);
  const taken = takenOn(config, models, edge, alongX, at, item)
    .filter((t) => t.low < low + heightMeters && t.high > low)
    .sort((p, q) => p.from - q.from);
  const stretches: Stretch[] = [];
  let free = lo;
  for (const { from: next, to } of [...taken, { from: hi, to: hi }]) {
    const [first, last] = [free + reach, next - reach];
    free = Math.max(free, to);
    if (last >= first - 1e-6) stretches.push({ edge, alongX, at, first, last: Math.max(first, last) });
  }
  return stretches;
}

/** Where `item` can hang clear of everything: on the wall `from` is on, or the next one round where that has
 *  no room; null in a room with no such place. In the free stretch nearest `from`, as near it as can be, or
 *  with `centred` in the stretch's middle. `shown` is where it was put a moment ago, as what it makes way for is carried. */
export function freeWallSpot(
  config: RoomMapConfig,
  item: Hanging,
  from: RoomCorner,
  { centred = false, shown, models = classifyFurniture(config) }: { centred?: boolean; shown?: RoomCorner; models?: Models } = {},
): RoomCorner | null {
  const start = anchorWallItem({ ...from, width: item.width }, config);
  if (!start) return null;
  const corners = resolveRoomFootprint(config);
  const nearOn = (edge: number) => {
    const [a, b] = [corners[edge]!, corners[(edge + 1) % corners.length]!];
    return edge === start.edge ? start.centre : a.y === b.y ? (a.x + b.x) / 2 : (a.y + b.y) / 2;
  };
  const offOf = ({ first, last }: Stretch, near: number) => Math.abs(Math.min(Math.max(near, first), last) - near);
  const nearest = (stretches: readonly Stretch[], near: number) =>
    stretches.reduce<Stretch | undefined>((best, one) => (best && offOf(one, near) > offOf(best, near) + 1e-6 ? best : one), undefined);

  let best: Stretch | undefined;
  for (let turn = 0; turn < corners.length && !best; turn++) {
    // From the TV wall to the left one first: the room is seen from its other two, which are cut away.
    const edge = (start.edge - turn + corners.length) % corners.length;
    best = nearest(stretchesOn(config, item, edge, models), nearOn(edge));
  }
  if (!best) return null;
  const on = shown && anchorWallItem({ ...shown, width: item.width }, config);
  const held = on && nearest(stretchesOn(config, item, on.edge, models), on.centre);
  if (held && !(best.last - best.first >= TO_SPARE && (held.edge !== best.edge || offOf(best, nearOn(best.edge)) < offOf(held, nearOn(held.edge)) - NEARER))) best = held;

  const { alongX, at, first, last } = best;
  const near = nearOn(best.edge);
  const middle = (first + last) / 2;
  const centre = !centred ? Math.min(Math.max(near, first), last) : near < first ? Math.min(middle, first + FURTHEST) : near > last ? Math.max(middle, last - FURTHEST) : middle;
  const along = Math.round(centre * 100) / 100;
  return alongX ? { x: along, y: at } : { x: at, y: along };
}

/** A window as something to find room for, its curtains with it, or a door with the way to it. */
export const openingHanging = (item: Unplaced<Opening>): Hanging =>
  item.kind === STRUCTURE_KINDS.DOOR
    ? { width: item.width, bottomMeters: 0, heightMeters: item.heightMeters, opening: true, before: item.width }
    : { width: 2 * curtainHalf(item, item.width), bottomMeters: item.sillMeters, heightMeters: item.heightMeters, opening: true };

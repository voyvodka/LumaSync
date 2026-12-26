// A Hue light set down in the room sits on what is there: moved onto a desk it stands on the desk,
// moved off it, back on the floor. The 3D room draws a lamp on the piece under it; this keeps the
// stored height, which the stream and room-aware sampling read, in step with it.
import { coveredRects } from "@/features/room-view/model/deskPlan";
import { baseOf, classifyFurniture, drawnTop, type FurnitureModel, pieceAt, placedSurfaceTop } from "@/features/room-view/model/furnitureModel";
import { tvMountHeight } from "@/features/room-view/model/roomSpace";
import { turnedAbout } from "@/features/room-view/model/screenFrame";
import { type FurniturePlacement, type HueChannelPlacement, resolveFurnitureTop, type RoomCorner, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { hueChannelZRange, hueToMetres, hueToPlanMetres, metresToHue, moveHueChannelToWorld, planMetresToHue, resolveHueChannelWorld, resolveHueChannelWorldZ, setHueChannelWorldZ } from "./hueChannelPosition";
import { reachDown, turnedLamp } from "./hueLamps";
import { furnitureObjectId } from "./objectId";

/** How far above a top a light still counts as standing on it: a Play bar's middle, a Go's dome. */
export const SITTING_METRES = 0.15;
export interface Seat {
  item: FurniturePlacement;
  top: number;
}

/** The highest piece top under a plan point, in metres, or `null` over the floor. */
export function pieceUnder(
  config: RoomMapConfig,
  x: number,
  y: number,
  models: ReadonlyMap<string, FurnitureModel> = classifyFurniture(config),
): Seat | null {
  return pieceAt(config.furniture, models, x, y);
}

/** The light's height in metres above the floor; the screen's while its own is not known, as the 3D
 *  room draws it and the stream samples it. */
export function lightHeightMetres(channel: HueChannelPlacement, { zones, dimensions, tvAnchor }: Pick<RoomMapConfig, "zones" | "dimensions" | "tvAnchor">): number {
  return channel.zOrigin ? hueToMetres(resolveHueChannelWorldZ(channel, zones), dimensions.heightMeters) : tvMountHeight(tvAnchor, dimensions);
}

/** `channel` at `metres` above the floor, written to whichever height field is live. */
export function atHeightMetres(channel: HueChannelPlacement, config: RoomMapConfig, metres: number): HueChannelPlacement {
  return setHueChannelWorldZ(channel, config.zones, metresToHue(metres, config.dimensions.heightMeters));
}

function seatOf(channel: HueChannelPlacement, config: RoomMapConfig, models: ReadonlyMap<string, FurnitureModel>): number {
  const { widthMeters, depthMeters } = config.dimensions;
  const plan = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), widthMeters, depthMeters);
  return pieceUnder(config, plan.x, plan.y, models)?.top ?? 0;
}

/** `after` — `before` moved on the plan — at the height it lands at: one standing on a surface goes on
 *  standing on the new one, the same distance up; one the new piece would swallow rises onto its top.
 *  A light hung in the air above both keeps its height. */
export function seatMovedLight(before: HueChannelPlacement, after: HueChannelPlacement, config: RoomMapConfig): HueChannelPlacement {
  const models = classifyFurniture(config);
  const from = seatOf(before, config, models);
  const to = seatOf(after, config, models);
  if (from === to) return after;
  // A lamp of several zones stands on the lowest of them.
  const down = reachDown(before, config);
  const foot = lightHeightMetres(before, config) - down;
  const above = foot - from;
  if (above <= SITTING_METRES) return atHeightMetres(after, config, to + Math.max(above, 0) + down);
  if (foot < to) return atHeightMetres(after, config, to + down);
  return after;
}

type Models = ReadonlyMap<string, FurnitureModel>;
/** A shade is this high over the foot of a lamp for a table, and a slim one for a table reaches as far. */
const TALL_SITTING_METRES = 0.35;
/** Nearer the ceiling than this a light hangs from it. */
const HANGING_METRES = 0.65;

/** Whether a plan point is over what the piece covers: not over the open corner of an L. */
export function isOver(piece: FurniturePlacement, at: RoomCorner): boolean {
  const middle = { x: piece.x + piece.width / 2, y: piece.y + piece.height / 2 };
  const own = turnedAbout(middle, -(piece.rotation ?? 0))(at);
  return coveredRects(piece).some((r) => Math.abs(own.x - middle.x - r.x) <= r.hw && Math.abs(own.y - middle.y - r.y) <= r.hd);
}

/** The top a lamp can stand on, or null for a piece with none. A computer and a speaker have one too, though a hand that
 *  moves a lamp never lets it down there: they are too small to be met by chance. */
export function lampTopOf(piece: FurniturePlacement, models: Models): number | null {
  const model = models.get(piece.id);
  if (!model || model.kind === "monitor" || model.kind === "rug" || model.kind === "plant") return null;
  if (model.kind === "computer" || model.kind === "speaker") return baseOf(model) + drawnTop(piece, model);
  const top = placedSurfaceTop(model, resolveFurnitureTop(piece));
  return top < 0.05 ? null : top;
}

const planOf = (lamp: HueChannelPlacement, config: RoomMapConfig): RoomCorner =>
  hueToPlanMetres(resolveHueChannelWorld(lamp, config.zones), config.dimensions.widthMeters, config.dimensions.depthMeters);

/** The piece a lamp stands on, the highest of several; null over the floor, in the air and on a wall, and for one whose
 *  height nobody knows. */
export function lampSeat(lamp: HueChannelPlacement, config: RoomMapConfig, models: Models): Seat | null {
  if (!lamp.zOrigin) return null;
  const at = planOf(lamp, config);
  const foot = lightHeightMetres(lamp, config) - reachDown(lamp, config);
  const reach = lamp.fixture === "tableLamp" || lamp.fixture === "signe" ? TALL_SITTING_METRES : SITTING_METRES;
  let best: Seat | null = null;
  for (const item of config.furniture) {
    const top = isOver(item, at) ? lampTopOf(item, models) : null;
    if (top !== null && foot > top - SITTING_METRES && foot <= top + reach && (!best || top > best.top)) best = { item, top };
  }
  return best;
}

/** The lamps that stand on one of `carried`, or on what stands there, and go where it goes. A locked one stays, and one in
 *  a zone is where its zone is. */
export function lampsOn(config: RoomMapConfig, carried: Pick<ReadonlySet<string>, "has">, models?: Models): HueChannelPlacement[] {
  if (config.hueChannels.length === 0 || !config.furniture.some((f) => carried.has(furnitureObjectId(f.id)))) return [];
  const all = models ?? classifyFurniture(config);
  const goes = ({ id, locked }: FurniturePlacement): boolean => {
    if (locked) return false;
    const model = all.get(id);
    return carried.has(furnitureObjectId(id)) || (model !== undefined && "on" in model && typeof model.on === "string" && carried.has(model.on));
  };
  return config.hueChannels.filter((lamp) => {
    if (lamp.locked || hueChannelZRange(lamp, config.zones).zone) return false;
    const seat = lampSeat(lamp, config, all);
    return seat !== null && goes(seat.item);
  });
}

/** `lamps` where `to` has them, turned by `degrees` with what they stand on. */
export function lampsBrought(config: RoomMapConfig, lamps: readonly HueChannelPlacement[], to: (at: RoomCorner) => RoomCorner, degrees: number): HueChannelPlacement[] {
  const { widthMeters, depthMeters } = config.dimensions;
  return config.hueChannels.map((lamp) => {
    if (!lamps.includes(lamp)) return lamp;
    const at = to(planOf(lamp, config));
    const { x, y } = planMetresToHue(at.x, at.y, widthMeters, depthMeters);
    const moved = moveHueChannelToWorld(degrees === 0 ? lamp : turnedLamp(lamp, degrees, config), config.zones, x, y);
    return degrees !== 0 && lamp.facing != null ? { ...moved, facing: (((lamp.facing + degrees) % 360) + 360) % 360 } : moved;
  });
}

/** The lamps of `before` as high over what they stand on as they were, once `furniture` has another top: raised, lower or
 *  another model. The very list where none of them goes. */
export function lampsLifted(before: RoomMapConfig, furniture: readonly FurniturePlacement[]): HueChannelPlacement[] {
  if (before.hueChannels.length === 0) return before.hueChannels;
  const after = { ...before, furniture: [...furniture] };
  const [was, is] = [classifyFurniture(before), classifyFurniture(after)];
  const lifted = before.hueChannels.map((lamp) => {
    const seat = lamp.locked || hueChannelZRange(lamp, before.zones).zone ? null : lampSeat(lamp, before, was);
    const now = seat && furniture.find((f) => f.id === seat.item.id);
    const top = now && isOver(now, planOf(lamp, before)) ? lampTopOf(now, is) : null;
    if (!seat || top === null || Math.abs(top - seat.top) < 1e-6) return lamp;
    return atHeightMetres(lamp, before, Math.min(lightHeightMetres(lamp, before) + top - seat.top, before.dimensions.heightMeters));
  });
  return lifted.every((lamp, i) => lamp === before.hueChannels[i]) ? before.hueChannels : lifted;
}

/** A light of the room under a ceiling of another height. A light is kept as a share of the ceiling's height, so with the
 *  ceiling alone one on a desk rose off it: one that stands keeps its metres, and one that hangs stays as far below the
 *  ceiling. A height that is the bridge's own is the bridge's to say, unless the lamp stands on a piece. */
export function underCeiling(lamp: HueChannelPlacement, before: RoomMapConfig, ceiling: number, models: Models): HueChannelPlacement {
  const was = before.dimensions.heightMeters;
  if (was === ceiling || !lamp.zOrigin || hueChannelZRange(lamp, before.zones).zone) return lamp;
  const stands = lampSeat(lamp, before, models) !== null;
  if (!stands && lamp.zOrigin !== "user") return lamp;
  const height = lightHeightMetres(lamp, before);
  const hangs = !stands && was - height <= HANGING_METRES;
  return setHueChannelWorldZ(lamp, before.zones, metresToHue(Math.min(Math.max(hangs ? ceiling - (was - height) : height, 0), ceiling), ceiling));
}

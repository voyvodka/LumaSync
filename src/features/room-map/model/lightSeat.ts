// A Hue light set down in the room sits on what is there: moved onto a desk it stands on the desk,
// moved off it, back on the floor. The 3D room draws a lamp on the piece under it; this keeps the
// stored height, which the stream and room-aware sampling read, in step with it.
import { classifyFurniture, type FurnitureModel, pieceAt } from "@/features/room-view/model/furnitureModel";
import { tvMountHeight } from "@/features/room-view/model/roomSpace";
import type { FurniturePlacement, HueChannelPlacement, RoomMapConfig } from "@/shared/contracts/roomMap";

import { hueToMetres, hueToPlanMetres, metresToHue, resolveHueChannelWorld, resolveHueChannelWorldZ, setHueChannelWorldZ } from "./hueChannelPosition";
import { reachUpDown } from "./hueLamps";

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
  const { down } = reachUpDown(before, config);
  const foot = lightHeightMetres(before, config) - down;
  const above = foot - from;
  if (above <= SITTING_METRES) return atHeightMetres(after, config, to + Math.max(above, 0) + down);
  if (foot < to) return atHeightMetres(after, config, to + down);
  return after;
}

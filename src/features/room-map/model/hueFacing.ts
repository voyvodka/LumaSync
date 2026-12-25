// Which way a one-sided Hue light faces while none is stored, as the 3D room draws it.
import { nearestWallFacingDegrees } from "@/features/room-view/model/roomOutline";
import { type HueChannelPlacement, type RoomMapConfig, resolveRoomFootprint } from "@/shared/contracts/roomMap";

import { hueToPlanMetres, resolveHueChannelWorld } from "./hueChannelPosition";

/** The facing an unset light takes: toward the wall it stands nearest. */
export function autoHueFacing(channel: HueChannelPlacement, config: RoomMapConfig): number {
  const { widthMeters: w, depthMeters: d } = config.dimensions;
  const plan = hueToPlanMetres(resolveHueChannelWorld(channel, config.zones), w, d);
  const footprint = resolveRoomFootprint(config);
  return nearestWallFacingDegrees(plan.x, plan.y, w, d, footprint.length > 4 ? footprint : null);
}

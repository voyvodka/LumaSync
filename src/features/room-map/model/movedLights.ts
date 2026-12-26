import { differingChannelIds, toSyncSnapshot } from "@/features/hue/model/hueSyncState";
import { type HueChannelPlacement, isSameHueChannel, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { detachHueChannel } from "./hueChannelPosition";
import { segmentsOf } from "./hueLamps";

type Lit = Pick<RoomMapConfig, "hueChannels" | "zones" | "dimensions">;

/** How many lights Devices would no longer call the same as the bridge's, had they been: by its own test, so
 *  the stretch of a zone's numbers is not one, and a light the bridge has no id for is none of its. One in a
 *  zone is read through it: its own `x` and `y` stay behind when the zone is dragged. */
export function movedLights(before: Lit, after: Lit): number {
  const channels = before.hueChannels.flatMap((light) => segmentsOf(light, before));
  const moved = (light: HueChannelPlacement) => {
    const was = channels.find((known) => isSameHueChannel(known, light));
    return was !== undefined && differingChannelIds([detachHueChannel(light, after.zones)], toSyncSnapshot([detachHueChannel(was, before.zones)])).length > 0;
  };
  return after.hueChannels.filter((light) => segmentsOf(light, after).some(moved)).length;
}

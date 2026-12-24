import { differingChannelIds, toSyncSnapshot } from "@/features/hue/model/hueSyncState";
import { type HueChannelPlacement, isSameHueChannel } from "@/shared/contracts/roomMap";

/** How many lights Devices would no longer call the same as the bridge's, had they been: by its own test, so
 *  the stretch of a zone's numbers is not one, and a light the bridge has no id for is none of its. */
export function movedLights(before: readonly HueChannelPlacement[], after: readonly HueChannelPlacement[]): number {
  return after.filter((light) => {
    const was = before.find((known) => isSameHueChannel(known, light));
    return was !== undefined && differingChannelIds([light], toSyncSnapshot([was])).length > 0;
  }).length;
}

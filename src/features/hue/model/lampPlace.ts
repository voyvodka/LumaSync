import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { LightArea } from "@/shared/contracts/lightAreas";
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement } from "@/shared/contracts/roomMap";

import { SAME_POSITION } from "./hueSyncState";

/** Where a lamp's colour is from: the part of the picture set by hand, its place in the room, or the one the bridge has. */
export type LampPlace = "byHand" | "room" | "bridge";

/** The room keeps a record of every lamp, taken from the bridge as it is first read: it is the room's own place once it
 *  says something else than the bridge. */
function standsInRoom(channel: HueAreaChannelInfo, light: HueChannelPlacement): boolean {
  if (light.zoneId || light.zOrigin === HUE_CHANNEL_HEIGHT_ORIGIN.USER) return true;
  const { positionX, positionY, bridgePositionX = positionX, bridgePositionY = positionY } = channel;
  return Math.abs(light.x - bridgePositionX) > SAME_POSITION || Math.abs(light.y - bridgePositionY) > SAME_POSITION;
}

/** `areas`: what Rust says of the lamps, which has none where it cannot read the room and goes by the bridge. */
export function lampPlaceOf(
  parts: readonly { channel: HueAreaChannelInfo; light: HueChannelPlacement }[],
  areas: ReadonlyMap<number, LightArea>,
): LampPlace {
  if (parts.some(({ channel }) => areas.get(channel.channelId)?.lookAt)) return "byHand";
  return parts.some(({ channel, light }) => areas.has(channel.channelId) && standsInRoom(channel, light)) ? "room" : "bridge";
}

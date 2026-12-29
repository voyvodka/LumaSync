import type { HueAreaChannelInfo, HueChannelPlacementOverride } from "@/shared/contracts/hue";
import type { LightArea } from "@/shared/contracts/lightAreas";
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement } from "@/shared/contracts/roomMap";

import { SAME_POSITION } from "./hueSyncState";

/** Where a lamp's colour is from: the part of the picture set by hand, its place in the room, or the one the bridge has. */
export type LampPlace = "byHand" | "room" | "bridge";

type Synced = readonly HueChannelPlacementOverride[] | undefined;

const differs = (a: number, b: number) => Math.abs(a - b) > SAME_POSITION;

/** The room keeps a record of every lamp, taken from the bridge as it is first read: it is the room's own place once it
 *  says something else than the bridge. */
function standsInRoom(channel: HueAreaChannelInfo, light: HueChannelPlacement, synced: Synced): boolean {
  const { channelId, positionX, positionY, positionZ, bridgePositionX = positionX, bridgePositionY = positionY } = channel;
  if (light.zoneId || differs(light.x, bridgePositionX) || differs(light.y, bridgePositionY)) return true;
  // A running stream lists the room's height over the bridge's, which only the last read without one has.
  const bridgeZ = channel.bridgePositionX === undefined ? positionZ : synced?.find((one) => one.channelId === channelId)?.positionZ;
  if (bridgeZ == null) return light.zOrigin === HUE_CHANNEL_HEIGHT_ORIGIN.USER;
  return light.zOrigin != null && differs(light.z, bridgeZ);
}

/** `areas`: what Rust says of the lamps. */
export function lampPlaceOf(
  parts: readonly { channel: HueAreaChannelInfo; light: HueChannelPlacement }[],
  areas: ReadonlyMap<number, LightArea>,
  synced: Synced,
): LampPlace {
  if (parts.some(({ channel }) => areas.get(channel.channelId)?.lookAt)) return "byHand";
  return parts.some(({ channel, light }) => standsInRoom(channel, light, synced)) ? "room" : "bridge";
}

import type { HueChannelPlacement, HueZone, RoomMapConfig } from "@/shared/contracts/roomMap";
import { findHueChannel, hueChannelsForArea, replaceHueChannel } from "@/shared/contracts/roomMap";

import { brandOf } from "./brandLamps";

/** A `hue-<index>` object id carries no area, so every read and write keyed on
 *  it has to go through the area the editor is showing — `channelIndex` alone
 *  also matches the same-numbered channel of every other area. See
 *  docs/architecture/room-map.md. `null` means no area is known yet. */
export function scopeHueChannels(
  channels: HueChannelPlacement[],
  areaId: string | null,
): HueChannelPlacement[] {
  return areaId ? hueChannelsForArea(channels, areaId) : channels;
}

const othersOf = new WeakMap<HueChannelPlacement[], HueChannelPlacement[]>();

/** The lamps of other brands alone, which are of no area; the same list for the same lights. */
function ofOthers(channels: HueChannelPlacement[]): HueChannelPlacement[] {
  const others = othersOf.get(channels) ?? channels.filter((light) => brandOf(light) !== null);
  othersOf.set(channels, others);
  return others;
}
const NO_ZONES: HueZone[] = [];

/** The lights the room shows. With a bridge but no area chosen it is no Hue light: every area's at once stood over
 *  each other. Without a bridge there is no area to choose, and the places kept are all there is to see. */
export function lightsOnShow(channels: HueChannelPlacement[], areaId: string | null, bridgeConfigured: boolean): HueChannelPlacement[] {
  return areaId === null && bridgeConfigured ? ofOthers(channels) : scopeHueChannels(channels, areaId);
}

/** The room with those lights alone, as it is shown. */
export function roomOnShow(config: RoomMapConfig, areaId: string | null, bridgeConfigured: boolean): RoomMapConfig {
  const hueChannels = lightsOnShow(config.hueChannels, areaId, bridgeConfigured);
  return hueChannels === config.hueChannels ? config : { ...config, hueChannels };
}

/** The zones the room shows, by the same rule. */
export function zonesOnShow(zones: HueZone[], areaId: string | null, bridgeConfigured: boolean): HueZone[] {
  if (areaId) return zones.filter((zone) => zone.entertainmentAreaId === areaId);
  return bridgeConfigured ? NO_ZONES : zones;
}

export function findScopedHueChannel(
  channels: HueChannelPlacement[],
  areaId: string | null,
  channelIndex: number,
): HueChannelPlacement | undefined {
  return findHueChannel(scopeHueChannels(channels, areaId), channelIndex);
}

/** Rewrite one channel of the viewed area, leaving every other area's alone. */
export function updateScopedHueChannel(
  channels: HueChannelPlacement[],
  areaId: string | null,
  channelIndex: number,
  update: (channel: HueChannelPlacement) => HueChannelPlacement,
): HueChannelPlacement[] {
  const target = findScopedHueChannel(channels, areaId, channelIndex);
  return target ? replaceHueChannel(channels, update(target)) : channels;
}

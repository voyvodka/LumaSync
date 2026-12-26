import type { HueChannelPlacement, HueZone, ZoneRelativePosition } from "@/shared/contracts/roomMap";
import { clamp } from "@/shared/lib/math";

import { brandOf } from "./brandLamps";
import { cubesOf, placesOf } from "./hueLamps";

/** Where it lands in the zone, so it joins at the spot it was dropped on; the smallest zone wins.
 *  Only a zone whose cube holds it at its height takes it: joining one that does not would cut its height. A lamp
 *  goes in with every one of its zones or not at all, since a join would shift it to fit. */
export function zoneDrop(channel: HueChannelPlacement, zones: readonly HueZone[]): { zoneId: string; at: ZoneRelativePosition } | null {
  if (cubesOf(channel).length > 0 || brandOf(channel)) return null;
  const area = channel.entertainmentAreaId;
  const places = placesOf(channel, zones);
  let zone: HueZone | null = null;
  for (const z of zones) {
    if (area && z.entertainmentAreaId !== area) continue;
    const isOut = ({ x, y, z: up }: (typeof places)[number]) =>
      Math.abs(x - z.centerX) > Math.abs(z.scaleX) || Math.abs(y - z.centerY) > Math.abs(z.scaleY) || Math.abs(up - z.centerZ) > Math.abs(z.scaleZ);
    if (places.some(isOut)) continue;
    if (!zone || Math.abs(z.scaleX * z.scaleY) < Math.abs(zone.scaleX * zone.scaleY)) zone = z;
  }
  if (!zone) return null;
  const rel = (value: number, centre: number, scale: number) => (scale === 0 ? 0 : clamp((value - centre) / scale, -1, 1));
  return {
    zoneId: zone.id,
    at: { x: rel(channel.x, zone.centerX, zone.scaleX), y: rel(channel.y, zone.centerY, zone.scaleY), z: rel(channel.z, zone.centerZ, zone.scaleZ) },
  };
}

/** Only drawn zones take a light: a hidden one took it unseen. */
export function dropZones(zones: readonly HueZone[], activeZoneId: string | null, showAll: boolean): readonly HueZone[] {
  return showAll ? zones : zones.filter((zone) => zone.id === activeZoneId);
}

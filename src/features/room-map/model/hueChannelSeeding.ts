// Where a live bridge channel meets its persisted placement. Two surfaces do
// this now — the Devices panel and the room map — and a second implementation
// is how they would start disagreeing about which channel is which.

import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueZone } from "@/shared/contracts/roomMap";
import { HUE_CHANNEL_HEIGHT_ORIGIN, findHueChannel, isSameHueChannel } from "@/shared/contracts/roomMap";

import { NO_LIGHTS_KEY, onlySharing } from "./hueLightKey";
import {
  isOutsideRoom,
  moveHueChannelToWorld,
  resolveHueChannelWorld,
  resolveHueChannelWorldZ,
  setHueChannelWorldZ,
} from "./hueChannelPosition";

/** The record of the light behind a channel: by its key, else by a lamp they share, else by its number,
 *  unless that record is known to be another light's or none's. */
function placementOf(ch: HueAreaChannelInfo, placements: readonly HueChannelPlacement[]): HueChannelPlacement | undefined {
  const own = ch.lightKey ? (placements.find((light) => light.lightKey === ch.lightKey) ?? onlySharing(ch.lightKey, placements)) : undefined;
  if (own) return own;
  const numbered = findHueChannel(placements, ch.index);
  return numbered?.lightKey === NO_LIGHTS_KEY || (numbered?.lightKey && ch.lightKey) ? undefined : numbered;
}

/** The saved record for a bridge channel, or a fresh one seeded from the bridge.
 *  Returning the whole record is the point — handing back a `{x,y,z}` triple is
 *  what let callers rebuild a four-field literal and drop `zoneId`. */
export function resolveChannelPlacement(
  ch: HueAreaChannelInfo,
  placements: readonly HueChannelPlacement[],
  zones: readonly HueZone[],
): HueChannelPlacement {
  const saved = placementOf(ch, placements);
  const named = ch.lightKey ? { lightKey: ch.lightKey } : {};
  // Stamped on both branches: this is the only place a placement meets the live
  // channel it belongs to, so it is the only place the bridge's own id can be
  // learned. Without it the write-back has nothing to address and refuses.
  if (!saved) {
    return {
      channelIndex: ch.index,
      channelId: ch.channelId,
      ...named,
      x: ch.positionX,
      y: ch.positionY,
      ...(ch.positionZ !== null
        ? { z: ch.positionZ, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE }
        : { z: 0, zOrigin: null }),
    };
  }
  // Editors work in world coordinates, so a bound channel's absolute pair is
  // refreshed from its zone before it is shown.
  return {
    ...saved,
    channelIndex: ch.index,
    channelId: ch.channelId,
    ...named,
    ...(isOutsideRoom(saved, zones) ? { x: ch.positionX, y: ch.positionY } : resolveHueChannelWorld(saved, zones)),
    z: resolveHueChannelWorldZ(saved, zones),
    ...legacyHeight(saved, ch),
  };
}

/** Take the bridge's position for a channel, height included when the bridge
 *  reports one, writing whichever fields are live — a zone-bound channel's
 *  `zoneRelativePosition` is re-derived, and clamps where its zone cannot
 *  reach the bridge's position. The height is stamped as the bridge's. */
export function adoptBridgePlacement(
  placement: HueChannelPlacement,
  ch: HueAreaChannelInfo,
  zones: readonly HueZone[],
): HueChannelPlacement {
  const moved = moveHueChannelToWorld(placement, zones, ch.positionX, ch.positionY);
  const placed =
    ch.positionZ === null
      ? moved
      : setHueChannelWorldZ(moved, zones, ch.positionZ, HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE);
  return { ...placed, channelId: ch.channelId };
}

/** Provenance for a record saved before heights were tracked. Seeding wrote
 *  `z: 0` for every channel, so a legacy `0` is a placeholder the bridge's own
 *  height may replace, while any other value was set by hand. A zone-bound
 *  record is left alone: its height is the zone's, not a seeded default.
 *  See docs/architecture/room-map.md. */
function legacyHeight(
  saved: HueChannelPlacement,
  ch: Pick<HueAreaChannelInfo, "positionZ">,
): Pick<HueChannelPlacement, "z" | "zOrigin"> | null {
  if (saved.zOrigin || saved.zoneId) return null;
  if (saved.z !== 0) return { z: saved.z, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER };
  if (ch.positionZ === null) return null;
  return { z: ch.positionZ, zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.BRIDGE };
}

/** `after` with the height settled of each light that an edit of `before` let go of its zone at one nobody knew. Left
 *  open, the next read of the bridge settles it by the same rule, and the room is another one though nobody touched it.
 *  `bridgeHeight` is null where the bridge has none, or was never heard. */
export function withFreedHeights(before: readonly HueChannelPlacement[], after: HueChannelPlacement[], bridgeHeight: (light: HueChannelPlacement) => number | null): HueChannelPlacement[] {
  let isSettled = false;
  const lights = after.map((light) => {
    if (light.zoneId || light.zOrigin || !before.some((was) => was.zoneId && isSameHueChannel(was, light))) return light;
    const height = legacyHeight(light, { positionZ: bridgeHeight(light) });
    isSettled ||= height !== null;
    return height ? { ...light, ...height } : light;
  });
  return isSettled ? lights : after;
}

export interface ChannelSeedResult {
  resolved: HueChannelPlacement[];
  /** True when the store is behind the bridge — a channel it has never seen,
   *  one saved before placements carried the bridge's id or the light's key, one stored outside the
   *  room, or one whose height provenance was just settled. */
  needsWrite: boolean;
}

/** Reconcile the bridge's channel list against what is stored. */
export function seedChannelPlacements(
  channels: readonly HueAreaChannelInfo[],
  placements: readonly HueChannelPlacement[],
  zones: readonly HueZone[],
): ChannelSeedResult {
  const resolved = channels.map((ch) => resolveChannelPlacement(ch, placements, zones));
  const needsWrite = resolved.some((p, i) => {
    const stored = placementOf(channels[i]!, placements);
    return (
      !stored ||
      stored.channelIndex !== p.channelIndex ||
      stored.channelId !== p.channelId ||
      stored.lightKey !== p.lightKey ||
      isOutsideRoom(stored, zones) ||
      (stored.zOrigin ?? null) !== (p.zOrigin ?? null)
    );
  });
  return { resolved, needsWrite };
}

/** Bridge ids the area currently reports. A stored placement whose `channelId`
 *  is missing here is a ghost — the light has left the area. */
export function liveChannelIdSet(channels: readonly HueAreaChannelInfo[]): Set<number> {
  return new Set(channels.map((ch) => ch.channelId));
}

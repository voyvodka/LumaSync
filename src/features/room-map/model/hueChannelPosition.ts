import type {
  HueChannelHeightOrigin,
  HueChannelPlacement,
  HueZone,
} from "@/shared/contracts/roomMap";
import { HUE_CHANNEL_HEIGHT_ORIGIN } from "@/shared/contracts/roomMap";

/** A channel carries two positions and only one is live: once `zoneId` is set,
 *  `zoneRelativePosition` wins and absolute `x`/`y` are leftovers the canvas
 *  ignores. Read and write through here. See docs/architecture/room-map.md. */

function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(-1, Math.min(1, value));
}

/** A Hue cube coordinate in [-1, 1] as metres along a room side of `roomSizeM`.
 *  x: -1 is the left wall, +1 the right. y: +1 is the TV wall (the canvas top),
 *  -1 the back wall behind the viewer. z: -1 is the floor, +1 the ceiling. */
export function hueToMetres(hueVal: number, roomSizeM: number): number {
  return ((hueVal + 1) / 2) * roomSizeM;
}

/** `hueToMetres` reversed, unclamped: each caller keeps its own limits. */
export function metresToHue(metres: number, roomSizeM: number): number {
  return (metres / roomSizeM) * 2 - 1;
}

/** A cube position as metres from the room's top-left corner on the plan, where the canvas draws
 *  the dot: x from the left wall, y from the TV wall. */
export function hueToPlanMetres(
  world: { x: number; y: number },
  roomWidthM: number,
  roomDepthM: number,
): { x: number; y: number } {
  return { x: hueToMetres(world.x, roomWidthM), y: hueToMetres(-world.y, roomDepthM) };
}

/** `hueToPlanMetres` reversed. */
export function planMetresToHue(
  x: number,
  y: number,
  roomWidthM: number,
  roomDepthM: number,
): { x: number; y: number } {
  return { x: (x / roomWidthM) * 2 - 1, y: 1 - (y / roomDepthM) * 2 };
}

/** The zone a channel is bound to, or `null` when it uses absolute placement. */
export function findBoundZone(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
): HueZone | null {
  if (!channel.zoneId) return null;
  return zones.find((z) => z.id === channel.zoneId) ?? null;
}

/** Where a light with no position of its own is drawn until the bridge gives one: the room's middle,
 *  where it can be seen and picked up. */
const UNPLACED = { x: 0, y: 0 };

/** The position the canvas paints — zone-derived when bound, absolute otherwise. */
export function resolveHueChannelWorld(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
): { x: number; y: number } {
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition) {
    return isOutsideRoom(channel, zones) ? { ...UNPLACED } : { x: channel.x, y: channel.y };
  }
  return {
    x: clampUnit(zone.centerX + zone.scaleX * channel.zoneRelativePosition.x),
    y: clampUnit(zone.centerY + zone.scaleY * channel.zoneRelativePosition.y),
  };
}

/** Whether an unbound channel stands outside the [-1, 1] cube, where no editor can put one: it has
 *  no position of its own, and the bridge's applies. `outside_room` in `hue_config.rs`. */
export function isOutsideRoom(channel: HueChannelPlacement, zones: readonly HueZone[]): boolean {
  if (findBoundZone(channel, zones) && channel.zoneRelativePosition) return false;
  return Math.abs(channel.x) > 1 + 1e-6 || Math.abs(channel.y) > 1 + 1e-6;
}

/** Move a channel to a world position, writing whichever field is live. A zero
 *  zone scale falls through to absolute rather than dividing into `Infinity`. */
export function moveHueChannelToWorld(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
  worldX: number,
  worldY: number,
): HueChannelPlacement {
  const x = clampUnit(worldX);
  const y = clampUnit(worldY);
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition || zone.scaleX === 0 || zone.scaleY === 0) {
    return { ...channel, x, y };
  }
  return {
    ...channel,
    // Keep the absolute pair in step so a later detach lands where the dot is.
    x,
    y,
    zoneRelativePosition: {
      ...channel.zoneRelativePosition,
      x: clampUnit((x - zone.centerX) / zone.scaleX),
      y: clampUnit((y - zone.centerY) / zone.scaleY),
    },
  };
}

/** Height the runtime reads. Rust resolves `center_z + scale_z * relative.z`
 *  for a bound channel, so the absolute `z` is a leftover there too. */
export function resolveHueChannelWorldZ(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
): number {
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition) return channel.z;
  return clampUnit(zone.centerZ + zone.scaleZ * channel.zoneRelativePosition.z);
}

/** The heights a channel can actually reach. Unbound, all of [-1, 1]; bound,
 *  only the zone's own vertical extent, since the relative z is clamped to
 *  [-1, 1] — a slider past it would move and change nothing. */
export function hueChannelZRange(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
): { min: number; max: number; zone: HueZone | null } {
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition) return { min: -1, max: 1, zone: null };
  const reach = Math.abs(zone.scaleZ);
  return { min: clampUnit(zone.centerZ - reach), max: clampUnit(zone.centerZ + reach), zone };
}

/** Set the height, writing whichever field is live. Stamped as known — the
 *  user's by default, the bridge's when adopted from there — so from here on
 *  it is real and rides the stream and the bridge push. */
export function setHueChannelWorldZ(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
  worldZ: number,
  zOrigin: HueChannelHeightOrigin = HUE_CHANNEL_HEIGHT_ORIGIN.USER,
): HueChannelPlacement {
  const z = clampUnit(worldZ);
  const zone = findBoundZone(channel, zones);
  if (!zone || !channel.zoneRelativePosition || zone.scaleZ === 0) {
    return { ...channel, z, zOrigin };
  }
  return {
    ...channel,
    z,
    zOrigin,
    zoneRelativePosition: {
      ...channel.zoneRelativePosition,
      z: clampUnit((z - zone.centerZ) / zone.scaleZ),
    },
  };
}

/** Nudge by a world-space delta, applied to whichever position is live. */
export function nudgeHueChannel(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
  dx: number,
  dy: number,
): HueChannelPlacement {
  const world = resolveHueChannelWorld(channel, zones);
  return moveHueChannelToWorld(channel, zones, world.x + dx, world.y + dy);
}

/** Where a light joining `zone` sits in it: where it stands now, or the nearest point inside when it
 *  stands outside. Joining at the centre moved a light the zone already held. */
export function zoneRelativeAt(
  channel: HueChannelPlacement,
  zones: readonly HueZone[],
  zone: HueZone,
): { x: number; y: number; z: number } {
  const world = resolveHueChannelWorld(channel, zones);
  const rel = (v: number, centre: number, scale: number) => (scale === 0 ? 0 : clampUnit((v - centre) / scale));
  return {
    x: rel(world.x, zone.centerX, zone.scaleX),
    y: rel(world.y, zone.centerY, zone.scaleY),
    z: rel(resolveHueChannelWorldZ(channel, zones), zone.centerZ, zone.scaleZ),
  };
}

/** Out of its zone, standing where the zone had it. */
export function detachHueChannel(channel: HueChannelPlacement, zones: readonly HueZone[]): HueChannelPlacement {
  if (!channel.zoneId) return channel;
  const world = resolveHueChannelWorld(channel, zones);
  const z = resolveHueChannelWorldZ(channel, zones);
  const { zoneId: _zone, zoneRelativePosition: _rel, ...rest } = channel;
  return { ...rest, x: world.x, y: world.y, z };
}

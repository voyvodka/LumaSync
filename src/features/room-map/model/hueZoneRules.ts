import {
  lightsSetAside,
  replaceHueChannel,
  type HueChannelPlacement,
  type HueZone,
  type RoomMapConfig,
  type ZoneRelativePosition,
} from "@/shared/contracts/roomMap";

import { zoneRelativeAt } from "./hueChannelPosition";
import { findScopedHueChannel } from "./hueChannelScope";
import { freedLight, segmentsOf } from "./hueLamps";
import { ZONE_SCALE_MIN } from "./zoneRect";

// What a Hue zone may be and may hold, and the one place its edits are worked out. Pure: an edit
// that breaks a rule changes nothing and says which. See docs/architecture/room-map.md.

/** Channels one entertainment area carries (Hue Entertainment API v2). */
export const HUE_AREA_CHANNEL_LIMIT = 10;

/** Half the area's cube, so a zone can be as large as the room and no larger. */
const ZONE_SCALE_MAX = 1;

/** Slack for a zone authored exactly at the wall, whose sum lands a rounding error past it. */
const BOUNDS_TOLERANCE = 1e-6;

/** Shown to the user by `HUE_ZONE_REFUSAL_KEYS` in `RoomMapEditor`; none crosses the wire. */
export const HUE_ZONE_REFUSAL = {
  NOT_FOUND: "HUE_ZONE_NOT_FOUND",
  DUPLICATE_ID: "HUE_ZONE_DUPLICATE_ID",
  /** The zone reaches past a wall, or a light would sit outside its zone. */
  OUT_OF_BOUNDS: "HUE_ZONE_CHANNEL_OUT_OF_BOUNDS",
  LIMIT_REACHED: "HUE_ZONE_LIMIT_REACHED",
  CHANNEL_NOT_IN_AREA: "HUE_ZONE_CHANNEL_NOT_IN_AREA",
  /** A side outside `[ZONE_SCALE_MIN, 1]`, or not a number. */
  OVERSIZED: "HUE_ZONE_OVERSIZED",
} as const;

export type HueZoneRefusal = (typeof HUE_ZONE_REFUSAL)[keyof typeof HUE_ZONE_REFUSAL];

export type HueZonePatch = Pick<RoomMapConfig, "zones"> & Partial<Pick<RoomMapConfig, "hueChannels" | "hueLightsAside">>;

export type HueZoneEdit = { ok: true; patch: HueZonePatch } | { ok: false; refusal: HueZoneRefusal };

type Room = Pick<RoomMapConfig, "zones" | "hueChannels" | "hueLightsAside" | "dimensions">;

const AXES = ["X", "Y", "Z"] as const;

const refuse = (refusal: HueZoneRefusal): HueZoneEdit => ({ ok: false, refusal });
const inUnit = (v: number) => v >= -1 && v <= 1;

function shapeRefusal(zone: HueZone): HueZoneRefusal | null {
  if (!AXES.every((a) => inUnit(zone[`center${a}`]))) return HUE_ZONE_REFUSAL.OUT_OF_BOUNDS;
  if (!AXES.every((a) => zone[`scale${a}`] >= ZONE_SCALE_MIN && zone[`scale${a}`] <= ZONE_SCALE_MAX)) {
    return HUE_ZONE_REFUSAL.OVERSIZED;
  }
  const fits = AXES.every((a) => Math.abs(zone[`center${a}`]) + zone[`scale${a}`] <= 1 + BOUNDS_TOLERANCE);
  return fits ? null : HUE_ZONE_REFUSAL.OUT_OF_BOUNDS;
}

const sameShape = (a: HueZone, b: HueZone) =>
  AXES.every((axis) => a[`center${axis}`] === b[`center${axis}`] && a[`scale${axis}`] === b[`scale${axis}`]);

export function addZone(room: Room, zone: HueZone): HueZoneEdit {
  const shape = shapeRefusal(zone);
  if (shape) return refuse(shape);
  if (room.zones.some((z) => z.id === zone.id)) return refuse(HUE_ZONE_REFUSAL.DUPLICATE_ID);
  if (zone.channelIndices.length > HUE_AREA_CHANNEL_LIMIT) return refuse(HUE_ZONE_REFUSAL.LIMIT_REACHED);
  return { ok: true, patch: { zones: [...room.zones, zone] } };
}

/** The shape is checked only when `change` touches it: a rename is not refused for a shape an older
 *  build stored. */
export function updateZone(room: Room, zoneId: string, change: (zone: HueZone) => HueZone): HueZoneEdit {
  const zone = room.zones.find((z) => z.id === zoneId);
  if (!zone) return refuse(HUE_ZONE_REFUSAL.NOT_FOUND);
  const next = change(zone);
  const shape = sameShape(zone, next) ? null : shapeRefusal(next);
  if (shape) return refuse(shape);
  if (next.channelIndices !== zone.channelIndices && next.channelIndices.length > HUE_AREA_CHANNEL_LIMIT) {
    return refuse(HUE_ZONE_REFUSAL.LIMIT_REACHED);
  }
  return { ok: true, patch: { zones: room.zones.map((z) => (z === zone ? next : z)) } };
}

/** Its lights stay on the map, each where the zone had it, the ones set aside too. */
export function deleteZone(room: Room, zoneId: string): HueZoneEdit {
  if (!room.zones.some((z) => z.id === zoneId)) return refuse(HUE_ZONE_REFUSAL.NOT_FOUND);
  const out = (ch: HueChannelPlacement) => freedLight(ch, room, zoneId);
  return {
    ok: true,
    patch: {
      zones: room.zones.filter((z) => z.id !== zoneId),
      hueChannels: room.hueChannels.map(out),
      ...(room.hueLightsAside ? { hueLightsAside: lightsSetAside(room).map(out) } : {}),
    },
  };
}

export interface ChannelAssignment {
  channelIndex: number;
  /** The area on view: `channelIndex` alone also names a light of every other area. */
  areaId: string | null;
  /** `null` takes the light out of its zone. */
  zoneId: string | null;
  /** A light put down in the zone: what the drop changed about it, and where. */
  dropped?: { channel: HueChannelPlacement; at: ZoneRelativePosition };
}

/** Writes the three fields that say a light is in a zone together: its `zoneId` and
 *  `zoneRelativePosition`, and the zones' `channelIndices`. A lamp of several channels goes in and out with all of
 *  them, and each is one of the channels a zone holds. */
export function assignChannel(room: Room, { channelIndex, areaId, zoneId, dropped }: ChannelAssignment): HueZoneEdit {
  const unchanged: HueZoneEdit = { ok: true, patch: { zones: room.zones } };
  const stored = findScopedHueChannel(room.hueChannels, areaId, channelIndex);
  if (!stored) return unchanged;
  const channel = dropped?.channel ?? stored;
  const own = segmentsOf(channel, room);
  if (own.every((one) => (one.zoneId ?? null) === zoneId)) return unchanged;
  const indices = own.map((one) => one.channelIndex);

  const target = zoneId === null ? null : (room.zones.find((z) => z.id === zoneId) ?? null);
  if (zoneId !== null && target === null) return refuse(HUE_ZONE_REFUSAL.NOT_FOUND);

  let next: HueChannelPlacement;
  if (target) {
    // A zone holds its own area's lights: across areas the light would name a zone whose list never
    // takes it.
    if (channel.entertainmentAreaId && target.entertainmentAreaId !== channel.entertainmentAreaId) {
      return refuse(HUE_ZONE_REFUSAL.CHANNEL_NOT_IN_AREA);
    }
    const at = dropped?.at ?? zoneRelativeAt(channel, room.zones, target);
    if (!inUnit(at.x) || !inUnit(at.y) || !inUnit(at.z)) return refuse(HUE_ZONE_REFUSAL.OUT_OF_BOUNDS);
    const more = indices.filter((index) => !target.channelIndices.includes(index)).length;
    if (more > 0 && target.channelIndices.length + more > HUE_AREA_CHANNEL_LIMIT) {
      return refuse(HUE_ZONE_REFUSAL.LIMIT_REACHED);
    }
    next = { ...channel, zoneId: target.id, zoneRelativePosition: at };
  } else {
    next = freedLight(channel, room);
  }

  // Another area's zone holding the same index holds another light. A record with no area belongs to
  // the one on view, and to every area while none is.
  const area = channel.entertainmentAreaId || target?.entertainmentAreaId || areaId;
  const zones = room.zones.map((z) => {
    if (area && z.entertainmentAreaId !== area) return z;
    const others = z.channelIndices.filter((i) => !indices.includes(i));
    return { ...z, channelIndices: z === target ? [...others, ...indices] : others };
  });
  return { ok: true, patch: { zones, hueChannels: replaceHueChannel(room.hueChannels, next) } };
}

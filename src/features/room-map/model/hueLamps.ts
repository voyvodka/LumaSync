// A Hue lamp with several zones of colour has a bridge channel, and so a record, for each. The room works on the lamp:
// `inLamps` shows one light for all of them, `withSegments` writes an edit of it back to every one.
// See docs/architecture/room-map.md.
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement, type HueZone, isSameHueChannel, type RoomCorner, type RoomDimensions, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { findBoundZone, hueToPlanMetres, isOutsideRoom, resolveHueChannelWorld, resolveHueChannelWorldZ } from "./hueChannelPosition";

type Room = Pick<RoomMapConfig, "zones" | "dimensions">;
type Point = Record<Axis, number>;
type Axis = (typeof AXES)[number];

interface Segments extends Room {
  /** First to last along the lamp, as they stand in a room of these zones and this size. */
  list: readonly HueChannelPlacement[];
  /** Turned since they were read, so they may reach past a wall. */
  turned?: boolean;
}

/** A symbol, so that no write to the file can carry it, while a light spread into its changed self keeps it. */
const SEGMENTS = Symbol("segments");
type Lamp = HueChannelPlacement & { [SEGMENTS]?: Segments };

const AXES = ["x", "y", "z"] as const;
const FLAT_FIELDS = ["label", "locked", "facing", "fixture"] as const;
const STILL = 1e-9;
/** Further apart than this on the plan, a lamp's zones say which way it lies. */
const LIES_M = 0.05;

const sideOf = (dimensions: RoomDimensions): Point => ({ x: dimensions.widthMeters, y: dimensions.depthMeters, z: dimensions.heightMeters });
const boundTo = (light: HueChannelPlacement, zones: readonly HueZone[]) => (light.zoneRelativePosition ? findBoundZone(light, zones) : null);
const frameOf = (zone: HueZone): { centre: Point; scale: Point } => ({
  centre: { x: zone.centerX, y: zone.centerY, z: zone.centerZ },
  scale: { x: zone.scaleX, y: zone.scaleY, z: zone.scaleZ },
});
const worldOf = (light: HueChannelPlacement, zones: readonly HueZone[]): Point => ({ ...resolveHueChannelWorld(light, zones), z: resolveHueChannelWorldZ(light, zones) });
const mean = (values: readonly number[]) => values.reduce((sum, value) => sum + value, 0) / values.length;
const meanPoint = (points: readonly Point[]): Point => ({ x: mean(points.map((p) => p.x)), y: mean(points.map((p) => p.y)), z: mean(points.map((p) => p.z)) });

/** The lamp a channel is a zone of, and which: `<service>:<segment>`. A channel of two lamps names both, and is no
 *  zone of either. */
function segmentOf({ lightKey, entertainmentAreaId }: HueChannelPlacement): { lamp: string; at: number } | null {
  const [, service, at] = /^([^:+]+):(\d+)$/.exec(lightKey ?? "") ?? [];
  return service === undefined ? null : { lamp: `${entertainmentAreaId ?? ""}|${service}`, at: Number(at) };
}

/** The one light the room shows for a lamp's zones: in their middle, and in the zone of the room that holds them all.
 *  What is said of a lamp is the first's that says it, and it is locked while any of them is. */
function middleOf(list: readonly HueChannelPlacement[], zones: readonly HueZone[]): HueChannelPlacement {
  const { zoneId, zoneRelativePosition: _rel, ...first } = list[0]!;
  const alike = list.every((light) => (light.zoneId ?? null) === (zoneId ?? null));
  const within = alike && list.every((light) => boundTo(light, zones));
  const placed = list.filter((light) => !isOutsideRoom(light, zones));
  const known = list.filter((light) => light.zOrigin);
  const at = placed.length > 0 ? meanPoint(placed.map((light) => (within ? light : worldOf(light, zones)))) : list[0]!;
  const high = known.length > 0 ? known : list;
  const said = Object.fromEntries(FLAT_FIELDS.flatMap((field) => (field === "locked" ? [] : [[field, list.find((light) => light[field] != null)?.[field]]])));
  return {
    ...first,
    ...said,
    x: at.x,
    y: at.y,
    z: mean(high.map((light) => (within ? light.z : resolveHueChannelWorldZ(light, zones)))),
    zOrigin: known.length > 0 ? (known.find((light) => light.zOrigin === HUE_CHANNEL_HEIGHT_ORIGIN.USER) ?? known[0]!).zOrigin : undefined,
    locked: list.some((light) => light.locked) || undefined,
    ...(alike && zoneId ? { zoneId } : {}),
    ...(within
      ? { zoneRelativePosition: { ...meanPoint(list.map((light) => light.zoneRelativePosition!)), z: mean(high.map((light) => light.zoneRelativePosition!.z)) } }
      : {}),
  };
}

function isStill(was: HueChannelPlacement, now: HueChannelPlacement): boolean {
  const near = (a: Point | null | undefined, b: Point | null | undefined) => (a && b ? AXES.every((axis) => Math.abs(a[axis] - b[axis]) < STILL) : !a && !b);
  return (
    near(was, now) &&
    near(was.zoneRelativePosition, now.zoneRelativePosition) &&
    (["zoneId", "zOrigin", ...FLAT_FIELDS] as const).every((field) => (was[field] ?? null) === (now[field] ?? null))
  );
}

/** How far the zones of a lamp come back in to stand between `lo` and `hi`: all by the same, and one too long for
 *  there in its middle. */
function backIn(values: readonly number[], lo: number, hi: number): number {
  const [low, high] = [Math.min(...values), Math.max(...values)];
  if (high - low > hi - lo + STILL) return (lo + hi - low - high) / 2;
  return Math.max(lo - low, 0) + Math.min(hi - high, 0);
}

/** The records behind `light` with what was changed about it: every one goes as far as it did and takes what is said
 *  of it, and a wall or the edge of its zone stops them all where it stops the first. A plain light is its own. */
export function segmentsOf(light: HueChannelPlacement, room: Room): readonly HueChannelPlacement[] {
  const own = (light as Lamp)[SEGMENTS];
  if (!own) return [light];
  const { list, zones, dimensions, turned } = own;
  const was = middleOf(list, zones);
  if (!turned && isStill(was, light)) return list;

  const [from, to] = [worldOf(was, zones), worldOf(light, room.zones)];
  const [side, sideNow] = [sideOf(dimensions), sideOf(room.dimensions)];
  const joins = (light.zoneId ?? null) !== (was.zoneId ?? null);
  const into = boundTo(light, room.zones);
  const goes = (axis: Axis) => Math.abs(to[axis] - from[axis]) >= STILL;
  const stood = list.map((one): Point => {
    const at = worldOf(one, zones);
    return { ...(isOutsideRoom(one, zones) ? from : at), z: one.zOrigin || !was.zOrigin ? at.z : from.z };
  });
  const places = stood.map((at) => ({ ...at }));
  for (const axis of AXES) {
    if (goes(axis)) {
      const metres = (v: number, along: Point) => ((v + 1) / 2) * along[axis];
      const by = metres(to[axis], sideNow) - metres(from[axis], side);
      for (const at of places) at[axis] = ((metres(at[axis], side) + by) / sideNow[axis]) * 2 - 1;
    } else if (!joins && !(turned && axis !== "z")) continue;
    const frame = into && frameOf(into);
    const reach = frame ? Math.abs(frame.scale[axis]) : 1;
    const edge = frame ? frame.centre[axis] : 0;
    for (const [lo, hi] of [[edge - reach, edge + reach], [-1, 1]] as const) {
      const by = backIn(places.map((at) => at[axis]), lo, hi);
      if (by !== 0) for (const at of places) at[axis] += by;
    }
  }

  return list.map((one, i) => {
    const at = places[i]!;
    const { zoneId, zoneRelativePosition: rel, ...rest } = one;
    const zone = joins ? into : boundTo(one, room.zones);
    const before = boundTo(one, zones);
    const moved = AXES.filter((axis) => {
      if (joins || turned || goes(axis)) return true;
      return zone && before && (["centre", "scale"] as const).some((part) => frameOf(zone)[part][axis] !== frameOf(before)[part][axis]);
    });
    const next: HueChannelPlacement = { ...rest };
    const seen = moved.some((axis) => axis !== "z") ? (["x", "y"] as const) : [];
    for (const axis of [...seen, ...(moved.includes("z") ? (["z"] as const) : [])]) next[axis] = at[axis];
    if (goes("z") || (light.zOrigin ?? null) !== (was.zOrigin ?? null)) next.zOrigin = light.zOrigin;
    if (joins ? light.zoneId : zoneId) next.zoneId = joins ? light.zoneId : zoneId;
    if (zone) {
      const { centre, scale } = frameOf(zone);
      const now = (axis: Axis) => (rel && !moved.includes(axis) ? rel[axis] : scale[axis] === 0 ? (rel?.[axis] ?? 0) : (at[axis] - centre[axis]) / scale[axis]);
      next.zoneRelativePosition = { x: now("x"), y: now("y"), z: now("z") };
    } else if (!joins && rel) next.zoneRelativePosition = rel;
    for (const field of FLAT_FIELDS) {
      if ((light[field] ?? null) === (was[field] ?? null)) continue;
      if (light[field] == null) delete next[field];
      else Object.assign(next, { [field]: light[field] });
    }
    return next;
  });
}

/** Where a light's zones stand on the plan, in metres, first to last; a plain light's one place. */
export function segmentSpots(light: HueChannelPlacement, room: Room): RoomCorner[] {
  const { widthMeters, depthMeters } = room.dimensions;
  const [zones, list] = [room.zones, segmentsOf(light, room)];
  return list.map((one) => hueToPlanMetres(resolveHueChannelWorld(one, zones), widthMeters, depthMeters));
}

/** Where a light's first zone comes among all of `lights`': a mode gives each its colour by that. */
export function firstZone(lights: readonly HueChannelPlacement[], light: HueChannelPlacement): number {
  return lights.slice(0, lights.indexOf(light)).reduce((sum, one) => sum + ((one as Lamp)[SEGMENTS]?.list.length ?? 1), 0);
}

/** Every channel of the room's lamps on its own, for what asks where a light really is. */
export const everySegment = (config: RoomMapConfig): HueChannelPlacement[] => config.hueChannels.flatMap((light) => segmentsOf(light, config));

/** How far a lamp's middle stands over the lowest of its zones, and the highest over its middle, in metres. */
export function reachUpDown(light: HueChannelPlacement, room: Room): { down: number; up: number } {
  const list = segmentsOf(light, room);
  if (list.length === 1) return { down: 0, up: 0 };
  const heights = list.map((one) => resolveHueChannelWorldZ(one, room.zones));
  const half = room.dimensions.heightMeters / 2;
  return { down: (mean(heights) - Math.min(...heights)) * half, up: (Math.max(...heights) - mean(heights)) * half };
}

/** The way a lamp lies on the plan by where its zones stand, in degrees clockwise with 0 along the screen's wall;
 *  null for one that stands on a spot. */
export function lampAngle(light: HueChannelPlacement, room: Room): number | null {
  const run = runOf(segmentSpots(light, room));
  return run && ((Math.atan2(run.along.y, run.along.x) * 180) / Math.PI + 360) % 360;
}

/** The straight line that comes nearest to places taken one after another, and how far the furthest of them stands
 *  from its own place on it; null where they are on one spot. Places that lead nowhere lie along the screen's wall. */
export function runOf(spots: readonly RoomCorner[]): { along: RoomCorner; length: number; off: number } | null {
  if (spots.length < 2) return null;
  const [cx, cy, ci] = [mean(spots.map((p) => p.x)), mean(spots.map((p) => p.y)), (spots.length - 1) / 2];
  const weight = spots.reduce((sum, _, i) => sum + (i - ci) ** 2, 0);
  const step = (of: (p: RoomCorner) => number) => spots.reduce((sum, p, i) => sum + (i - ci) * of(p), 0) / weight;
  const [dx, dy] = [step((p) => p.x), step((p) => p.y)];
  const each = Math.hypot(dx, dy);
  if (spots.every((p) => Math.hypot(p.x - cx, p.y - cy) < LIES_M / 2)) return null;
  const off = Math.max(...spots.map((p, i) => Math.hypot(p.x - cx - dx * (i - ci), p.y - cy - dy * (i - ci))));
  return { along: each < STILL ? { x: 1, y: 0 } : { x: dx / each, y: dy / each }, length: each * (spots.length - 1), off };
}

/** A lamp turned on its spot: its zones go round its middle, which comes in from a wall one of them would pass. */
export function turnedLamp(light: HueChannelPlacement, degrees: number, room: Room): HueChannelPlacement {
  if (!(light as Lamp)[SEGMENTS]) return light;
  const { widthMeters: w, depthMeters: d } = room.dimensions;
  const [c, s] = [Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180)];
  const list = segmentsOf(light, room);
  const about = meanPoint(list.map((one) => worldOf(one, room.zones)));
  const spots = list.map((one) => {
    const at = worldOf(one, room.zones);
    // In metres, and the bridge's y runs up the plan.
    const [dx, dy] = [(at.x - about.x) * w, (about.y - at.y) * d];
    return { x: about.x + (dx * c - dy * s) / w, y: about.y - (dx * s + dy * c) / d };
  });
  // A place past a wall is no place, so they come in before they are written.
  const [byX, byY] = [backIn(spots.map((at) => at.x), -1, 1), backIn(spots.map((at) => at.y), -1, 1)];
  const round = list.map((one, i): HueChannelPlacement => {
    const [x, y] = [spots[i]!.x + byX, spots[i]!.y + byY];
    const zone = boundTo(one, room.zones);
    const rel = one.zoneRelativePosition;
    if (!zone || !rel) return { ...one, x, y };
    const { centre, scale } = frameOf(zone);
    return { ...one, x, y, zoneRelativePosition: { ...rel, x: scale.x === 0 ? rel.x : (x - centre.x) / scale.x, y: scale.y === 0 ? rel.y : (y - centre.y) / scale.y } };
  });
  const { x, y, zoneRelativePosition } = middleOf(round, room.zones);
  const next: Lamp = { ...light, x, y, ...(zoneRelativePosition && { zoneRelativePosition }), [SEGMENTS]: { list: round, zones: room.zones, dimensions: room.dimensions, turned: true } };
  return next;
}

const shownFor = new WeakMap<RoomMapConfig, RoomMapConfig>();
const storedFor = new WeakMap<RoomMapConfig, RoomMapConfig>();
const lists = new WeakMap<readonly HueChannelPlacement[], Room & { lights: HueChannelPlacement[] }>();
const lampFor = new WeakMap<HueChannelPlacement, Lamp>();

function lampOf(list: readonly HueChannelPlacement[], { zones, dimensions }: Room): HueChannelPlacement {
  const kept = lampFor.get(list[0]!);
  const own = kept?.[SEGMENTS];
  if (kept && own && own.zones === zones && own.dimensions === dimensions && own.list.length === list.length && own.list.every((one, i) => one === list[i])) return kept;
  const lamp: Lamp = { ...middleOf(list, zones), [SEGMENTS]: { list, zones, dimensions } };
  lampFor.set(list[0]!, lamp);
  return lamp;
}

/** One light for each lamp, where its first record stands in the list and under its first zone's number. The same list
 *  where no lamp has more than one. */
function lampsIn(channels: HueChannelPlacement[], room: Room): HueChannelPlacement[] {
  const kept = lists.get(channels);
  if (kept && kept.zones === room.zones && kept.dimensions === room.dimensions) return kept.lights;
  const groups = new Map<string, { light: HueChannelPlacement; at: number }[]>();
  const keyed = channels.map((light) => {
    const segment = segmentOf(light);
    if (!segment) return null;
    const group = groups.get(segment.lamp) ?? [];
    groups.set(segment.lamp, [...group, { light, at: segment.at }]);
    return segment.lamp;
  });
  const lights = channels.flatMap((light, i) => {
    const group = keyed[i] ? groups.get(keyed[i])! : [];
    if (group.length < 2) return [light];
    if (group[0]!.light !== light) return [];
    return [lampOf([...group].sort((a, b) => a.at - b.at).map((one) => one.light), room)];
  });
  const list = lights.length === channels.length ? channels : lights;
  lists.set(channels, { zones: room.zones, dimensions: room.dimensions, lights: list });
  return list;
}

/** The room as it is shown and edited: one light for each lamp. The same room where no lamp has several zones. */
export function inLamps(config: RoomMapConfig): RoomMapConfig {
  const kept = shownFor.get(config);
  if (kept) return kept;
  const hueChannels = lampsIn(config.hueChannels, config);
  const shown = hueChannels === config.hueChannels ? config : { ...config, hueChannels };
  shownFor.set(config, shown);
  storedFor.set(shown, config);
  return shown;
}

/** The room behind one `inLamps` made. */
export const storedRoom = (shown: RoomMapConfig): RoomMapConfig => storedFor.get(shown) ?? shown;

/** The number a lamp is shown by, for any of its zones'. */
export function shownNumber(lights: readonly HueChannelPlacement[], channelIndex: number): number {
  const of = lights.find((light) => (light as Lamp)[SEGMENTS]?.list.some((one) => one.channelIndex === channelIndex));
  return (of ?? { channelIndex }).channelIndex;
}

/** A change to the lamps of `config` as one to its channels, the zones' own lists of them with it. */
export function withSegments(config: RoomMapConfig, patch: Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const shown = lampsIn(config.hueChannels, config);
  if (!patch.hueChannels || shown === config.hueChannels) return patch;
  if (patch.hueChannels === shown) return { ...patch, hueChannels: config.hueChannels };
  const room = { zones: patch.zones ?? config.zones, dimensions: patch.dimensions ?? config.dimensions };
  let { zones } = room;
  const written = patch.hueChannels.flatMap((light) => {
    const was = shown.find((one) => isSameHueChannel(one, light)) as Lamp | undefined;
    // A light written anew without its zones still has them.
    const lamp: Lamp = was?.[SEGMENTS] && !(light as Lamp)[SEGMENTS] ? { ...light, [SEGMENTS]: was[SEGMENTS] } : light;
    const list = segmentsOf(lamp, room);
    if (was && list.length > 1 && (was.zoneId ?? null) !== (light.zoneId ?? null)) {
      const own = new Set(list.map((one) => one.channelIndex));
      const area = light.entertainmentAreaId;
      zones = zones.map((zone) => {
        if (area && zone.entertainmentAreaId !== area) return zone;
        const others = zone.channelIndices.filter((index) => !own.has(index));
        return { ...zone, channelIndices: zone.id === light.zoneId ? [...others, ...own] : others };
      });
    }
    return list;
  });
  const known = config.hueChannels.flatMap((one) => written.find((light) => isSameHueChannel(light, one)) ?? []);
  const added = written.filter((light) => !config.hueChannels.some((one) => isSameHueChannel(light, one)));
  const next = [...known, ...added];
  const still = next.length === config.hueChannels.length && next.every((light, i) => light === config.hueChannels[i]);
  return { ...patch, hueChannels: still ? config.hueChannels : next, ...(zones !== room.zones ? { zones } : {}) };
}

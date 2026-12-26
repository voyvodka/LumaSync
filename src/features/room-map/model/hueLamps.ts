// A Hue lamp with several zones of colour has a bridge channel, and so a record, for each. The room works on the lamp:
// `inLamps` shows one light for all of them, `withSegments` writes an edit of it back to every one.
// See docs/architecture/room-map.md.
import { type LampFamily, ONE_SIDED } from "@/features/room-view/model/lampFamily";
import { HUE_CHANNEL_HEIGHT_ORIGIN, type HueChannelPlacement, type HueZone, isSameHueChannel, type RoomCorner, type RoomDimensions, type RoomMapConfig, resolveHueLookAt } from "@/shared/contracts/roomMap";

import { buildOf, shownBrandLamps, withBrandLamps } from "./brandLamps";
import { detachHueChannel, findBoundZone, hueChannelZRange, hueToPlanMetres, isOutsideRoom, resolveHueChannelWorld, resolveHueChannelWorldZ } from "./hueChannelPosition";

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
const FLAT_FIELDS = ["label", "locked", "facing", "lying", "fixture", "lookAt"] as const;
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
export function segmentOf({ lightKey, entertainmentAreaId }: Pick<HueChannelPlacement, "lightKey" | "entertainmentAreaId">): { lamp: string; at: number } | null {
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

/** By what they say: a look is an object, and one read anew from the file is another. */
function isSame(field: "zoneId" | "zOrigin" | (typeof FLAT_FIELDS)[number], was: HueChannelPlacement, now: HueChannelPlacement): boolean {
  if (field !== "lookAt") return (was[field] ?? null) === (now[field] ?? null);
  const [a, b] = [resolveHueLookAt(was), resolveHueLookAt(now)];
  return a?.dx === b?.dx && a?.dy === b?.dy && a?.reach === b?.reach;
}

function isStill(was: HueChannelPlacement, now: HueChannelPlacement): boolean {
  const near = (a: Point | null | undefined, b: Point | null | undefined) => (a && b ? AXES.every((axis) => Math.abs(a[axis] - b[axis]) < STILL) : !a && !b);
  return (
    near(was, now) &&
    near(was.zoneRelativePosition, now.zoneRelativePosition) &&
    (["zoneId", "zOrigin", ...FLAT_FIELDS] as const).every((field) => isSame(field, was, now))
  );
}

/** The same cube, or none, in both rooms: a light's place in it says the same place. */
function sameCube(a: HueZone | null, b: HueZone | null): boolean {
  if (!a || !b || a === b) return !a === !b;
  const [was, now] = [frameOf(a), frameOf(b)];
  return AXES.every((axis) => was.centre[axis] === now.centre[axis] && was.scale[axis] === now.scale[axis]);
}

type Reach = readonly [lo: number, hi: number];

/** How far the zones of a lamp come back in for each to stand in its own reach: all by the same, and one too long for
 *  there in its middle. */
function backIn(values: readonly number[], reaches: readonly Reach[]): number {
  const least = Math.max(...values.map((v, i) => reaches[i]![0] - v));
  const most = Math.min(...values.map((v, i) => reaches[i]![1] - v));
  if (least > most + STILL) return (least + most) / 2;
  return Math.max(least, 0) + Math.min(most, 0);
}

const IN_ROOM: Reach = [-1, 1];
function reachIn(cube: HueZone | null, axis: Axis): Reach {
  if (!cube) return IN_ROOM;
  const { centre, scale } = frameOf(cube);
  return [centre[axis] - Math.abs(scale[axis]), centre[axis] + Math.abs(scale[axis])];
}

/** The records behind `light` with what was changed about it: every one goes as far as it did and takes what is said
 *  of it, and a wall or the edge of its cube stops them all where it stops the first. In a cube of another size they
 *  stand as far apart as they did, and where theirs is gone in the place it gave them. A plain light is its own. */
export function segmentsOf(light: HueChannelPlacement, room: Room): readonly HueChannelPlacement[] {
  const own = (light as Lamp)[SEGMENTS];
  if (!own) return [light];
  const { list, zones, dimensions, turned } = own;
  const was = middleOf(list, zones);
  if (!turned && isStill(was, light) && (zones === room.zones || list.every((one) => sameCube(boundTo(one, zones), boundTo(one, room.zones))))) return list;

  const [from, to] = [worldOf(was, zones), worldOf(light, room.zones)];
  const [side, sideNow] = [sideOf(dimensions), sideOf(room.dimensions)];
  const joins = (light.zoneId ?? null) !== (was.zoneId ?? null);
  const into = boundTo(light, room.zones);
  const goes = (axis: Axis) => Math.abs(to[axis] - from[axis]) >= STILL;
  const cubes = list.map((one) => (joins ? into : boundTo(one, room.zones)));
  const places = list.map((one): Point => {
    const at = worldOf(one, zones);
    return { ...(isOutsideRoom(one, zones) ? from : at), z: one.zOrigin || !was.zOrigin ? at.z : from.z };
  });
  for (const axis of AXES) {
    if (goes(axis)) {
      const metres = (v: number, along: Point) => ((v + 1) / 2) * along[axis];
      const by = metres(to[axis], sideNow) - metres(from[axis], side);
      for (const at of places) at[axis] = ((metres(at[axis], side) + by) / sideNow[axis]) * 2 - 1;
    } else if (!joins && !(turned && axis !== "z")) continue;
    for (const reaches of [cubes.map((cube) => reachIn(cube, axis)), cubes.map(() => IN_ROOM)]) {
      const by = backIn(places.map((at) => at[axis]), reaches);
      if (by !== 0) for (const at of places) at[axis] += by;
    }
  }

  return list.map((one, i) => {
    const at = places[i]!;
    const { zoneId, zoneRelativePosition: rel, ...rest } = one;
    const [before, cube] = [boundTo(one, zones), cubes[i]!];
    const freed = before !== null && cube === null;
    const moved = AXES.filter((axis) => {
      if (joins || turned || freed || goes(axis)) return true;
      return cube && before && (["centre", "scale"] as const).some((part) => frameOf(cube)[part][axis] !== frameOf(before)[part][axis]);
    });
    const next: HueChannelPlacement = { ...rest };
    const seen = moved.some((axis) => axis !== "z") ? (["x", "y"] as const) : [];
    for (const axis of [...seen, ...(moved.includes("z") ? (["z"] as const) : [])]) next[axis] = at[axis];
    if (goes("z") || (light.zOrigin ?? null) !== (was.zOrigin ?? null)) next.zOrigin = light.zOrigin;
    const cubeId = joins ? light.zoneId : freed ? null : zoneId;
    if (cubeId) next.zoneId = cubeId;
    if (cube) {
      const { centre, scale } = frameOf(cube);
      const now = (axis: Axis) => (rel && !moved.includes(axis) ? rel[axis] : scale[axis] === 0 ? (rel?.[axis] ?? 0) : (at[axis] - centre[axis]) / scale[axis]);
      next.zoneRelativePosition = { x: now("x"), y: now("y"), z: now("z") };
    } else if (!joins && !freed && rel) next.zoneRelativePosition = rel;
    for (const field of FLAT_FIELDS) {
      if (isSame(field, was, light)) continue;
      if (light[field] == null) delete next[field];
      else Object.assign(next, { [field]: light[field] });
    }
    return next;
  });
}

/** The cubes a light is in, whole or with some of its zones. */
export const cubesOf = (light: HueChannelPlacement): string[] => [...new Set(((light as Lamp)[SEGMENTS]?.list ?? [light]).flatMap((one) => one.zoneId || []))];

/** Whether some of a light is in the cube and some is not. */
export const isPartlyIn = (light: HueChannelPlacement, cubeId: string): boolean => light.zoneId !== cubeId && cubesOf(light).includes(cubeId);

/** Out of the cube `cubeId`, or of every one, with each of its zones where that had it. */
export function freedLight(light: HueChannelPlacement, room: Room, cubeId?: string): HueChannelPlacement {
  const out = (one: HueChannelPlacement) => (cubeId === undefined || one.zoneId === cubeId ? detachHueChannel(one, room.zones) : one);
  if (!(light as Lamp)[SEGMENTS]) return out(light);
  const list = segmentsOf(light, room);
  const freed = list.map(out);
  if (freed.every((one, i) => one === list[i])) return light;
  const next: Lamp = { ...middleOf(freed, room.zones), [SEGMENTS]: { list: freed, zones: room.zones, dimensions: room.dimensions } };
  return next;
}

/** Where a light's zones stand on the plan, in metres, first to last; a plain light's one place. */
export function segmentSpots(light: HueChannelPlacement, room: Room): RoomCorner[] {
  const { widthMeters, depthMeters } = room.dimensions;
  const [zones, list] = [room.zones, segmentsOf(light, room)];
  return list.map((one) => hueToPlanMetres(resolveHueChannelWorld(one, zones), widthMeters, depthMeters));
}

/** The place of each light's channels among all of `lights`', in the order of the stored list: a mode gives each channel
 *  its colour by that, and a lamp's need not come one after the other. */
export function channelStops(lights: readonly HueChannelPlacement[]): number[][] {
  const lists = lights.map((light) => (light as Lamp)[SEGMENTS]?.list ?? [light]);
  const all = lists.flat();
  const stored = all.every((one) => storedAt.has(one)) ? [...all].sort((a, b) => storedAt.get(a)! - storedAt.get(b)!) : all;
  const stop = new Map(stored.map((one, i) => [one, i]));
  return lists.map((list) => list.map((one) => stop.get(one)!));
}

/** Every channel of the room's lamps on its own, for what asks where a light really is. */
export const everySegment = (config: RoomMapConfig): HueChannelPlacement[] => config.hueChannels.flatMap((light) => segmentsOf(light, config));

/** Those of them that are in no cube: a light in one has its edges to stop at, and no inner wall. */
export const looseSpots = (light: HueChannelPlacement, room: Room): RoomCorner[] => {
  const list = segmentsOf(light, room);
  return segmentSpots(light, room).filter((_, i) => !boundTo(list[i]!, room.zones));
};

/** Where each zone of a light stands in the bridge's cube of the room it was read in. */
export function placesOf(light: HueChannelPlacement, zones: readonly HueZone[]): Point[] {
  const dimensions = (light as Lamp)[SEGMENTS]?.dimensions;
  return dimensions ? segmentsOf(light, { zones: [...zones], dimensions }).map((one) => worldOf(one, zones)) : [worldOf(light, zones)];
}

/** How far the lowest of a lamp's zones stands under its middle, in metres. */
export function reachDown(light: HueChannelPlacement, room: Room): number {
  const list = segmentsOf(light, room);
  if (list.length === 1) return 0;
  const heights = list.map((one) => resolveHueChannelWorldZ(one, room.zones));
  return ((mean(heights) - Math.min(...heights)) * room.dimensions.heightMeters) / 2;
}

/** The heights a light's middle can have for each of its zones to stand in the room and in its own cube: as
 *  `hueChannelZRange`, whose cube is the one that ends them short. */
export function lampZRange(light: HueChannelPlacement, zones: readonly HueZone[], room: Room): ReturnType<typeof hueChannelZRange> {
  const list = segmentsOf(light, room);
  if (list.length === 1) return hueChannelZRange(light, zones);
  const heights = list.map((one) => resolveHueChannelWorldZ(one, room.zones));
  const middle = mean(heights);
  const own = list.map((one, i) => {
    const { min, max, zone } = hueChannelZRange(one, zones);
    return { min: min + middle - heights[i]!, max: max + middle - heights[i]!, zone };
  });
  const [least, most] = [Math.max(...own.map((one) => one.min)), Math.min(...own.map((one) => one.max))];
  const zone = own.find((one) => one.zone)?.zone ?? null;
  if (least <= most) return { min: least, max: most, zone };
  // Longer than its cube is high it has one height there, as `segmentsOf` puts it: in the middle, and in the room.
  const only = Math.min(Math.max((least + most) / 2, middle - Math.min(...heights) - 1), 1 + middle - Math.max(...heights));
  return { min: only, max: only, zone };
}

/** The way a lamp lies on the plan by where its zones stand, in degrees clockwise with 0 along the screen's wall;
 *  null for one that stands on a spot. */
export function lampAngle(light: HueChannelPlacement, room: Room): number | null {
  const run = runOf(segmentSpots(light, room));
  return run && ((Math.atan2(run.along.y, run.along.x) * 180) / Math.PI + 360) % 360;
}

/** `lampAngle` for a light that is turned by it. One that shines to one side has a facing of its own to turn, whatever
 *  way its zones lie. */
export const turnAngle = (light: HueChannelPlacement, family: LampFamily, room: Room): number | null => (ONE_SIDED.has(family) ? null : lampAngle(light, room));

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

/** A lamp turned on its spot: its zones go round its middle, which comes in from a wall one of them would pass. As it is
 *  where the room is too narrow for it so. */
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
  if ((["x", "y"] as const).some((axis) => Math.max(...spots.map((at) => at[axis])) - Math.min(...spots.map((at) => at[axis])) > 2 + STILL)) return light;
  // A place past a wall is no place, so they come in before they are written.
  const [byX, byY] = (["x", "y"] as const).map((axis) => backIn(spots.map((at) => at[axis]), spots.map(() => IN_ROOM))) as [number, number];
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

/** A lamp with each of its zones put somewhere else, in the bridge's cube. Heights nobody knows of any of them stay
 *  unknown, and a zone that is no longer in its cube is out of it: `left` has those. */
export function relaidLamp(light: HueChannelPlacement, room: Room, places: readonly Point[]): { light: HueChannelPlacement; left: number[] } {
  const left: number[] = [];
  const own = segmentsOf(light, room);
  const isKnown = own.some((one) => one.zOrigin);
  const list = own.map((one, i): HueChannelPlacement => {
    const high = resolveHueChannelWorldZ(one, room.zones);
    const goesUp = isKnown && (!one.zOrigin || Math.abs(places[i]!.z - high) > STILL);
    const at = { ...places[i]!, z: goesUp ? places[i]!.z : high, ...(goesUp ? { zOrigin: HUE_CHANNEL_HEIGHT_ORIGIN.USER } : {}) };
    const cube = boundTo(one, room.zones);
    if (!cube) return { ...one, ...at };
    const { centre, scale } = frameOf(cube);
    if (AXES.some((axis) => Math.abs(at[axis] - centre[axis]) > Math.abs(scale[axis]) + STILL)) {
      left.push(one.channelIndex);
      return { ...detachHueChannel(one, room.zones), ...at };
    }
    const rel = (axis: Axis) => (scale[axis] === 0 ? 0 : (at[axis] - centre[axis]) / scale[axis]);
    return { ...one, ...at, zoneRelativePosition: { x: rel("x"), y: rel("y"), z: rel("z") } };
  });
  const next: Lamp = { ...middleOf(list, room.zones), [SEGMENTS]: { list, zones: room.zones, dimensions: room.dimensions } };
  return { light: next, left };
}

const shownFor = new WeakMap<RoomMapConfig, RoomMapConfig>();
const storedFor = new WeakMap<RoomMapConfig, RoomMapConfig>();
const lists = new WeakMap<readonly HueChannelPlacement[], Room & { lights: HueChannelPlacement[] }>();
const lampFor = new WeakMap<HueChannelPlacement, Lamp>();
/** Where a record comes in the stored list, for `channelStops`. */
const storedAt = new WeakMap<HueChannelPlacement, number>();

function lampOf(list: readonly HueChannelPlacement[], { zones, dimensions }: Room): HueChannelPlacement {
  const kept = lampFor.get(list[0]!);
  const own = kept?.[SEGMENTS];
  if (kept && own && own.zones === zones && own.dimensions === dimensions && own.list.length === list.length && own.list.every((one, i) => one === list[i])) return kept;
  const lamp: Lamp = { ...middleOf(list, zones), [SEGMENTS]: { list, zones, dimensions } };
  lampFor.set(list[0]!, lamp);
  return lamp;
}

const everyLamp = new WeakMap<readonly HueChannelPlacement[], HueChannelPlacement[]>();

/** The Hue lamps, and behind them those of other brands, as the one list the room has of its lights. */
function lightsIn(config: RoomMapConfig): HueChannelPlacement[] {
  const hue = lampsIn(config.hueChannels, config);
  const others = shownBrandLamps(config);
  if (others.length === 0) return hue;
  const kept = everyLamp.get(hue);
  if (kept?.length === hue.length + others.length && others.every((light, i) => light === kept[hue.length + i])) return kept;
  others.forEach((light, i) => storedAt.set(light, config.hueChannels.length + i));
  const lights = [...hue, ...others];
  everyLamp.set(hue, lights);
  return lights;
}

/** One light for each lamp, where its first record stands in the list and under its first zone's number. The same list
 *  where no lamp has more than one. */
function lampsIn(channels: HueChannelPlacement[], room: Room): HueChannelPlacement[] {
  const kept = lists.get(channels);
  if (kept && kept.zones === room.zones && kept.dimensions === room.dimensions) return kept.lights;
  const groups = new Map<string, { light: HueChannelPlacement; at: number }[]>();
  const keyed = channels.map((light, i) => {
    storedAt.set(light, i);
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

/** The room as it is shown and edited: one light for each lamp, those of other brands among them. The same room where no
 *  lamp has several zones and none is of another brand. */
export function inLamps(config: RoomMapConfig): RoomMapConfig {
  const kept = shownFor.get(config);
  if (kept) return kept;
  const hueChannels = lightsIn(config);
  const structures = buildOf(config.structures);
  const shown = hueChannels === config.hueChannels && structures === config.structures ? config : { ...config, hueChannels, ...(structures && { structures }) };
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

/** A change to the lamps of `config` as one to its channels, and to the places of other brands' lamps. */
export function withSegments(config: RoomMapConfig, change: Partial<RoomMapConfig>): Partial<RoomMapConfig> {
  const shown = lampsIn(config.hueChannels, config);
  const patch = withBrandLamps(config, change);
  if (!patch.hueChannels) return patch;
  if (patch !== change && patch.hueChannels.length === shown.length && patch.hueChannels.every((light, i) => light === shown[i])) return { ...patch, hueChannels: config.hueChannels };
  if (shown === config.hueChannels) return patch;
  if (patch.hueChannels === shown) return { ...patch, hueChannels: config.hueChannels };
  const room = { zones: patch.zones ?? config.zones, dimensions: patch.dimensions ?? config.dimensions };
  const written = patch.hueChannels.flatMap((light) => {
    // A light written anew without its zones still has them.
    const own = (light as Lamp)[SEGMENTS] ?? (shown.find((one) => isSameHueChannel(one, light)) as Lamp | undefined)?.[SEGMENTS];
    return segmentsOf(own ? ({ ...light, [SEGMENTS]: own } as Lamp) : light, room);
  });
  const known = config.hueChannels.flatMap((one) => written.find((light) => isSameHueChannel(light, one)) ?? []);
  const added = written.filter((light) => !config.hueChannels.some((one) => isSameHueChannel(light, one)));
  const next = [...known, ...added];
  const still = next.length === config.hueChannels.length && next.every((light, i) => light === config.hueChannels[i]);
  return { ...patch, hueChannels: still ? config.hueChannels : next };
}

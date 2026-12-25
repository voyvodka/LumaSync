// The numbers of a Hue area's lights. The bridge gives them out anew when a light leaves the area or joins
// it, and everything a room keeps about a light stands under its number: on each clean read this gives every
// record its light's new one, by its key. See docs/architecture/room-map.md.
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueZone, RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP, HUE_CHANNEL_HEIGHT_ORIGIN, hueChannelsForArea, lightsSetAside, mergeHueChannels } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { detachHueChannel } from "./hueChannelPosition";
import { seedChannelPlacements } from "./hueChannelSeeding";
import { isUnread, NO_LIGHTS_KEY, onlySharing } from "./hueLightKey";
import { HUE_AREA_CHANNEL_LIMIT } from "./hueZoneRules";

/** A clean answer about one area. No channels is an answer too: it has no lights. */
export interface HueAreaRead {
  areaId: string;
  channels: readonly HueAreaChannelInfo[];
}

/** The lists of a room a light's number stands in. */
export type RoomLights = Pick<RoomMapConfig, "hueChannels" | "zones" | "hueLightsAside">;

export interface NumberedLights<T extends RoomLights> {
  room: T;
  /** A number names another light than before, so nothing that holds one may outlive this. */
  moved: boolean;
}

const areaOf = (light: HueChannelPlacement) => light.entertainmentAreaId ?? "";
const keyIn = (light: HueChannelPlacement) => `${areaOf(light)}|${light.lightKey}`;
const sameItems = <T,>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, i) => item === b[i]);

/** The area's records in the order they are matched: its own before one with no area, and the lower number
 *  first. Of two with one id an older build showed the light at the lower, and left the other behind. */
const inOrder = (lights: readonly HueChannelPlacement[], areaId: string) =>
  hueChannelsForArea(lights, areaId).sort((a, b) => Number(!a.entertainmentAreaId) - Number(!b.entertainmentAreaId) || a.channelIndex - b.channelIndex);

/** The record of a channel by the numbers alone: the bridge's id, and ours for one that has no id. */
const byNumber = (lights: readonly HueChannelPlacement[], index: number, id: number | null | undefined) =>
  (id != null ? lights.find((light) => light.channelId === id) : undefined) ??
  lights.find((light) => light.channelId == null && light.channelIndex === index);

/** Nobody has touched it since it was seeded from the bridge. `positionX` alone would not say: a running
 *  stream lists a light where the app has put it. */
function asTheBridgeHasIt(light: HueChannelPlacement, ch: HueAreaChannelInfo): boolean {
  const given = light.label || light.locked || light.zoneId || light.facing != null || light.fixture || light.zOrigin === HUE_CHANNEL_HEIGHT_ORIGIN.USER;
  return !given && Math.abs(light.x - (ch.bridgePositionX ?? ch.positionX)) < 1e-6 && Math.abs(light.y - (ch.bridgePositionY ?? ch.positionY)) < 1e-6;
}

/** `numbers` says what each old number is now, `null` for none. */
function zonesNumbered(zones: readonly HueZone[], areaId: string, numbers: ReadonlyMap<number, number | null>, taken: ReadonlySet<number>): HueZone[] {
  return zones.map((zone) => {
    if (zone.entertainmentAreaId !== areaId) return zone;
    // One no light here has: another light's by now, or as good as it was.
    const channelIndices = zone.channelIndices.flatMap((n) => (numbers.has(n) ? (numbers.get(n) ?? []) : taken.has(n) ? [] : [n]));
    return sameItems(channelIndices, zone.channelIndices) ? zone : { ...zone, channelIndices };
  });
}

/**
 * The room's records of the area under the numbers `read` gives their lights. A light that left goes to
 * `hueLightsAside` as it stood, and comes back from there to its place and its zone. A record from before
 * keys were kept is matched by the bridge's id and has its light's key from then on, or is known to be no
 * light's. A light nobody has a record of is left to the seeding.
 */
export function numberLights<T extends RoomLights>(room: T, read: HueAreaRead): NumberedLights<T> {
  const { room: numbered, moved } = renumber(room, read);
  return { room: numbered, moved };
}

/** `ids`: what each bridge id a record had is now, `null` for a light that left. */
function renumber<T extends RoomLights>(room: T, { areaId, channels }: HueAreaRead): NumberedLights<T> & { ids: ReadonlyMap<number, number | null> } {
  const lights = room.hueChannels ?? [];
  const aside = lightsSetAside(room);
  const free = new Set(inOrder(lights, areaId));
  const listed = new Set(channels.flatMap((ch) => ch.lightKey ?? []));
  const taken = new Set(channels.map((ch) => ch.index));
  const recordOf = new Map<HueAreaChannelInfo, HueChannelPlacement>();
  const back = new Set<HueChannelPlacement>();
  const dropped = new Set<HueChannelPlacement>();

  const claim = (ch: HueAreaChannelInfo, light: HueChannelPlacement | undefined) => {
    if (!light) return;
    recordOf.set(ch, light);
    free.delete(light);
  };
  const unclaimed = () => channels.filter((ch) => !recordOf.has(ch));

  // Every light by its own key before any by less.
  for (const ch of channels) if (ch.lightKey) claim(ch, [...free].find((light) => light.lightKey === ch.lightKey));
  for (const ch of unclaimed()) {
    const waiting = ch.lightKey ? aside.find((light) => areaOf(light) === areaId && light.lightKey === ch.lightKey) : undefined;
    if (!waiting) continue;
    // An older build seeds a light it finds again and knows nothing of the place that waits; one placed there
    // since is the newer word.
    const seeded = byNumber([...free].filter(isUnread), ch.index, ch.channelId);
    if (seeded && !asTheBridgeHasIt(seeded, ch)) {
      claim(ch, seeded);
      continue;
    }
    if (seeded) {
      free.delete(seeded);
      dropped.add(seeded);
    }
    recordOf.set(ch, waiting);
    back.add(waiting);
  }
  for (const ch of unclaimed()) if (ch.lightKey) claim(ch, onlySharing(ch.lightKey, [...free]));
  for (const ch of unclaimed()) {
    // A channel the bridge names no light of takes a known light's record too, unless that one is listed.
    const open = (key: string) => !ch.lightKey && key !== NO_LIGHTS_KEY && !listed.has(key);
    claim(ch, byNumber([...free].filter((light) => light.lightKey == null || open(light.lightKey)), ch.index, ch.channelId));
  }

  const numbers = new Map<number, number | null>();
  const ids = new Map<number, number | null>();
  const left: HueChannelPlacement[] = [];
  const nobodys = new Set<HueChannelPlacement>();
  const everyOneNamed = channels.every((ch) => ch.lightKey);
  let moved = back.size > 0;
  for (const light of free) {
    const numberGone = taken.has(light.channelIndex);
    if (!numberGone && !(light.lightKey && everyOneNamed)) {
      // An empty area says nothing of whose it was.
      if (isUnread(light) && everyOneNamed && channels.length > 0 && areaOf(light) === areaId) nobodys.add(light);
      continue;
    }
    dropped.add(light);
    numbers.set(light.channelIndex, null);
    if (light.channelId != null) ids.set(light.channelId, null);
    // One with no area is an older copy of the light that has the number.
    if (areaOf(light) !== areaId || (light.lightKey && listed.has(light.lightKey))) continue;
    moved = true;
    // Without a key nothing could bring it back.
    if (light.lightKey) left.push(light);
  }

  const channelOf = new Map([...recordOf].map(([ch, light]) => [light, ch]));
  const numbered = (light: HueChannelPlacement, ch: HueAreaChannelInfo): HueChannelPlacement => {
    const lightKey = ch.lightKey ?? light.lightKey;
    const same = light.entertainmentAreaId === areaId && light.channelIndex === ch.index && light.channelId === ch.channelId && light.lightKey === lightKey;
    return same ? light : { ...light, entertainmentAreaId: areaId, channelIndex: ch.index, channelId: ch.channelId, ...(lightKey ? { lightKey } : {}) };
  };
  const now = lights.flatMap((light) => {
    if (dropped.has(light)) return [];
    const ch = channelOf.get(light);
    if (!ch) return [nobodys.has(light) ? { ...light, lightKey: NO_LIGHTS_KEY } : light];
    if (light.channelIndex !== ch.index) moved = true;
    numbers.set(light.channelIndex, ch.index);
    if (light.channelId != null) ids.set(light.channelId, ch.channelId);
    return [numbered(light, ch)];
  });
  const zones = zonesNumbered(room.zones ?? [], areaId, numbers, taken);
  for (const light of back) {
    const ch = channelOf.get(light)!;
    const at = zones.findIndex((zone) => zone.id === light.zoneId && zone.entertainmentAreaId === areaId);
    const zone = zones[at];
    if (zone && light.zoneRelativePosition && zone.channelIndices.length < HUE_AREA_CHANNEL_LIMIT) {
      zones[at] = { ...zone, channelIndices: [...zone.channelIndices, ch.index] };
      now.push(numbered(light, ch));
    } else now.push(numbered(detachHueChannel(light, zones), ch));
  }

  const found = new Set([...recordOf.keys()].flatMap((ch) => ch.lightKey ?? []));
  const gone = new Set(left.flatMap((light) => light.lightKey ?? []));
  const waiting = [...aside.filter((light) => areaOf(light) !== areaId || (light.lightKey && !found.has(light.lightKey) && !gone.has(light.lightKey))), ...left];
  if (sameItems(now, lights) && sameItems(zones, room.zones ?? []) && sameItems(waiting, aside)) return { room, moved: false, ids };
  const { hueLightsAside: _was, ...rest } = room;
  return { room: { ...rest, hueChannels: now, zones, ...(waiting.length > 0 ? { hueLightsAside: waiting } : {}) } as T, moved, ids };
}

/** `numberLights` for the open room, and a place from the bridge for a light it has none for. */
export function readLights<T extends RoomLights>(room: T, read: HueAreaRead): NumberedLights<T> {
  const numbered = numberLights(room, read);
  const { hueChannels, zones } = numbered.room;
  const { resolved, needsWrite } = seedChannelPlacements(read.channels, hueChannelsForArea(hueChannels ?? [], read.areaId), zones ?? []);
  if (!needsWrite) return numbered;
  // Merged, never assigned: these are one area's lights.
  const own = resolved.map((light) => ({ ...light, entertainmentAreaId: read.areaId }));
  return { ...numbered, room: { ...numbered.room, hueChannels: mergeHueChannels(hueChannels ?? [], own) } };
}

/** `readLights` for several states of one room: the one on screen and the one last written get the very same
 *  lists, so that a save compares them as it does any other (`mergeEditorSave`) and finds nothing edited. */
export function lightReader(read: HueAreaRead): (room: RoomMapConfig) => NumberedLights<RoomMapConfig> {
  const known: { from: RoomLights; to: NumberedLights<RoomLights> }[] = [];
  return (room) => {
    const { hueChannels, zones, hueLightsAside } = room;
    let one = known.find(({ from }) => from.hueChannels === hueChannels && from.zones === zones && from.hueLightsAside === hueLightsAside);
    if (!one) {
      const from: RoomLights = { hueChannels, zones, ...(hueLightsAside && { hueLightsAside }) };
      one = { from, to: readLights(from, read) };
      known.push(one);
    }
    const { from, to } = one;
    return to.room === from ? { room, moved: false } : { room: { ...room, hueLightsAside: undefined, ...to.room }, moved: to.moved };
  };
}

type StoredLights = Pick<ShellState, "roomMap" | "roomLayouts" | "hueBridgeSyncedPositions">;

const isRoom = (config: unknown): config is RoomMapConfig => typeof config === "object" && config !== null && !Array.isArray(config);

/** One write for everything on file that names the area's lights by number: the open room, every kept one,
 *  their zones and what the bridge was last known to hold. `null` when nothing changes. */
export function readLightsInRooms(stored: StoredLights, read: HueAreaRead): Partial<StoredLights> | null {
  const write: Partial<StoredLights> = {};
  const before = stored.roomMap ?? DEFAULT_ROOM_MAP;
  const { room } = readLights(before, read);
  if (room !== before) write.roomMap = room;

  const rooms: unknown = stored.roomLayouts?.rooms;
  if (stored.roomLayouts && Array.isArray(rooms)) {
    const next = stored.roomLayouts.rooms.map((kept) => {
      if (!isRoom(kept?.config)) return kept;
      const { room: config } = numberLights(kept.config, read);
      return config === kept.config ? kept : { ...kept, config };
    });
    if (!sameItems(next, stored.roomLayouts.rooms)) write.roomLayouts = { ...stored.roomLayouts, rooms: next };
  }

  const held = stored.hueBridgeSyncedPositions?.[read.areaId];
  const ids = held ? renumber(before, read).ids : new Map<number, number | null>();
  if (held && [...ids].some(([was, is]) => was !== is)) {
    const inUse = new Set(ids.values());
    write.hueBridgeSyncedPositions = {
      ...stored.hueBridgeSyncedPositions,
      [read.areaId]: held.flatMap((entry) => {
        const id = ids.get(entry.channelId);
        // One no record had goes when another light has its id now.
        if (id === undefined) return inUse.has(entry.channelId) ? [] : [entry];
        return id === null ? [] : [{ ...entry, channelId: id }];
      }),
    };
  }
  return Object.keys(write).length > 0 ? write : null;
}

/** What each of the room's lights is in `file`, matched as `renumber` matched them for it. */
function lightsInFile(lights: readonly HueChannelPlacement[], file: RoomLights, setAside: ReadonlySet<string>, waited: ReadonlySet<string>) {
  const now = new Map<HueChannelPlacement, HueChannelPlacement>();
  for (const areaId of new Set((file.hueChannels ?? []).map(areaOf))) {
    const own = (all: readonly HueChannelPlacement[]) => inOrder(all, areaId).filter((light) => areaOf(light) === areaId);
    const free = new Set(own(lights));
    let there = own(file.hueChannels ?? []);
    const match = (find: (is: HueChannelPlacement, among: HueChannelPlacement[]) => HueChannelPlacement | undefined) => {
      there = there.filter((is) => {
        const light = find(is, [...free]);
        // One set aside still counts among those that share a lamp, as it did in that read.
        if (!light || (light.lightKey && setAside.has(keyIn(light)))) return true;
        now.set(light, is);
        free.delete(light);
        return false;
      });
    };
    match((is, among) => (is.lightKey ? among.find((light) => light.lightKey === is.lightKey) : undefined));
    // One that waited in the room took its own place back, and none of a light it shares a lamp with.
    match((is, among) => (is.lightKey && !waited.has(keyIn(is)) ? onlySharing(is.lightKey, among) : undefined));
    match((is, among) => byNumber(among.filter((light) => isUnread(light) || (light.lightKey === NO_LIGHTS_KEY && is.lightKey === NO_LIGHTS_KEY)), is.channelIndex, is.channelId));
  }
  return now;
}

/** `room` under the numbers `file` has for the same lights: an edit made while a read renumbered the file
 *  still names them by the old ones. A light the file has set aside, or whose number it has given to another,
 *  is not in the room any more. */
export function numberedAs<T extends RoomLights>(room: T, file: RoomLights): T {
  const lights = room.hueChannels ?? [];
  const aside = lightsSetAside(room);
  const keysOf = (all: readonly HueChannelPlacement[]) => new Set(all.flatMap((light) => (light.lightKey ? [keyIn(light)] : [])));
  const setAside = keysOf(lightsSetAside(file));
  const inFile = lightsInFile(lights, file, setAside, keysOf(aside));
  const taken = new Set((file.hueChannels ?? []).map((light) => `${areaOf(light)}|${light.channelIndex}`));
  const numbers = new Map<string, Map<number, number | null>>();
  const note = (light: HueChannelPlacement, now: number | null) => {
    const area = numbers.get(areaOf(light)) ?? new Map<number, number | null>();
    numbers.set(areaOf(light), area.set(light.channelIndex, now));
  };
  const hueChannels = lights.flatMap((light) => {
    const there = inFile.get(light);
    if (there) {
      const { channelIndex, channelId, lightKey } = there;
      if (channelIndex === light.channelIndex && channelId === light.channelId && lightKey === light.lightKey) return [light];
      note(light, channelIndex);
      return [{ ...light, channelIndex, channelId, ...(lightKey == null ? {} : { lightKey }) }];
    }
    if (!(light.lightKey && setAside.has(keyIn(light))) && !taken.has(`${areaOf(light)}|${light.channelIndex}`)) return [light];
    note(light, null);
    return [];
  });
  const listed = keysOf(file.hueChannels ?? []);
  const waiting = aside.filter((light) => !light.lightKey || !listed.has(keyIn(light)));
  if (numbers.size === 0 && waiting.length === aside.length) return room;
  let zones = room.zones ?? [];
  for (const [area, now] of numbers) zones = zonesNumbered(zones, area, now, new Set());
  return { ...room, hueChannels, zones, ...(waiting.length === aside.length ? {} : { hueLightsAside: waiting }) };
}

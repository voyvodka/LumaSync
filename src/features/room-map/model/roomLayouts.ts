import {
  FIRST_ROOM_ID,
  ROOM_LAYOUTS_MAX,
  type StoredRoomLayout,
  type StoredRoomLayouts,
} from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, lightsSetAside, resolveHueLookAt, resolveLaidOut, type HueChannelPlacement, type LampStructure, type RoomMapConfig, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { areBoundAlike, boundAs, isBound, placementsOf, placementStrip, type SavedStrip, placementTape, unbound } from "@/features/strips/model/placementStrip";

import { heldInPlace } from "./backlight";
import { brandLampsOf } from "./brandLamps";
import { carriedStrip, withStripBack } from "./carriedStrip";
import { detachHueChannel } from "./hueChannelPosition";
import { NO_LIGHTS_KEY, onlySharing } from "./hueLightKey";
import { newStripPlace } from "./newStripPlace";
import { isRecord, roomName, roomNumber } from "./roomLabel";
import { isUntouched } from "./roomTemplate";
import { cubeZones } from "./zoneCube";


/**
 * The layouts as this build reads them, the active room first known by id. Absent or unreadable ⇒
 * the one implicit room. The active entry never keeps a config (`roomMap` is that room), an
 * inactive one without a readable config is dropped, a repeated id keeps its first entry, and the
 * list is cut to the limit with the active room kept.
 */
export function normalizeRoomLayouts(stored: unknown): StoredRoomLayouts {
  const implicit: StoredRoomLayouts = { activeId: FIRST_ROOM_ID, rooms: [{ id: FIRST_ROOM_ID }] };
  if (!isRecord(stored) || !Array.isArray(stored.rooms) || typeof stored.activeId !== "string") return implicit;
  const activeId = stored.activeId;
  const seen = new Set<string>();
  const rooms: StoredRoomLayout[] = [];
  for (const raw of stored.rooms) {
    if (!isRecord(raw) || typeof raw.id !== "string" || raw.id.length === 0 || seen.has(raw.id)) continue;
    const name = roomName(raw.name);
    const number = roomNumber(raw.number);
    const base: StoredRoomLayout = { id: raw.id, ...(name !== undefined ? { name } : {}), ...(number ? { number } : {}) };
    if (raw.id === activeId) rooms.push(base);
    else if (isRecord(raw.config) && isRecord(raw.config.dimensions)) rooms.push({ ...base, config: raw.config as unknown as RoomMapConfig });
    else continue;
    seen.add(raw.id);
  }
  if (!seen.has(activeId)) rooms.unshift({ id: activeId });
  if (rooms.length <= ROOM_LAYOUTS_MAX) return { activeId, rooms };
  const kept = rooms.filter((room) => room.id !== activeId).slice(0, ROOM_LAYOUTS_MAX - 1);
  const at = rooms.findIndex((room) => room.id === activeId);
  kept.splice(Math.min(at, kept.length), 0, rooms[at]!);
  return { activeId, rooms: kept };
}

/** The room's own record of a light: by its key, else by a lamp the two channels share, else by the bridge's
 *  channel id where both know it, else by the ordinal, within one entertainment area and never one known to be
 *  another light's (`others`: their keys) or none's. A light stored without an area may be any area's. */
function matchHueChannel(channel: HueChannelPlacement, candidates: readonly HueChannelPlacement[], others: ReadonlySet<string>): HueChannelPlacement | undefined {
  const area = channel.entertainmentAreaId ?? "";
  const pick = (all: readonly HueChannelPlacement[]) => {
    const own = channel.lightKey
      ? (all.find((other) => other.lightKey === channel.lightKey) ?? onlySharing(channel.lightKey, all.filter((other) => !others.has(other.lightKey ?? NO_LIGHTS_KEY))))
      : undefined;
    const isNone = (light: HueChannelPlacement) => light.lightKey === NO_LIGHTS_KEY;
    const pool = all.filter((other) => isNone(other) === isNone(channel) && (!other.lightKey || !channel.lightKey));
    return own ?? byNumber(pool);
  };
  const byNumber = (pool: readonly HueChannelPlacement[]) =>
    (channel.channelId != null ? pool.find((other) => other.channelId === channel.channelId) : undefined) ??
    pool.find((other) => other.channelIndex === channel.channelIndex && (other.channelId == null || channel.channelId == null));
  return (
    pick(candidates.filter((other) => (other.entertainmentAreaId ?? "") === area)) ??
    pick(candidates.filter((other) => !other.entertainmentAreaId || area === ""))
  );
}

/** Room-owned fields of a light: where it stands and how it is drawn there. */
function placedAs(channel: HueChannelPlacement, placed: HueChannelPlacement): HueChannelPlacement {
  const next: HueChannelPlacement = {
    ...channel,
    x: placed.x,
    y: placed.y,
    z: placed.z,
    ...(channel.entertainmentAreaId ? {} : { entertainmentAreaId: placed.entertainmentAreaId }),
    ...(channel.channelId != null ? {} : { channelId: placed.channelId }),
    ...(channel.lightKey || !placed.lightKey ? {} : { lightKey: placed.lightKey }),
  };
  for (const key of ["zOrigin", "label", "locked", "zoneId", "zoneRelativePosition", "facing", "lying", "fixture", "lookAt"] as const) {
    if (placed[key] === undefined) delete next[key];
    else (next as unknown as Record<string, unknown>)[key] = placed[key];
  }
  return next;
}

/** The current lights, each where `target` had it, then the ones only `target` knows: a bridge not read
 *  yet, or a room an older build reset, names too few, and dropping them lost their places for good.
 *  One whose number is another light's now is set aside by its key, or goes without one. */
function reconcileLights(current: RoomMapConfig, target: RoomMapConfig): Pick<RoomMapConfig, "hueChannels" | "zones" | "hueLightsAside"> {
  const unmatched = new Set(target.hueChannels ?? []);
  const indexInCurrent = new Map<string, number>();
  const keyOf = (area: string | null | undefined, index: number) => `${area ?? ""}:${index}`;
  const keys = new Set((current.hueChannels ?? []).flatMap((light) => light.lightKey ?? []));
  const lights = (current.hueChannels ?? []).map((channel) => {
    const placed = matchHueChannel(channel, [...unmatched], keys);
    if (!placed) return detachHueChannel(channel, current.zones ?? []);
    unmatched.delete(placed);
    indexInCurrent.set(keyOf(placed.entertainmentAreaId, placed.channelIndex), channel.channelIndex);
    return placedAs(channel, placed);
  });
  const numberGone = (light: HueChannelPlacement) =>
    lights.some(
      (now) =>
        now.channelIndex === light.channelIndex &&
        (!now.entertainmentAreaId || !light.entertainmentAreaId || now.entertainmentAreaId === light.entertainmentAreaId),
    );
  const unread = [...unmatched].filter((light) => !numberGone(light));
  const left = [...unmatched].filter((light) => light.lightKey && numberGone(light));
  for (const light of unread) indexInCurrent.set(keyOf(light.entertainmentAreaId, light.channelIndex), light.channelIndex);
  const zones = (target.zones ?? []).map((zone) => ({
    ...zone,
    channelIndices: zone.channelIndices.flatMap((index) => {
      const mapped = indexInCurrent.get(keyOf(zone.entertainmentAreaId, index)) ?? indexInCurrent.get(keyOf(null, index));
      return mapped === undefined ? [] : [mapped];
    }),
  }));
  return { hueChannels: [...lights, ...unread], zones, ...(left.length > 0 ? { hueLightsAside: [...lightsSetAside(target), ...left] } : {}) };
}

/** What the device says about a strip, over the place a room gives it. A density of `null` is the room's
 *  word on that place (`placedByHand`), not the tape's. */
function onDevice(placement: UsbStripPlacement, device: UsbStripPlacement): UsbStripPlacement {
  return {
    ...boundAs(placement, device),
    stripId: device.stripId,
    ledCount: device.ledCount,
    ...(typeof device.ledsPerMeter === "number" ? { ledsPerMeter: device.ledsPerMeter } : {}),
  };
}

/**
 * `target`'s strips in its own order, with what the devices say now.
 * - A strip both rooms have keeps the device's id, light, port, LED count and density; the place is `target`'s,
 *   whatever else a newer build stores with it.
 * - One only `target` has stays what it is while it is saved: the room being left may have had it deleted. Of no
 *   saved strip, it is a drawn one again.
 * - One only `current` has comes in as a first connect does: it takes the one strip `target` has
 *   drawn when no other could be meant, else it is laid new.
 */
function reconcileStrips(
  current: RoomMapConfig,
  target: RoomMapConfig,
  saved: readonly SavedStrip[],
  newStripId: () => string,
): Pick<RoomMapConfig, "usbStrips" | "tvAnchor"> {
  const linked = (current.usbStrips ?? []).filter(isBound);
  const devices = new Set(linked.map((strip) => strip.stripId));
  const own = target.usbStrips ?? [];
  const alike = (strips: readonly UsbStripPlacement[], strip: UsbStripPlacement) => {
    const light = placementStrip(strip, saved);
    return light ? placementsOf(light, strips, saved) : strips.filter((other) => !placementStrip(other, saved) && areBoundAlike(other, strip));
  };

  let strips: { was: string; strip: UsbStripPlacement; device: boolean }[] = own.map((strip) => {
    if (!isBound(strip)) return { was: strip.stripId, strip, device: false };
    const now = alike(linked, strip);
    const mine = alike(own, strip);
    if (now.length > 0) {
      // One controller split into other runs over there: which run is which nobody has said.
      const device = now.length === mine.length ? now[mine.indexOf(strip)] : undefined;
      return { was: strip.stripId, strip: device ? onDevice(strip, device) : strip, device: device !== undefined };
    }
    if (!placementStrip(strip, saved)) return { was: strip.stripId, strip: unbound(strip), device: false };
    const tape = placementTape(strip, own, saved);
    return { was: strip.stripId, strip: tape ? { ...strip, ledCount: tape.leds } : strip, device: false };
  });

  // One whose lamp is locked keeps its strip to itself, and has its place with that.
  const isCarried = ({ lightId }: UsbStripPlacement) => lightId !== undefined && brandLampsOf(target).some((lamp) => lamp.lightId === lightId && carriedStrip(lamp));
  const missing = linked.filter((strip) => alike(own, strip).length === 0 && !isCarried(strip));
  const drawn = strips.filter((entry) => !isBound(entry.strip));
  const only = drawn.length === strips.length && drawn.length === 1 && linked.length === 1 ? missing[0] : undefined;
  // One that was of a strip until now was laid by a connect or marked as it was moved: only a drawn one needs the word.
  const place = (strip: UsbStripPlacement) => (own[0] && isBound(own[0]) ? strip : heldInPlace(strip, target.tvAnchor));
  if (only) strips = strips.map((entry) => ({ ...entry, strip: onDevice(place(entry.strip), only), device: true }));
  else {
    for (const device of missing) {
      const room = { ...target, usbStrips: strips.map((entry) => entry.strip) };
      strips = [...strips, { was: "", strip: onDevice({ ...newStripPlace(room) } as UsbStripPlacement, device), device: true }];
    }
  }

  const taken = new Set<string>();
  const renamed = new Map<string, string>();
  const usbStrips = strips.map(({ was, strip, device }) => {
    const stripId = !device && (devices.has(strip.stripId) || taken.has(strip.stripId)) ? newStripId() : strip.stripId;
    taken.add(stripId);
    if (was) renamed.set(was, stripId);
    return stripId === strip.stripId ? strip : { ...strip, stripId };
  });
  const named = target.tvAnchor?.backlightStripId;
  const tvAnchor = target.tvAnchor && typeof named === "string" ? { ...target.tvAnchor, backlightStripId: renamed.get(named) ?? named } : target.tvAnchor;
  return { usbStrips, tvAnchor };
}

/**
 * The room the lights move into: `target`'s layout over what the devices and the bridge own now. Its
 * strips and Hue lights by the rules above, its zones with their members renumbered onto the lights;
 * everything else — the room, its pieces, screen, structures, finish, images — is `target`'s.
 * `saved` are the strips the app keeps (`stripsOf`).
 */
export function reconcileRoomSwitch(
  current: RoomMapConfig,
  target: RoomMapConfig,
  saved: readonly SavedStrip[],
  newStripId: () => string,
): RoomMapConfig {
  // A light that was a device when this room was last open, and is a strip in the other: as it was laid out here. A locked
  // one stays drawn as a strip there while its light is a device, which `laidAs` says.
  const isStrip = (lamp: LampStructure) => current.usbStrips?.some(({ lightId, laidAs }) => lightId !== undefined && lightId === lamp.lightId && laidAs == null);
  const room = brandLampsOf(target).filter(isStrip).reduce((now, lamp) => withStripBack(now, lamp) ?? now, target);
  // A kept room an older build wrote can hold zones that are not cubes.
  return cubeZones({ ...room, ...reconcileStrips(current, room, saved, newStripId), ...reconcileLights(current, room) });
}

export interface RoomLayoutsWrite {
  roomMap: RoomMapConfig;
  roomLayouts: StoredRoomLayouts;
}

/** `current` is the stored active room, the file's and not the editor's. */
export function switchRoom(
  layouts: StoredRoomLayouts,
  current: RoomMapConfig,
  targetId: string,
  saved: readonly SavedStrip[],
  newStripId: () => string,
): RoomLayoutsWrite | null {
  const target = layouts.rooms.find((room) => room.id === targetId);
  if (!target?.config || targetId === layouts.activeId) return null;
  const roomMap = reconcileRoomSwitch(current, target.config, saved, newStripId);
  const rooms = layouts.rooms.map((room) => {
    if (room.id === layouts.activeId) return { ...room, config: current };
    if (room.id === targetId) {
      const { config: _config, ...rest } = room;
      return rest;
    }
    return room;
  });
  return { roomMap, roomLayouts: { activeId: targetId, rooms } };
}

const areaLight = (light: HueChannelPlacement) => `${light.entertainmentAreaId ?? ""}:${light.channelIndex}`;
const lookOf = (light: HueChannelPlacement) => JSON.stringify(resolveHueLookAt(light) ?? null);

/** Whether a light looks where the user has it look, and not as in the room before. A template says nothing of it, so
 *  such a room still counts as untouched. */
function hasALookOfItsOwn(room: RoomMapConfig, old: RoomMapConfig): boolean {
  const before = new Map(old.hueChannels.map((light) => [areaLight(light), lookOf(light)]));
  return room.hueChannels.some((light) => resolveHueLookAt(light) && lookOf(light) !== before.get(areaLight(light)));
}

/** Whether nothing was done to the room since it was made from `old`: laid out from a template and not
 *  changed, or a copy of it. The bridge may have named lights meanwhile, which are not its own. */
function asItWasMade(room: RoomMapConfig, name: string | undefined, old: RoomMapConfig, oldName: string | undefined): boolean {
  if (hasALookOfItsOwn(room, old)) return false;
  if (name === undefined && isUntouched(room)) return true;
  if (name !== oldName) return false;
  const { laidOut: _a, hueChannels: lights, ...rest } = room;
  const { laidOut: _b, hueChannels: before, ...oldRest } = old;
  const stood = (list: readonly HueChannelPlacement[]) =>
    new Map(list.map((light) => [areaLight(light), JSON.stringify([light.x, light.y, light.z, light.zoneId ?? null, light.zoneRelativePosition ?? null, light.label ?? null, lookOf(light)])]));
  const now = stood(lights);
  const same = [...stood(before)].every(([light, place]) => (now.get(light) ?? place) === place);
  return same && JSON.stringify(rest) === JSON.stringify(oldRest);
}

/** Back from a room just made to the one it was made beside. The new one goes with it unless something
 *  was done to it: then it stays in the list. */
export function goBack(
  layouts: StoredRoomLayouts,
  current: RoomMapConfig,
  toId: string,
  saved: readonly SavedStrip[],
  newStripId: () => string,
): RoomLayoutsWrite | null {
  const write = switchRoom(layouts, current, toId, saved, newStripId);
  const left = layouts.rooms.find((room) => room.id === layouts.activeId);
  const old = layouts.rooms.find((room) => room.id === toId);
  if (!write || !left || !old?.config) return write;
  return asItWasMade(current, left.name, old.config, old.name) ? { ...write, roomLayouts: without(write.roomLayouts, left.id) } : write;
}

const without = (layouts: StoredRoomLayouts, id: string): StoredRoomLayouts => ({ ...layouts, rooms: layouts.rooms.filter((room) => room.id !== id) });

/** The open room gone and the one before it in the list open, or else the one after. Never the last one. */
export function deleteOpenRoom(
  layouts: StoredRoomLayouts,
  current: RoomMapConfig,
  saved: readonly SavedStrip[],
  newStripId: () => string,
): RoomLayoutsWrite | null {
  const at = layouts.rooms.findIndex((room) => room.id === layouts.activeId);
  const next = layouts.rooms[at - 1] ?? layouts.rooms[at + 1];
  const write = next ? switchRoom(layouts, current, next.id, saved, newStripId) : null;
  return write && { ...write, roomLayouts: without(write.roomLayouts, layouts.activeId) };
}

/** The open room twice, the copy open. It counts as worked on, or the next template would take its place. */
export function copyRoom(layouts: StoredRoomLayouts, current: RoomMapConfig, id: string): RoomLayoutsWrite | null {
  const name = layouts.rooms.find((room) => room.id === layouts.activeId)?.name;
  const laidOut = resolveLaidOut(current);
  return addRoom(layouts, current, { id, name, config: laidOut ? { ...current, laidOut: { ...laidOut, edited: true } } : current });
}

/** A new room after the others, made the active one. `config` is laid out over `current` by the caller. */
export function addRoom(
  layouts: StoredRoomLayouts,
  current: RoomMapConfig,
  room: { id: string; name?: string; config: RoomMapConfig },
): RoomLayoutsWrite | null {
  if (layouts.rooms.length >= ROOM_LAYOUTS_MAX || layouts.rooms.some((other) => other.id === room.id)) return null;
  const name = roomName(room.name);
  const rooms = [
    ...layouts.rooms.map((other) => (other.id === layouts.activeId ? { ...other, config: current } : other)),
    { id: room.id, ...(name !== undefined ? { name } : {}) },
  ];
  return { roomMap: room.config, roomLayouts: { activeId: room.id, rooms } };
}

/** The write that puts an edit into the room it was made in, wherever that room is kept by now:
 *  `roomMap` while it is the active one, its own entry once another is. `null` when it is gone. */
export function writeIntoRoom(
  stored: Pick<ShellState, "roomMap" | "roomLayouts">,
  roomId: string,
  edit: (room: RoomMapConfig) => RoomMapConfig,
): Partial<RoomLayoutsWrite> | null {
  const layouts = normalizeRoomLayouts(stored.roomLayouts);
  if (roomId === layouts.activeId) return { roomMap: edit(stored.roomMap ?? DEFAULT_ROOM_MAP) };
  if (!layouts.rooms.some((room) => room.id === roomId)) return null;
  const rooms = layouts.rooms.map((room) => (room.id === roomId && room.config ? { ...room, config: edit(room.config) } : room));
  return { roomLayouts: { ...layouts, rooms } };
}

export function renameRoom(layouts: StoredRoomLayouts, id: string, name: string): StoredRoomLayouts {
  const kept = roomName(name);
  return {
    ...layouts,
    rooms: layouts.rooms.map((room) => {
      if (room.id !== id) return room;
      const { name: _name, ...rest } = room;
      return kept === undefined ? rest : { ...rest, name: kept };
    }),
  };
}

/** Never the open room, which `deleteOpenRoom` leaves for another in the same write, nor the last one. */
export function deleteRoom(layouts: StoredRoomLayouts, id: string): StoredRoomLayouts | null {
  if (id === layouts.activeId || layouts.rooms.length <= 1 || !layouts.rooms.some((room) => room.id === id)) return null;
  return without(layouts, id);
}

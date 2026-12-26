// The way back from changes made outside the editor: when a room is copied, when its copy goes, and how it
// comes back. See docs/architecture/room-map.md.
import type { TFunction } from "i18next";

import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { REMOVED_ROOMS_MAX, type StoredChangedRoom, type StoredRemovedRoom, type StoredRoomCopies } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX, type StoredRoomLayout, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { heldInPlace } from "./backlight";
import { deleteOpenRoom, deleteRoom, normalizeRoomLayouts, reconcileRoomSwitch, type RoomLayoutsWrite } from "./roomLayouts";
import { keepRoomNumbers, numberedRooms } from "./roomNames";
import { roomVersion } from "./roomVersion";
import { normalizeRoomCopies, type StoredRooms } from "./storedRooms";

/** A write of one room, as far as its copy goes. */
export interface RoomStep {
  roomId: string;
  now: RoomMapConfig;
  /** `back`: the copy was put back. Otherwise it was changed from outside: `was` is the room before that, and
   *  `left` the version it was left at when that is not `now`'s. Absent for an edit by hand. */
  outside?: "back" | { was: RoomMapConfig; at: number; left?: string };
  /** The copy a step back in the editor made pointless, for as long as there can be one forward. */
  undone?: StoredChangedRoom | null;
  /** The editor has a step forward from here. */
  redoable?: boolean;
}

/**
 * The copies after `step`. A room has one, of before the first change from outside, and has none once it is as
 * the copy again: a step back takes it out and a step forward brings it back, but an edit by hand from there
 * ends it, since what was done from outside is not in that room.
 */
export function copiesAfter(copies: StoredRoomCopies, step: RoomStep): { copies: StoredRoomCopies; undone: StoredChangedRoom | null } {
  const { roomId, now, outside } = step;
  const found = copies.changed.find((copy) => copy.roomId === roomId);
  let copy = found;
  let undone = step.undone ?? null;
  if (outside === "back") {
    // As it came back, which is not quite as it was copied: the devices had their say.
    undone = found ? { ...found, config: now } : undone && { ...undone, config: now };
    copy = undefined;
  } else if (outside) {
    const left = outside.left ?? roomVersion(now);
    copy = found ? { ...found, left } : { roomId, config: outside.was, at: outside.at, left };
    undone = null;
  } else if (!found && undone) {
    const version = roomVersion(now);
    if (version === roomVersion(undone.config)) return { copies, undone };
    if (step.redoable || version === undone.left) copy = undone;
    undone = null;
  }
  if (outside !== "back" && copy && roomVersion(now) === roomVersion(copy.config)) {
    undone = copy;
    copy = undefined;
  }
  if (copy === found) return { copies, undone };
  const others = copies.changed.filter((one) => one !== found);
  return { copies: { ...copies, changed: copy ? [...others, copy] : others }, undone };
}

/** Without the copy of a room that is not in the list: whoever deleted it there had decided. */
export function copiesOfListed(copies: StoredRoomCopies, { rooms }: StoredRoomLayouts): StoredRoomCopies {
  const changed = copies.changed.filter((copy) => rooms.some((room) => room.id === copy.roomId));
  return changed.length === copies.changed.length ? copies : { ...copies, changed };
}

/** The same once a room has opened, which settles its lights and strips and is no edit. */
export function copiesAfterOpening(copies: StoredRoomCopies, roomId: string, was: RoomMapConfig | undefined, now: RoomMapConfig): StoredRoomCopies {
  const copy = copies.changed.find((one) => one.roomId === roomId);
  if (!copy || !was || copy.left !== roomVersion(was)) return copies;
  const left = roomVersion(now);
  return { ...copies, changed: copies.changed.map((one) => (one === copy ? { ...copy, left } : one)) };
}

/** The part of a write that holds the copies: nothing when they are as they were, and no key without any. */
export function copiesWrite(was: StoredRoomCopies, now: StoredRoomCopies): Pick<StoredRooms, "roomCopies"> {
  if (was === now) return {};
  return { roomCopies: now.changed.length > 0 || now.removed.length > 0 ? now : undefined };
}

/** Its strips on the ports they have in the room by now: the port is the device's, and the id says which one. */
function onPortsNow(current: RoomMapConfig, copy: RoomMapConfig): RoomMapConfig {
  const usbStrips = copy.usbStrips.map((strip) => {
    const now = current.usbStrips.find((other) => other.stripId === strip.stripId);
    if (!now?.portName || now.portName === strip.portName) return strip;
    return { ...(strip.portName ? strip : heldInPlace(strip, copy.tvAnchor)), portName: now.portName, ledCount: now.ledCount };
  });
  return { ...copy, usbStrips };
}

/** The open room as its copy has it, over what the devices and the bridge own now, as when a room opens. */
export const putBackOpen = (current: RoomMapConfig, copy: RoomMapConfig, saved: readonly SavedStrip[], newStripId: () => string): RoomMapConfig =>
  reconcileRoomSwitch(current, onPortsNow(current, copy), saved, newStripId);

/** The same for a room that is not open: what is left to settle is, once it opens. */
export const putBackKept = (current: RoomMapConfig, copy: RoomMapConfig): RoomMapConfig => onPortsNow(current, copy);

/** The rooms on file, as a change of them is handed them. */
export interface RoomsNow {
  layouts: StoredRoomLayouts;
  open: RoomMapConfig;
  copies: StoredRoomCopies;
}
export type RoomsWrite = RoomLayoutsWrite & { roomCopies: StoredRoomCopies };

/** `last`: there is no other room. `full`: as many removed rooms are kept as there can be. */
export type RemovalRefused = "gone" | "last" | "full";

/** The room out of the list and kept aside with its own copy. The open one leaves for its neighbour. */
export function setRoomAside(
  { layouts, open, copies }: RoomsNow,
  roomId: string,
  at: number,
  saved: readonly SavedStrip[],
  newStripId: () => string,
  t: TFunction,
): RoomsWrite | RemovalRefused {
  const place = layouts.rooms.findIndex((room) => room.id === roomId);
  const isOpen = roomId === layouts.activeId;
  const entry = numberedRooms(layouts, open, t)[place];
  const config = isOpen ? open : entry?.config;
  if (!entry || !config) return "gone";
  if (layouts.rooms.length <= 1) return "last";
  if (copies.removed.length >= REMOVED_ROOMS_MAX) return "full";
  const kept = isOpen ? null : deleteRoom(layouts, roomId);
  const write = isOpen ? deleteOpenRoom(layouts, open, saved, newStripId) : kept && { roomMap: open, roomLayouts: kept };
  if (!write) return "gone";
  const own = copies.changed.find((copy) => copy.roomId === roomId);
  const { roomId: _id, ...before } = own ?? { roomId };
  const removed: StoredRemovedRoom = { ...entry, place, config, at, ...(own ? { before: before as Omit<StoredChangedRoom, "roomId"> } : {}) };
  return {
    roomMap: write.roomMap,
    roomLayouts: keepRoomNumbers(layouts, open, write.roomLayouts, write.roomMap, t),
    roomCopies: { ...copies, changed: copies.changed.filter((copy) => copy !== own), removed: [...copies.removed, removed] },
  };
}

/** A removed room in the list again, where it stood and not open. `full`: there are as many rooms as there can be. */
export function takeRoomIn({ layouts, open, copies }: RoomsNow, id: string, newRoomId: () => string, t: TFunction): Omit<RoomsWrite, "roomMap"> | "gone" | "full" {
  const room = copies.removed.find((one) => one.id === id);
  if (!room) return "gone";
  if (layouts.rooms.length >= ROOM_LAYOUTS_MAX) return "full";
  const roomId = layouts.rooms.some((other) => other.id === id) ? newRoomId() : id;
  const { config, name, number, before, place } = room;
  const entry: StoredRoomLayout = { id: roomId, ...(name !== undefined ? { name } : {}), ...(number ? { number } : {}), config };
  const rooms = [...layouts.rooms];
  rooms.splice(Math.min(place, rooms.length), 0, entry);
  // Last among them, so no other room's name gives way to it.
  const listed = { ...layouts, rooms: [...numberedRooms(layouts, open, t), entry] };
  return {
    roomLayouts: keepRoomNumbers(listed, open, { ...layouts, rooms }, open, t),
    roomCopies: {
      ...copies,
      changed: before ? [...copies.changed.filter((copy) => copy.roomId !== roomId), { ...before, roomId }] : copies.changed,
      removed: copies.removed.filter((one) => one !== room),
    },
  };
}

export interface ChangedRoom extends StoredChangedRoom {
  /** Somebody edited the room since the last change from outside, and that would go too. */
  edited: boolean;
}

/** What can be taken back, from the file. A removed room is named by `removedRoomName`. */
export function roomCopiesOf(stored: StoredRooms): { changed: ChangedRoom[]; removed: StoredRemovedRoom[] } {
  const layouts = normalizeRoomLayouts(stored.roomLayouts);
  const copies = normalizeRoomCopies(stored.roomCopies);
  const roomOf = (id: string) => (id === layouts.activeId ? (stored.roomMap ?? DEFAULT_ROOM_MAP) : layouts.rooms.find((room) => room.id === id)?.config);
  const changed = copies.changed.flatMap((copy): ChangedRoom[] => {
    const room = roomOf(copy.roomId);
    return room ? [{ ...copy, edited: roomVersion(room) !== copy.left }] : [];
  });
  return { changed, removed: copies.removed };
}

// The way back from changes made outside the editor: when a room is copied, when its copy goes, and how it
// comes back. See docs/architecture/room-map.md.
import type { TFunction } from "i18next";

import { areBoundAlike, boundAs, isBound, type SavedStrip } from "@/features/strips/model/placementStrip";
import { REMOVED_ROOMS_MAX, type StoredChangedRoom, type StoredRemovedRoom, type StoredRoomCopies, type StoredRoomCopy } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX, type StoredRoomLayout, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { heldInPlace } from "./backlight";
import { deleteOpenRoom, deleteRoom, normalizeRoomLayouts, reconcileRoomSwitch, type RoomLayoutsWrite } from "./roomLayouts";
import { keepRoomNumbers, numberedRooms } from "./roomNames";
import { roomVersion } from "./roomVersion";
import { normalizeRoomCopies, type StoredRooms } from "./storedRooms";

const isAs = (room: RoomMapConfig, copy: StoredRoomCopy) => roomVersion(room) === roomVersion(copy.config);

/** The room's copy, or none once the room is as the copy again: there is nothing to take back. */
export const copyOfNow = <T extends StoredRoomCopy>(copy: T | undefined, now: RoomMapConfig): T | undefined => (copy && isAs(now, copy) ? undefined : copy);

/** The copy after a change from outside: of the room before the first one. `left` goes along only from where the
 *  last one left it, or the user's edits in between would no longer count as edits. */
export function copyAfterOutside(copy: StoredRoomCopy | undefined, was: RoomMapConfig, now: RoomMapConfig, at: number): StoredRoomCopy | undefined {
  const known = copyOfNow(copy, was);
  if (!known) return copyOfNow({ config: was, at, left: roomVersion(now) }, now);
  return copyOfNow(known.left === roomVersion(was) ? { ...known, left: roomVersion(now) } : known, now);
}

/** The same once the room was changed by no person: its lights read, or the room opened. */
export const copyMovedAlong = <T extends StoredRoomCopy>(copy: T, was: RoomMapConfig, now: RoomMapConfig): T =>
  was !== now && copy.left === roomVersion(was) ? { ...copy, left: roomVersion(now) } : copy;

/** The copies with `copy` as the one of the room. */
export function withCopy(copies: StoredRoomCopies, roomId: string, copy: StoredRoomCopy | undefined): StoredRoomCopies {
  const found = copies.changed.find((one) => one.roomId === roomId);
  if (copy === found) return copies;
  const others = copies.changed.filter((one) => one !== found);
  return { ...copies, changed: copy ? [...others, { ...copy, roomId }] : others };
}

/** Without the copy of a room that is not in the list: whoever deleted it there had decided. */
function copiesOfListed(copies: StoredRoomCopies, { rooms }: StoredRoomLayouts): StoredRoomCopies {
  const changed = copies.changed.filter((copy) => rooms.some((room) => room.id === copy.roomId));
  return changed.length === copies.changed.length ? copies : { ...copies, changed };
}

/** The copies once the list is another: every write of the list goes through here. A room that opened by it had
 *  its lights and strips settled, which is no edit. */
export function copiesAfterList(copies: StoredRoomCopies, before: StoredRoomLayouts, after: StoredRoomLayouts, open: RoomMapConfig): StoredRoomCopies {
  const kept = copiesOfListed(copies, after);
  const was = after.activeId === before.activeId ? undefined : before.rooms.find((room) => room.id === after.activeId)?.config;
  const copy = kept.changed.find((one) => one.roomId === after.activeId);
  return was && copy ? withCopy(kept, copy.roomId, copyMovedAlong(copy, was, open)) : kept;
}

/** The part of a write that holds the copies: nothing when they are as they were, and no key without any. */
export function copiesWrite(was: StoredRoomCopies, now: StoredRoomCopies): Pick<StoredRooms, "roomCopies"> {
  if (was === now) return {};
  return { roomCopies: now.changed.length > 0 || now.removed.length > 0 ? now : undefined };
}

/** Its strips bound as they are in the room by now: which light a strip is and where that is plugged in is the
 *  device's, and the placement's own id says which strip. */
function onPortsNow(current: RoomMapConfig, copy: RoomMapConfig): RoomMapConfig {
  const usbStrips = copy.usbStrips.map((strip) => {
    const now = current.usbStrips.find((other) => other.stripId === strip.stripId);
    if (!now || !isBound(now) || (now.portName === strip.portName && (now.lightId ?? strip.lightId) === strip.lightId)) return strip;
    const placed = isBound(strip) ? strip : heldInPlace(strip, copy.tvAnchor);
    return { ...boundAs(placed, now), ledCount: areBoundAlike(now, strip) && now.portName === strip.portName ? strip.ledCount : now.ledCount };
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

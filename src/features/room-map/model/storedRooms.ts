import { repairRoom } from "@/features/persistence/damagedRecords";
import type { StoredChangedRoom, StoredRemovedRoom, StoredRoomCopies, StoredRoomCopy } from "@/shared/contracts/roomCopies";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, type RoomMapConfig } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";

import { isRecord, roomName, roomNumber } from "./roomLabel";
import { roomVersion } from "./roomVersion";

export type StoredRooms = Pick<ShellState, "roomMap" | "roomLayouts" | "roomCopies">;

const isRoom = (config: unknown): config is RoomMapConfig => isRecord(config);

/** Whole, whatever is in it: the very same when nothing was damaged. Without a size it is no room. */
function wholeRoom(config: unknown): RoomMapConfig | null {
  if (!isRecord(config) || !isRecord(config.dimensions)) return null;
  const damaged: string[] = [];
  const repaired = repairRoom(config, "", damaged);
  const room = damaged.length > 0 ? repaired : config;
  const lists = (["hueChannels", "usbStrips", "furniture", "zones", "imageLayers"] as const).filter((key) => room[key] == null);
  return (lists.length > 0 ? { ...room, ...Object.fromEntries(lists.map((key) => [key, []])) } : room) as unknown as RoomMapConfig;
}

/**
 * The copies as this build reads them. One without a readable room is left out, anything else that is damaged
 * costs only itself, and what a newer build keeps beside them stays. Never cut to a number: a room that was
 * removed is lost for good if it is not in here.
 */
export function normalizeRoomCopies(stored: unknown): StoredRoomCopies {
  const { changed, removed, ...rest } = isRecord(stored) ? stored : {};
  const records = (value: unknown) => (Array.isArray(value) ? value.filter(isRecord) : []);
  const copyOf = <T extends Record<string, unknown>>(raw: T): (T & StoredRoomCopy) | null => {
    const config = wholeRoom(raw.config);
    return config && { ...raw, config, at: Number.isFinite(raw.at) ? (raw.at as number) : 0, left: typeof raw.left === "string" ? raw.left : "" };
  };

  const ofRooms = new Set<unknown>();
  const copies = records(changed).flatMap((raw): StoredChangedRoom[] => {
    const copy = copyOf(raw);
    if (!copy || typeof raw.roomId !== "string" || ofRooms.has(raw.roomId)) return [];
    ofRooms.add(raw.roomId);
    return [{ ...copy, roomId: raw.roomId }];
  });
  const ids = new Set<string>();
  const gone = records(removed).flatMap((raw, index): StoredRemovedRoom[] => {
    const copy = copyOf(raw);
    if (!copy) return [];
    const { left: _left, name: rawName, number: rawNumber, before: rawBefore, ...room } = copy as typeof copy & Record<string, unknown>;
    let id = typeof raw.id === "string" && raw.id.length > 0 ? raw.id : `removed-${index + 1}`;
    while (ids.has(id)) id = `${id}-${index + 1}`;
    ids.add(id);
    const [name, number] = [roomName(rawName), roomNumber(rawNumber)];
    const before = isRecord(rawBefore) ? copyOf(rawBefore) : null;
    const place = Number.isSafeInteger(raw.place) && (raw.place as number) >= 0 ? (raw.place as number) : Number.MAX_SAFE_INTEGER;
    return [{ ...room, id, place, ...(name !== undefined ? { name } : {}), ...(number ? { number } : {}), ...(before ? { before } : {}) }];
  });
  return { ...rest, changed: copies, removed: gone };
}

/**
 * Every room on file through `edit`: the open one, those kept beside it, and the copies of both. The one walk
 * for a change that no person made, such as new numbers from the bridge: a room that nobody had edited since a
 * change from outside still counts so after it. Only the keys that changed. Rust has its own (`kept_rooms`).
 */
export function mapStoredRooms(stored: StoredRooms, edit: (room: RoomMapConfig, isOpen: boolean) => RoomMapConfig): Partial<StoredRooms> {
  const write: Partial<StoredRooms> = {};
  const edited = new Map<string, { was: RoomMapConfig; now: RoomMapConfig }>();
  const through = (id: string, was: RoomMapConfig, isOpen: boolean) => {
    const now = edit(was, isOpen);
    if (now !== was && !edited.has(id)) edited.set(id, { was, now });
    return now;
  };

  const open = stored.roomMap ?? DEFAULT_ROOM_MAP;
  const roomMap = through(stored.roomLayouts?.activeId ?? FIRST_ROOM_ID, open, true);
  if (roomMap !== open) write.roomMap = roomMap;

  const layouts = stored.roomLayouts;
  if (layouts && Array.isArray(layouts.rooms as unknown)) {
    const rooms = layouts.rooms.map((kept) => {
      if (!isRoom(kept?.config)) return kept;
      const config = through(kept.id, kept.config, false);
      return config === kept.config ? kept : { ...kept, config };
    });
    if (rooms.some((room, i) => room !== layouts.rooms[i])) write.roomLayouts = { ...layouts, rooms };
  }

  if (stored.roomCopies == null) return write;
  const copies = normalizeRoomCopies(stored.roomCopies);
  const stillLeft = <T extends { left: string }>(copy: T, room: { was: RoomMapConfig; now: RoomMapConfig } | undefined): T =>
    room && copy.left === roomVersion(room.was) ? { ...copy, left: roomVersion(room.now) } : copy;
  const copied = <T extends { config: RoomMapConfig }>(copy: T): T => {
    const config = edit(copy.config, false);
    return config === copy.config ? copy : { ...copy, config };
  };
  const changed = copies.changed.map((copy) => stillLeft(copied(copy), edited.get(copy.roomId)));
  const removed = copies.removed.map((room) => {
    const now = copied(room);
    if (!room.before) return now;
    const before = stillLeft(copied(room.before), { was: room.config, now: now.config });
    return before === room.before ? now : { ...now, before };
  });
  const isSame = changed.every((copy, i) => copy === copies.changed[i]) && removed.every((room, i) => room === copies.removed[i]);
  if (!isSame) write.roomCopies = { ...copies, changed, removed };
  return write;
}

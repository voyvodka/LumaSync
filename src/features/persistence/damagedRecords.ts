import type { ShellState } from "@/shared/contracts/shell";

type Json = Record<string, unknown>;

const isRecord = (value: unknown): value is Json => typeof value === "object" && value !== null && !Array.isArray(value);

const ROOM_LISTS = ["hueChannels", "zones", "hueZones", "usbStrips", "furniture", "imageLayers"] as const;

/**
 * A stored state with what a crash or a hand edit broke taken out, so the steps after it can read
 * every record: a step that throws on one bad record used to leave the whole file at its old
 * version, at every launch. The log names where, never what: a record may hold a key.
 */
export function dropDamagedRecords(state: ShellState): ShellState {
  const damaged: string[] = [];
  const next: Json = { ...state };

  for (const key of ["roomMap", "lightingMode", "roomLayouts", "roomCopies"]) {
    if (next[key] == null || isRecord(next[key])) continue;
    damaged.push(key);
    delete next[key];
  }
  if (isRecord(next.roomMap)) next.roomMap = repairRoom(next.roomMap, "roomMap", damaged);
  if (isRecord(next.roomLayouts)) next.roomLayouts = repairLayouts(next.roomLayouts, damaged);
  if (isRecord(next.roomCopies)) next.roomCopies = repairCopies(next.roomCopies, damaged);

  if (damaged.length === 0) return state;
  console.warn(`[LumaSync] migration: dropped or repaired damaged records in ${damaged.join(", ")}; the rest is kept`);
  return next as unknown as ShellState;
}

/** `null` reads as absent everywhere, so only a wrong shape is damage. */
function records(value: unknown, at: string, damaged: string[]): Json[] {
  const list = Array.isArray(value) ? value : [];
  const kept = list.filter(isRecord);
  if (!Array.isArray(value) || kept.length < list.length) damaged.push(at);
  return kept;
}

/** The room with its damaged records out, each named under `at` in `damaged`. */
export function repairRoom(room: Json, at: string, damaged: string[]): Json {
  const next = { ...room };
  for (const key of ROOM_LISTS) {
    if (next[key] != null) next[key] = records(next[key], `${at}.${key}`, damaged);
  }
  const channels = (next.hueChannels ?? []) as Json[];
  for (const key of ["zones", "hueZones"]) {
    if (next[key] == null) continue;
    next[key] = (next[key] as Json[]).map((zone) => {
      // A logical zone (up to 1.4) has no area and is dropped by 1 → 2, so there is nothing to repair.
      if (Array.isArray(zone.channelIndices) || typeof zone.entertainmentAreaId !== "string") return zone;
      damaged.push(`${at}.${key}.channelIndices`);
      const bound = channels.filter((channel) => channel.zoneId === zone.id).map((channel) => channel.channelIndex);
      return { ...zone, channelIndices: bound };
    });
  }
  return next;
}

function repairLayouts(layouts: Json, damaged: string[]): Json {
  const rooms = records(layouts.rooms, "roomLayouts.rooms", damaged).map((room) => {
    if (room.config == null) return room;
    if (isRecord(room.config)) return { ...room, config: repairRoom(room.config, "roomLayouts.rooms.config", damaged) };
    damaged.push("roomLayouts.rooms.config");
    const { config: _broken, ...rest } = room;
    return rest;
  });
  return { ...layouts, rooms };
}

/** A copy whose room is no room says nothing, and one that holds another keeps its own. */
function repairCopies(copies: Json, damaged: string[]): Json {
  const repair = (value: unknown, at: string) =>
    (value == null ? [] : records(value, at, damaged)).flatMap((copy) => {
      if (isRecord(copy.config)) return [{ ...copy, config: repairRoom(copy.config, `${at}.config`, damaged) }];
      damaged.push(`${at}.config`);
      return [];
    });
  const removed = repair(copies.removed, "roomCopies.removed").map(({ before, ...room }: Json) => {
    const [own] = before == null ? [] : repair([before], "roomCopies.removed.before");
    return own ? { ...room, before: own } : room;
  });
  return { ...copies, changed: repair(copies.changed, "roomCopies.changed"), removed };
}

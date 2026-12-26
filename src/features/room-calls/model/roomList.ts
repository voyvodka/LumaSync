// The list of rooms under one call: what each change of it makes of the rooms, worked out alike for a trial and for good.
import type { TFunction } from "i18next";

import { putBackKept, type RoomsNow, setRoomAside } from "@/features/room-map/model/roomCopies";
import { addRoom, renameRoom, type RoomLayoutsWrite, switchRoom } from "@/features/room-map/model/roomLayouts";
import { BLANK_TEMPLATE_ID, keepRoomNumbers, removedRoomName, roomNames } from "@/features/room-map/model/roomNames";
import { applyRoomTemplate } from "@/features/room-map/model/roomTemplate";
import { roomVersion, shortHash } from "@/features/room-map/model/roomVersion";
import { roomBeforeOutside } from "@/features/room-map/state/roomWriter";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { REMOVED_ROOMS_MAX } from "@/shared/contracts/roomCopies";
import { ROOM_LAYOUTS_MAX, type StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { DEFAULT_ROOM_MAP, resolveLaidOut, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { ID_MAX } from "./limits";
import { cleaned, type Fields, fields, id, name, needed, oneOf, record, text, yesOrNo } from "./shape";
import { type CalledRooms, refuse } from "./wire";

export const once = text(64, 8);
export const seen = text(64);

/** The room called so, as it is now. */
export function roomIn({ layouts, open }: RoomsNow, roomId: string): RoomMapConfig {
  const room = roomId === layouts.activeId ? open : layouts.rooms.find((one) => one.id === roomId)?.config;
  return room ?? refuse("not_found", { about: roomId });
}

/** A name of which nothing would be seen gives way to the room's number. */
const shown = (name: string | undefined, at: number, t: TFunction): string => cleaned(name ?? "") || t("roomMap:rooms.defaultName", { N: String(at + 1) });

export const nameOfRoom = ({ layouts, open }: Pick<RoomsNow, "layouts" | "open">, roomId: string, t: TFunction): string =>
  shown(roomNames(layouts, open, t).get(roomId), layouts.rooms.findIndex((room) => room.id === roomId), t);

export function describeRooms(rooms: RoomsNow, t: TFunction): CalledRooms {
  const names = roomNames(rooms.layouts, rooms.open, t);
  return {
    open: rooms.layouts.activeId,
    rooms: rooms.layouts.rooms.map((room, at) => ({ id: room.id, name: shown(names.get(room.id), at, t) })).filter(({ id }) => id.length <= ID_MAX),
    removed: rooms.copies.removed.map((room, at) => ({ id: room.id, name: shown(removedRoomName(room, t), at, t) })).filter(({ id }) => id.length <= ID_MAX),
  };
}

/** Of a room that `once` makes: the same word again finds it, and makes no second one. */
export const roomIdOf = (word: string): string => `room-${shortHash(word)}`;

/** Whether the room that a call makes is there from an earlier one. One that was set aside since is not made again. */
export function isMade({ layouts, copies }: RoomsNow, roomId: string): boolean {
  if (layouts.rooms.some((room) => room.id === roomId)) return true;
  if (copies.removed.some((room) => room.id === roomId)) refuse("not_found", { about: roomId });
  if (layouts.rooms.length >= ROOM_LAYOUTS_MAX) refuse("full", { most: ROOM_LAYOUTS_MAX });
  return false;
}

const BLANK: RoomMapConfig = { ...DEFAULT_ROOM_MAP, laidOut: { template: BLANK_TEMPLATE_ID } };

/** An empty room beside the open one, as the editor's own: with its lights, its strips and its finish. */
export const blankRoom = ({ open }: RoomsNow): RoomMapConfig => applyRoomTemplate(open, BLANK);

export const withRoom = ({ layouts, open }: RoomsNow, room: { id: string; name?: string; config: RoomMapConfig }): RoomLayoutsWrite => addRoom(layouts, open, room) ?? refuse("failed");

const SHAPES = {
  open: { room: id, trial: yesOrNo },
  copy: { room: id, once, name, trial: yesOrNo },
  rename: { room: id, name, trial: yesOrNo },
  set_aside: { room: id, seen, trial: yesOrNo },
  put_back: { room: id, seen, trial: yesOrNo },
  undo: { room: id, trial: yesOrNo },
};

type Doing = keyof typeof SHAPES;
type Asked<D extends Doing> = { do: D; room: string; trial: boolean } & Omit<Fields<(typeof SHAPES)[D]>, "room" | "trial">;
export type ListChange = { do: "open" | "undo"; room: string; trial: boolean } | (Asked<"copy"> & { once: string }) | (Asked<"rename"> & { name: string }) | ((Asked<"set_aside"> | Asked<"put_back">) & { seen: string });

export function readListChange(value: unknown): ListChange {
  const what = oneOf(...(Object.keys(SHAPES) as Doing[]))(record(value, "with").do, "do");
  const given: Record<string, unknown> = fields(value, "", SHAPES[what]);
  for (const key of ["room", "once", "seen"]) if (key in SHAPES[what]) needed(given[key], key);
  // Without letters it would be named by its number again, which nobody asked for.
  if (what === "rename" && !given.name) needed(undefined, "name");
  return { trial: false, ...given, do: what } as unknown as ListChange;
}

export function copiedInto({ layouts, open, copies }: RoomsNow, change: Extract<ListChange, { do: "copy" }>): StoredRoomLayouts {
  const config = roomIn({ layouts, open, copies }, change.room);
  const own = change.name || layouts.rooms.find((room) => room.id === change.room)?.name;
  const laidOut = resolveLaidOut(config);
  // It counts as worked on, as the editor's own copy does, or the next template would take its place.
  const kept: RoomMapConfig = laidOut ? { ...config, laidOut: { ...laidOut, edited: true } } : config;
  return { ...layouts, rooms: [...layouts.rooms, { id: roomIdOf(change.once), ...(own && { name: own }), config: kept }] };
}

export const renamed = (rooms: RoomsNow, { room, name: to }: Extract<ListChange, { do: "rename" }>): StoredRoomLayouts => {
  roomIn(rooms, room);
  return renameRoom(rooms.layouts, room, to);
};

export function opened(rooms: RoomsNow, roomId: string, strips: readonly SavedStrip[], newStripId: () => string): RoomLayoutsWrite {
  roomIn(rooms, roomId);
  return switchRoom(rooms.layouts, rooms.open, roomId, strips, newStripId) ?? refuse("failed");
}

/** Refuses a room that is another than the one that was read. */
export const seenAs = (config: RoomMapConfig, said: string, roomId: string): void => {
  if (roomVersion(config) !== said) refuse("changed", { about: roomId });
};

/** The rooms once `change` is done, or its refusal. Writes nothing. */
export function listAfter(rooms: RoomsNow, change: ListChange, strips: readonly SavedStrip[], t: TFunction): RoomsNow {
  const { layouts, open, copies } = rooms;
  const listed = (next: StoredRoomLayouts, nowOpen = open): RoomsNow => ({ layouts: keepRoomNumbers(layouts, open, next, nowOpen, t), open: nowOpen, copies });
  let ids = 0;
  const stripId = () => `trial-${ids++}`;
  switch (change.do) {
    case "open": {
      if (change.room === layouts.activeId) return rooms;
      const write = opened(rooms, change.room, strips, stripId);
      return listed(write.roomLayouts, write.roomMap);
    }
    case "copy":
      roomIn(rooms, change.room);
      return isMade(rooms, roomIdOf(change.once)) ? rooms : listed(copiedInto(rooms, change));
    case "rename":
      return listed(renamed(rooms, change));
    case "set_aside": {
      seenAs(roomIn(rooms, change.room), change.seen, change.room);
      const write = setRoomAside(rooms, change.room, 0, strips, stripId, t);
      if (typeof write === "string") return refuseRemoval(write, change.room);
      return { layouts: write.roomLayouts, open: write.roomMap, copies: write.roomCopies };
    }
    case "undo": {
      roomIn(rooms, change.room);
      const before = roomBeforeOutside(rooms, change.room);
      return typeof before === "string" ? refuseUndo(before, change.room) : withRoomAs(rooms, change.room, before);
    }
    case "put_back": {
      const now = roomIn(rooms, change.room);
      seenAs(now, change.seen, change.room);
      const copy = copies.changed.find((one) => one.roomId === change.room) ?? refuse("not_found", { about: change.room });
      if (roomVersion(now) !== copy.left) refuse("changed", { about: change.room });
      return withRoomAs(rooms, change.room, putBackKept(now, copy.config));
    }
  }
}

function withRoomAs(rooms: RoomsNow, roomId: string, config: RoomMapConfig): RoomsNow {
  const { layouts } = rooms;
  if (roomId === layouts.activeId) return { ...rooms, open: config };
  return { ...rooms, layouts: { ...layouts, rooms: layouts.rooms.map((room) => (room.id === roomId ? { ...room, config } : room)) } };
}

/** `none`: nothing was changed from outside since the app began, or it was undone. */
export const refuseUndo = (why: "none" | "edited", roomId: string): never => refuse(why === "none" ? "not_found" : "edited", { about: roomId });

export function refuseRemoval(why: "gone" | "last" | "full", roomId: string): never {
  if (why === "full") return refuse("full", { most: REMOVED_ROOMS_MAX });
  return refuse(why === "last" ? "last_room" : "not_found", { about: roomId });
}

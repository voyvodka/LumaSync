import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { StoredRemovedRoom } from "@/shared/contracts/roomCopies";
import type { StoredRoomLayout, StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { resolveLaidOut, type RoomMapConfig } from "@/shared/contracts/roomMap";

export const BLANK_TEMPLATE_ID = "empty";

/** Each template's name. Apart from the templates, which are read only as they are offered; one taken
 *  off the list keeps its name here, for the rooms laid out from it. */
export const TEMPLATE_NAMES = {
  tv55: "roomMap:templates.tv55.name",
  ldesk: "roomMap:templates.ldesk.name",
  fullroom: "roomMap:templates.fullroom.name",
  gaming: "roomMap:templates.gaming.name",
  bedroom: "roomMap:templates.bedroom.name",
  studio: "roomMap:templates.studio.name",
  showroom: "roomMap:templates.showroom.name",
  [BLANK_TEMPLATE_ID]: "roomMap:templates.empty.name",
} as const satisfies Record<string, TranslationKey>;

/** The name of the template a room is or was laid out from, or null for one this build does not know. */
export function templateName(config: Pick<RoomMapConfig, "laidOut"> | undefined, t: TFunction): string | null {
  const id = config && resolveLaidOut(config)?.template;
  return id !== undefined && Object.keys(TEMPLATE_NAMES).includes(id) ? t(TEMPLATE_NAMES[id as keyof typeof TEMPLATE_NAMES]) : null;
}

interface ShownRoom {
  name: string;
  of: string;
  n: number;
  /** The number it would have with no other room of its name, which is not stored. */
  alone: number;
}

type OpenRoom = Pick<RoomMapConfig, "laidOut">;
export interface ListedRooms {
  rooms: readonly StoredRoomLayout[];
  activeId: string;
}

function shownRooms({ rooms, activeId }: ListedRooms, open: OpenRoom, t: TFunction): Map<string, ShownRoom> {
  const listed = rooms.map((room, index) => {
    const config = room.id === activeId ? open : room.config;
    const template = config && resolveLaidOut(config)?.template;
    const text = room.name ?? (template === BLANK_TEMPLATE_ID ? null : templateName(config, t));
    const of = room.name !== undefined ? `name:${room.name}` : text === null ? "room" : `template:${template}`;
    const nameOf = (n: number) => (text === null ? t("roomMap:rooms.defaultName", { N: String(n) }) : n === 1 ? text : `${text} ${n}`);
    return { id: room.id, of, nameOf, alone: text === null ? index + 1 : 1, kept: room.number?.of === of ? room.number.n : undefined };
  });
  const taken = new Set<string>();
  const shown = new Map<string, ShownRoom>();
  const take = (room: (typeof listed)[number], n: number) => {
    const name = room.nameOf(n);
    // As many tries as there are names in the way: a translation that leaves the number out would never end.
    if (taken.has(name) && n - room.alone <= rooms.length) return false;
    taken.add(name);
    shown.set(room.id, { name, of: room.of, n, alone: room.alone });
    return true;
  };
  for (const room of listed) if (room.kept !== undefined && !taken.has(room.nameOf(room.kept))) take(room, room.kept);
  // The open room last: a template laid out in its place gave it a name the others may have already.
  for (const room of [...listed].sort((a, b) => Number(a.id === activeId) - Number(b.id === activeId))) {
    if (shown.has(room.id)) continue;
    let n = room.alone;
    while (!take(room, n)) n++;
  }
  return shown;
}

/** Every room's name as shown: the one the user typed, else its template's in the current language, else
 *  "Room N". The same name twice is numbered, and a room keeps its number while it keeps its name. `open`
 *  is the open room's config, which its entry does not hold. */
export function roomNames(list: ListedRooms, open: OpenRoom, t: TFunction): Map<string, string> {
  return new Map([...shownRooms(list, open, t)].map(([id, { name }]) => [id, name]));
}

/** The rooms as they are, each with the number it is shown with, whether or not the list would say the same. */
export function numberedRooms(list: ListedRooms, open: OpenRoom, t: TFunction): StoredRoomLayout[] {
  const shown = shownRooms(list, open, t);
  return list.rooms.map((room) => {
    const own = shown.get(room.id);
    return own ? { ...room, number: { of: own.of, n: own.n } } : room;
  });
}

/** What a removed room was called in the list. */
export const removedRoomName = (room: StoredRemovedRoom, t: TFunction): string => roomNames({ rooms: [room], activeId: "" }, {}, t).get(room.id) ?? "";

/** `to` with each room's number written where it can no longer be told from the list, so a room that is
 *  deleted, renamed or added changes no other's name. Each side with its own open room's config. */
export function keepRoomNumbers(from: ListedRooms, fromOpen: OpenRoom, to: StoredRoomLayouts, toOpen: OpenRoom, t: TFunction): StoredRoomLayouts {
  const numbered = (shown: ReadonlyMap<string, ShownRoom>, all: boolean) =>
    to.rooms.map(({ number: _number, ...room }): StoredRoomLayout => {
      const own = shown.get(room.id);
      return own && (all || own.n !== own.alone) ? { ...room, number: { of: own.of, n: own.n } } : room;
    });
  const before = numbered(shownRooms(from, fromOpen, t), true);
  return { ...to, rooms: numbered(shownRooms({ ...to, rooms: before }, toOpen, t), false) };
}

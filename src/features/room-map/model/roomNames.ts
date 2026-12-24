import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { StoredRoomLayout } from "@/shared/contracts/roomLayouts";
import { resolveLaidOut, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { numberedNames } from "./numberedNames";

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

/** Every room's name as shown: the one the user typed, else its template's in the current language, else
 *  "Room N" by its place in the list. The same name twice is numbered. `open` is the open room's config,
 *  which its entry does not hold. */
export function roomNames(rooms: readonly StoredRoomLayout[], activeId: string, open: Pick<RoomMapConfig, "laidOut">, t: TFunction): Map<string, string> {
  const at = new Map(rooms.map((room, index) => [room.id, index]));
  return numberedNames(rooms, (room) => {
    if (room.name !== undefined) return room.name;
    const config = room.id === activeId ? open : room.config;
    const blank = config && resolveLaidOut(config)?.template === BLANK_TEMPLATE_ID;
    return (!blank && templateName(config, t)) || t("roomMap:rooms.defaultName", { N: String((at.get(room.id) ?? 0) + 1) });
  });
}

import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";

import { addRoom, deleteRoom, renameRoom, switchRoom } from "../model/roomLayouts";
import { applyRoomTemplate } from "../model/roomTemplate";
import type { RoomTemplate } from "../model/roomTemplates";
import type { RoomChange, UseRoomMapStateReturn } from "./useRoomMapState";

const newStripId = () => `usb-${crypto.randomUUID()}`;

export interface RoomEntry {
  id: string;
  /** The stored name, or the localized default by its place in the list. */
  name: string;
  named: boolean;
}

export interface UseRoomsReturn {
  /** The file keeps rooms. False for a map from before them, or one never copied, named or added to. */
  kept: boolean;
  rooms: RoomEntry[];
  activeId: string;
  busy: boolean;
  /** The last change of rooms, or the open room's last save, did not reach the file. */
  failed: boolean;
  /** What just happened, for a live region. */
  announce: string;
  onSwitch: (id: string) => void;
  onCopy: () => void;
  /** A new room laid out from a template, the lights where they are. */
  onAddFromTemplate: (template: Pick<RoomTemplate, "config">) => void;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

/** The rooms the user keeps, over the one open in `useRoomMapState`. */
export function useRooms(
  state: Pick<UseRoomMapStateReturn, "roomId" | "layouts" | "changeRoom" | "editLayouts" | "roomBusy" | "roomFailed" | "error">,
): UseRoomsReturn {
  const { t } = useTranslation();
  const { roomId, layouts, changeRoom, editLayouts, roomBusy, roomFailed, error } = state;
  const [said, setSaid] = useState<"opened" | "failed" | null>(null);

  const rooms = useMemo(
    () =>
      (layouts?.rooms ?? [{ id: FIRST_ROOM_ID, name: undefined }]).map((room, index) => ({
        id: room.id,
        name: room.name ?? t("roomMap:rooms.defaultName", { N: String(index + 1) }),
        named: room.name !== undefined,
      })),
    [layouts, t],
  );

  const change = useCallback(
    (next: RoomChange) => {
      setSaid(null);
      void changeRoom(next).then((result) => {
        if (result !== "refused") setSaid(result);
      });
    },
    [changeRoom],
  );
  const edit = useCallback(
    (next: Parameters<typeof editLayouts>[0]) => {
      setSaid(null);
      void editLayouts(next).then((ok) => {
        if (!ok) setSaid("failed");
      });
    },
    [editLayouts],
  );

  const onSwitch = useCallback((id: string) => change((kept, room, strips) => switchRoom(kept, room, id, strips, newStripId)), [change]);
  const onCopy = useCallback(() => {
    const id = crypto.randomUUID();
    change((kept, room) => addRoom(kept, room, { id, config: room }));
  }, [change]);
  const onAddFromTemplate = useCallback(
    (template: Pick<RoomTemplate, "config">) => {
      const id = crypto.randomUUID();
      const laidOut = template.config();
      change((kept, room) => addRoom(kept, room, { id, config: applyRoomTemplate(room, laidOut) }));
    },
    [change],
  );
  const onRename = useCallback((id: string, name: string) => edit((kept) => renameRoom(kept, id, name)), [edit]);
  const onDelete = useCallback((id: string) => edit((kept) => deleteRoom(kept, id)), [edit]);

  const openName = rooms.find((room) => room.id === roomId)?.name ?? "";
  return {
    kept: layouts !== null,
    rooms,
    activeId: roomId,
    busy: roomBusy,
    failed: roomFailed || error !== null,
    announce: said === "failed" ? t("roomMap:rooms.saveFailed") : said === "opened" ? t("roomMap:rooms.trigger", { name: openName }) : "",
    onSwitch,
    onCopy,
    onAddFromTemplate,
    onRename,
    onDelete,
  };
}

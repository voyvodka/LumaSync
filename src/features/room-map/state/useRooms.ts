import { useCallback, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FIRST_ROOM_ID, ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { addRoom, copyRoom, deleteOpenRoom, deleteRoom, goBack, renameRoom, switchRoom } from "../model/roomLayouts";
import { roomNames, templateName } from "../model/roomNames";
import { applyRoomTemplate, isRoomWorkedOn } from "../model/roomTemplate";
import { changesNothing } from "./roomMapReducer";
import type { RoomChange, RoomChangeResult, UseRoomMapStateReturn } from "./useRoomMapState";
import type { RoomNoticeControls } from "./useRoomNotice";

const newStripId = () => `usb-${crypto.randomUUID()}`;

export interface RoomEntry {
  id: string;
  /** As shown: the typed name, the template's, or the localized default, numbered when it comes twice. */
  name: string;
  /** What the user typed; absent for a room never named. */
  typed?: string;
}

export interface TemplatePick {
  /** `here` from the first screen, where nothing is in the room whatever it is called; `beside` from the
   *  list, where a new room is what was asked for. Without either, the room's own state says. */
  to?: "here" | "beside";
  /** The very room the preview drew, so what opens is the same to the 3D view and its morph plays on. */
  shown?: RoomMapConfig;
}

export interface UseRoomsReturn {
  /** There is more than one room. */
  kept: boolean;
  rooms: RoomEntry[];
  activeId: string;
  busy: boolean;
  /** The last change of rooms, or to their list, did not reach the file. */
  failed: boolean;
  /** What just happened, for a live region. */
  announce: string;
  /** There are as many rooms as there can be. */
  full: boolean;
  /** A template would open beside this room, and there is no space for one more. */
  noSpace: boolean;
  onSwitch: (id: string) => void;
  onCopy: () => void;
  /** Lays `template` out: in this room's place while nothing here would be lost, else as a new room
   *  beside it, the answer then a promise for its write. */
  onPick: (template: RoomMapConfig, pick?: TemplatePick) => "replaced" | Promise<RoomChangeResult>;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

type RoomsState = Pick<UseRoomMapStateReturn, "config" | "roomId" | "layouts" | "replace" | "undo" | "changeRoom" | "editLayouts" | "roomBusy" | "roomFailed">;

/** The rooms the user keeps, over the one open in `useRoomMapState`, and what is said of each change. */
export function useRooms(state: RoomsState, notice: RoomNoticeControls): UseRoomsReturn {
  const { t } = useTranslation();
  const { config, roomId, layouts, changeRoom, editLayouts, roomBusy, roomFailed } = state;
  const { line, show, clear } = notice;
  const [said, setSaid] = useState(false);

  const list = useMemo(() => layouts?.rooms ?? [{ id: FIRST_ROOM_ID }], [layouts]);
  const { laidOut } = config;
  const rooms = useMemo<RoomEntry[]>(() => {
    const names = roomNames(list, roomId, { laidOut }, t);
    return list.map((room) => ({ id: room.id, name: names.get(room.id) ?? "", ...(room.name !== undefined ? { typed: room.name } : {}) }));
  }, [list, roomId, laidOut, t]);

  const open = rooms.find((room) => room.id === roomId);
  const full = rooms.length >= ROOM_LAYOUTS_MAX;
  const workedOn = isRoomWorkedOn(config, open?.typed);

  // What the operations read as they run: a press held over from a line outlives the render it was shown in.
  const latest = useRef({ state, open, list, workedOn });
  latest.current = { state, open, list, workedOn };

  const failedLine = useCallback((text: string, again: () => void) => show({ text, action: { label: t("roomMap:persistRetry"), onPress: again } }), [show, t]);

  const change = useCallback(
    async (next: RoomChange): Promise<RoomChangeResult> => {
      // A way back to a room this change may take away.
      clear();
      setSaid(false);
      const result = await changeRoom(next);
      setSaid(result === "opened");
      return result;
    },
    [changeRoom, clear],
  );

  /** Another room opens, or the change is said to have failed with a way to try again. */
  const move = useCallback(
    (next: RoomChange) => {
      const run = () =>
        void change(next).then((result) => {
          if (result === "failed") failedLine(t("roomMap:rooms.changeFailed"), run);
        });
      run();
    },
    [change, failedLine, t],
  );

  /** A new room beside this one, and the way back to it. */
  const add = useCallback(
    async (laid: Pick<RoomMapConfig, "laidOut"> & { name?: string }, next: (id: string) => RoomChange): Promise<RoomChangeResult> => {
      const { open: left, list: now, state: at } = latest.current;
      if (!left) return "refused";
      // The open room's own entry holds no config; its name is still one to number the new one after.
      const before = now.map((room) => (room.id === left.id ? { ...room, config: at.config } : room));
      const id = crypto.randomUUID();
      const result = await change(next(id));
      if (result === "failed") failedLine(t("roomMap:rooms.openFailed"), () => void add(laid, next));
      if (result !== "opened") return result;
      const name = roomNames([...before, { id, name: laid.name }], id, laid, t).get(id) ?? "";
      const back = () => move((kept, room, strips) => goBack(kept, room, left.id, strips, newStripId));
      // Read out with the line, which names the room.
      setSaid(false);
      show({ text: t("roomMap:rooms.opened", { name, old: left.name }), action: { label: t("roomMap:rooms.back"), onPress: back }, undo: back });
      return result;
    },
    [change, failedLine, move, show, t],
  );

  const onPick = useCallback(
    (template: RoomMapConfig, { to, shown }: TemplatePick = {}) => {
      const { state: now, workedOn: keep, list: before } = latest.current;
      if (to === "here" || (to === undefined && !keep)) {
        const next = shown ?? applyRoomTemplate(now.config, template);
        // A blank room over the empty map is stored with nothing to undo.
        const undoable = !changesNothing(now.config, next);
        now.replace(next);
        setSaid(false);
        show({
          text: t("roomMap:rooms.replaced", { name: templateName(template, t) ?? t("roomMap:rooms.defaultName", { N: "1" }) }),
          ...(undoable ? { action: { label: t("roomMap:rooms.undo"), onPress: () => latest.current.state.undo() } } : {}),
        });
        return "replaced";
      }
      if (before.length >= ROOM_LAYOUTS_MAX) return Promise.resolve<RoomChangeResult>("refused");
      return add(template, (id) => (kept, room) => {
        const laid = applyRoomTemplate(room, template);
        return addRoom(kept, room, { id, config: shown && changesNothing(shown, laid) ? shown : laid });
      });
    },
    [add, show, t],
  );

  const onCopy = useCallback(() => {
    const { state: now, open: from } = latest.current;
    void add({ laidOut: now.config.laidOut, name: from?.typed }, (id) => (kept, room) => copyRoom(kept, room, id));
  }, [add]);

  const onSwitch = useCallback((id: string) => move((kept, room, strips) => switchRoom(kept, room, id, strips, newStripId)), [move]);

  const edit = useCallback(
    (next: Parameters<typeof editLayouts>[0]) => {
      const run = () => {
        clear();
        setSaid(false);
        void editLayouts(next).then((ok) => {
          if (!ok) failedLine(t("roomMap:rooms.changeFailed"), run);
        });
      };
      run();
    },
    [clear, editLayouts, failedLine, t],
  );
  const onRename = useCallback((id: string, name: string) => edit((kept) => renameRoom(kept, id, name)), [edit]);
  const onDelete = useCallback(
    (id: string) => {
      if (id === latest.current.state.roomId) move((kept, room, strips) => (kept.activeId === id ? deleteOpenRoom(kept, room, strips, newStripId) : null));
      else edit((kept) => deleteRoom(kept, id));
    },
    [edit, move],
  );

  return {
    kept: rooms.length > 1,
    rooms,
    activeId: roomId,
    busy: roomBusy,
    // As long as the line that says so: the next edit ends both.
    failed: roomFailed && line !== null,
    announce: said ? t("roomMap:rooms.trigger", { name: open?.name ?? "" }) : "",
    full,
    noSpace: full && workedOn,
    onSwitch,
    onCopy,
    onPick,
    onRename,
    onDelete,
  };
}

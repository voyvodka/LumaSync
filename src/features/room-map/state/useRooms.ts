import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { FIRST_ROOM_ID, ROOM_LAYOUTS_MAX } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";

import { storedRoom } from "../model/hueLamps";
import { addRoom, copyRoom, deleteOpenRoom, deleteRoom, goBack, renameRoom, switchRoom } from "../model/roomLayouts";
import { keepRoomNumbers, type ListedRooms, roomNames, templateName } from "../model/roomNames";
import { applyRoomTemplate, isRoomWorkedOn } from "../model/roomTemplate";
import { changesNothing } from "./roomMapReducer";
import { newStripId } from "./roomWriter";
import type { RoomChange, RoomChangeResult, RoomListEdit, UseRoomMapStateReturn } from "./useRoomMapState";
import type { RoomNoticeControls } from "./useRoomNotice";

/** Decided on the rooms as they are listed at that moment, for the drawer and again as a pick is written:
 *  a room whose delete was still on its way had a template take the last copy of its strip. */
const workedOn = (room: RoomMapConfig, { rooms, activeId }: ListedRooms) =>
  isRoomWorkedOn(room, rooms.find((one) => one.id === activeId)?.name, rooms.flatMap((one) => one.config ?? []));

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
  /** Bumped as a room opens by going back to it, and not by picking it in the list. */
  backSeq: number;
  /** There are as many rooms as there can be. */
  full: boolean;
  /** A template would open beside this room, and there is no space for one more. */
  noSpace: boolean;
  onSwitch: (id: string) => void;
  onCopy: () => void;
  /** Lays `template` out: in this room's place while nothing here would be lost, else as a new room
   *  beside it. `here`, at once. */
  onPick: (template: RoomMapConfig, pick?: TemplatePick) => Promise<"replaced" | RoomChangeResult>;
  onRename: (id: string, name: string) => void;
  onDelete: (id: string) => void;
}

type RoomsState = Pick<UseRoomMapStateReturn, "config" | "roomId" | "layouts" | "replace" | "undo" | "changeRoom" | "editLayouts" | "roomBusy">;

/** The rooms the user keeps, over the one open in `useRoomMapState`, and what is said of each change. */
export function useRooms(state: RoomsState, notice: RoomNoticeControls): UseRoomsReturn {
  const { t } = useTranslation();
  const { config, roomId, layouts, changeRoom, editLayouts, roomBusy } = state;
  const { line, show, retry } = notice;
  const [said, setSaid] = useState(false);
  const [backSeq, setBackSeq] = useState(0);

  const list = useMemo(() => layouts?.rooms ?? [{ id: FIRST_ROOM_ID }], [layouts]);
  const { laidOut } = config;
  const rooms = useMemo<RoomEntry[]>(() => {
    const names = roomNames({ rooms: list, activeId: roomId }, { laidOut }, t);
    return list.map((room) => ({ id: room.id, name: names.get(room.id) ?? "", ...(room.name !== undefined ? { typed: room.name } : {}) }));
  }, [list, roomId, laidOut, t]);

  const open = rooms.find((room) => room.id === roomId);
  const full = rooms.length >= ROOM_LAYOUTS_MAX;

  // What the operations read as they run: a press held over from a line outlives the render it was shown in.
  const latest = useRef({ state, open, list });
  latest.current = { state, open, list };

  // A retry can name a room after the line that says it opened was made.
  useEffect(() => {
    const nameOf = (id: string) => rooms.find((room) => room.id === id)?.name;
    show((now) => {
      const [name, old] = now?.opened ? [nameOf(now.opened.id), nameOf(now.opened.old)] : [];
      const text = name !== undefined && old !== undefined ? t("roomMap:rooms.opened", { name, old }) : now?.text;
      return now && text !== undefined && text !== now.text ? { ...now, text } : now;
    });
  }, [rooms, show, t]);

  const failedLine = useCallback((text: string, again: () => void) => show({ text, failed: true, action: { label: t("roomMap:persistRetry"), onPress: again } }), [show, t]);

  const change = useCallback(
    async (next: RoomChange): Promise<{ result: RoomChangeResult; names: ReadonlyMap<string, string> }> => {
      // A way back to a room this change may take away.
      show(null);
      setSaid(false);
      let names: ReadonlyMap<string, string> = new Map();
      const result = await changeRoom((kept, room, strips) => {
        const write = next(kept, room, strips);
        if (!write) return null;
        const roomLayouts = keepRoomNumbers(kept, room, write.roomLayouts, write.roomMap, t);
        names = roomNames(roomLayouts, write.roomMap, t);
        return { ...write, roomLayouts };
      });
      setSaid(result === "opened");
      return { result, names };
    },
    [changeRoom, show, t],
  );

  /** Another room opens, or the change is said to have failed with a way to try again. */
  const move = useCallback(
    (next: RoomChange, opened?: () => void) => {
      const run = () =>
        void change(next).then(({ result }) => {
          if (result === "opened") opened?.();
          if (result === "failed") failedLine(t("roomMap:rooms.changeFailed"), run);
        });
      run();
    },
    [change, failedLine, t],
  );

  /** A new room beside this one, and the way back to it. */
  const add = useCallback(
    async (next: (id: string) => RoomChange, again: () => void): Promise<RoomChangeResult> => {
      const { open: left } = latest.current;
      if (!left) return "refused";
      const id = crypto.randomUUID();
      const { result, names } = await change(next(id));
      if (result === "failed") failedLine(t("roomMap:rooms.openFailed"), again);
      if (result !== "opened") return result;
      const back = () => move((kept, room, strips) => goBack(kept, room, left.id, strips, newStripId), () => setBackSeq((n) => n + 1));
      // Read out with the line, which names the room.
      setSaid(false);
      show({ text: t("roomMap:rooms.opened", { name: names.get(id) ?? "", old: names.get(left.id) ?? "" }), action: { label: t("roomMap:rooms.back"), onPress: back }, undo: back, opened: { id, old: left.id } });
      return result;
    },
    [change, failedLine, move, show, t],
  );

  const onPick = useCallback(
    (template: RoomMapConfig, { to, shown }: TemplatePick = {}) => {
      const layOut = (room: RoomMapConfig) => {
        const laid = applyRoomTemplate(room, template);
        const seen = shown && storedRoom(shown);
        return seen && changesNothing(seen, laid) ? seen : laid;
      };
      const pick = async (): Promise<"replaced" | RoomChangeResult> => {
        if (to !== "here") {
          const decided = { here: false };
          const result = await add(
            (id) => (kept, room) => {
              decided.here = to === undefined && !workedOn(room, kept);
              return decided.here ? null : addRoom(kept, room, { id, config: layOut(room) });
            },
            () => void pick(),
          );
          if (!decided.here || result === "failed") return result;
        }
        const { state: now, list: before } = latest.current;
        const next = layOut(now.config);
        // A blank room over the empty map is stored with nothing to undo.
        const undoable = !changesNothing(now.config, next);
        const undo = () => latest.current.state.undo();
        now.replace(next);
        setSaid(false);
        // One room shows no name of its own, so the line says the template's.
        const name = before.length > 1 ? roomNames({ rooms: before, activeId: now.roomId }, next, t).get(now.roomId) : templateName(template, t);
        show({
          text: t("roomMap:rooms.replaced", { name: name ?? t("roomMap:rooms.defaultName", { N: "1" }) }),
          ...(undoable ? { action: { label: t("roomMap:rooms.undo"), onPress: undo }, undo } : {}),
        });
        return "replaced";
      };
      return pick();
    },
    [add, show, t],
  );

  const onCopy = useCallback(() => {
    void add((id) => (kept, room) => copyRoom(kept, room, id), onCopy);
  }, [add]);

  const onSwitch = useCallback(
    (id: string) => {
      // Going to a room whose delete failed is a change of mind.
      retry(id, (was) => (was?.deletes ? null : was));
      move((kept, room, strips) => switchRoom(kept, room, id, strips, newStripId));
    },
    [move, retry],
  );

  const edit = useCallback(
    (about: string, next: RoomListEdit, deletes = false) => {
      show(null);
      setSaid(false);
      const write = () => {
        const numbered: RoomListEdit = (kept, room) => {
          const edited = next(kept, room);
          return edited && keepRoomNumbers(kept, room, edited, room, t);
        };
        // The last one about a room is the one that counts, whether it failed or an earlier one did.
        void editLayouts(numbered).then((ok) => retry(about, () => (ok ? null : { run: write, deletes })));
      };
      write();
    },
    [editLayouts, retry, show, t],
  );
  const onRename = useCallback((id: string, name: string) => edit(id, (kept) => renameRoom(kept, id, name)), [edit]);
  const onDelete = useCallback(
    (id: string) => {
      if (id === latest.current.state.roomId) {
        move((kept, room, strips) => (kept.activeId === id ? deleteOpenRoom(kept, room, strips, newStripId) : null), () => retry(id, () => null));
      }
      else edit(id, (kept) => deleteRoom(kept, id), true);
    },
    [edit, move, retry],
  );

  return {
    kept: rooms.length > 1,
    rooms,
    activeId: roomId,
    busy: roomBusy,
    // As long as the line that says so: the next edit ends both.
    failed: line?.failed === true,
    announce: said ? t("roomMap:rooms.trigger", { name: open?.name ?? "" }) : "",
    backSeq,
    full,
    noSpace: full && workedOn(config, { rooms: list, activeId: roomId }),
    onSwitch,
    onCopy,
    onPick,
    onRename,
    onDelete,
  };
}

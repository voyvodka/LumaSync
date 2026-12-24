import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { shellStore } from "@/features/persistence/shellStore";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { ShellState } from "@/shared/contracts/shell";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import { parseCommandError } from "@/shared/contracts/status";
import type { LedStrip } from "@/shared/contracts/strips";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import { imageLabel } from "../model/imageLabel";
import { normalizeRoomLayouts, type RoomLayoutsWrite, writeIntoRoom } from "../model/roomLayouts";
import { mergeEditorSave } from "../model/roomMapMerge";
import { cubeZones } from "../model/zoneCube";
import {
  GESTURE_COALESCE_MS,
  initialRoomMapState,
  type RoomMapAction,
  roomMapReducer,
  type RoomMapPatch,
} from "./roomMapReducer";

export interface ApplyOptions {
  /** Consecutive applies under one key inside the coalescing window are one
   *  undo step and one save — a held arrow key, a slider being dragged. */
  gesture?: string;
  /** The key auto-repeated or the pointer is still down, so it belongs to the open gesture regardless of time. */
  continued?: boolean;
  /** The room's size or finish, which leave a room laid out from a template as good as untouched. */
  keepsLaidOut?: boolean;
}

/** Makes another room the open one: handed the layouts, this room and the saved strips as they are
 *  stored, the room's last edits in it. `null` when there is no such change to make. */
export type RoomChange = (layouts: StoredRoomLayouts, room: RoomMapConfig, strips: readonly LedStrip[]) => RoomLayoutsWrite | null;
/** A change to the list, handed it and the open room as they are stored. */
export type RoomListEdit = (layouts: StoredRoomLayouts, open: RoomMapConfig) => StoredRoomLayouts | null;
/** `refused`: another change was under way, or this one no longer applies. */
export type RoomChangeResult = "opened" | "failed" | "refused";

interface RoomRequest {
  change: RoomChange;
  resolve: (result: RoomChangeResult) => void;
}

export interface UseRoomMapStateReturn {
  /** The open room's id. */
  roomId: string;
  /** Bumped each time another room opens in this one's place. */
  roomSeq: number;
  /** The rooms as stored, `null` while the file keeps only the one map. */
  layouts: StoredRoomLayouts | null;
  changeRoom: (change: RoomChange) => Promise<RoomChangeResult>;
  /** A change to the list about one room, which opens none; false when it did not reach the file. It is
   *  then kept, and goes in with the next write that does, unless a later one about that room comes first. */
  editLayouts: (roomId: string, edit: RoomListEdit) => Promise<boolean>;
  /** Another room is being opened. A change to the list alone holds nothing up: both go through the queue. */
  roomBusy: boolean;
  /** The last change of rooms, or to their list, did not reach the file. */
  roomFailed: boolean;
  config: RoomMapConfig;
  selectedId: string | null;
  activeHueZoneId: string | null;
  /** A user edit: one undo entry (or joins the open gesture) and one save. */
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  /** Like `apply` but outside undo history — for writes the user did not make. */
  adopt: (patch: RoomMapPatch) => void;
  replace: (full: RoomMapConfig) => void;
  undo: () => void;
  redo: () => void;
  select: (objectId: string | null) => void;
  selectHueZone: (hueZoneId: string | null) => void;
  /** Neither an object nor a zone: back to the palette. */
  clearSelection: () => void;
  canUndo: boolean;
  canRedo: boolean;
  /** Bumped by an edit, an undo or a redo; not by what the bridge or another page writes. */
  editSeq: number;
  loading: boolean;
  error: string | null;
  /** The stored map could not be read: nothing may be written over it until a reload reads it. */
  loadFailed: boolean;
  reload: () => void;
  /** Writes the map as it is now again, after a save failed. */
  retrySave: () => void;
}

// Every room-map write of this window, one after another, so a later one never lands before an
// earlier one. Outside the hook: the map opened again waits for what the last one was still writing.
let writes: Promise<void> | null = null;

/** The first starts at once, so the unmount flush is under way before the editor is gone. */
function enqueue(run: () => Promise<void>): void {
  const mine = writes === null ? run() : writes.then(run);
  writes = mine;
  void mine.finally(() => {
    if (writes === mine) writes = null;
  });
}

/** An edit to a room already left that failed to save: the map on screen no longer holds it. */
interface OwedEdit {
  roomId: string;
  edit: (room: RoomMapConfig) => RoomMapConfig;
}
type StoredRooms = Pick<ShellState, "roomMap" | "roomLayouts">;

/** The rooms with what is owed to them in place, in the order it was made. */
function settleOwed<T extends StoredRooms>(stored: T, owed: readonly OwedEdit[]): T {
  return owed.reduce((rooms, { roomId, edit }) => ({ ...rooms, ...writeIntoRoom(rooms, roomId, edit) }), stored);
}

/** The rooms with changes to their list made, the same object when none makes a difference. */
function settleList<T extends StoredRooms>(stored: T, edits: Iterable<RoomListEdit>): T {
  let rooms = stored;
  for (const edit of edits) {
    const roomLayouts = edit(normalizeRoomLayouts(rooms.roomLayouts), rooms.roomMap ?? DEFAULT_ROOM_MAP);
    if (roomLayouts) rooms = { ...rooms, roomLayouts };
  }
  return rooms;
}

/** A stored room as the editor holds it. */
function openedRoom(stored: RoomMapConfig): RoomMapConfig {
  const loaded = { ...stored };
  // Migrate legacy single background → imageLayers
  if (!loaded.imageLayers) loaded.imageLayers = [];
  if (loaded.backgroundImagePath && loaded.imageLayers.length === 0) {
    loaded.imageLayers = [{
      id: `img-${crypto.randomUUID()}`,
      path: loaded.backgroundImagePath,
      label: imageLabel(loaded.backgroundImagePath),
      offsetX: loaded.backgroundOffsetX ?? 0,
      offsetY: loaded.backgroundOffsetY ?? 0,
      scale: loaded.backgroundScale ?? 1,
    }];
    delete loaded.backgroundImagePath;
    delete loaded.backgroundOffsetX;
    delete loaded.backgroundOffsetY;
    delete loaded.backgroundScale;
  }
  // A file written while zones were cubes in Hue units, or by an older build after 11 → 12, can
  // hold zones that are not cubes in metres.
  return cubeZones(loaded);
}

/** Config, undo history and selection for the room-map editor, in one reducer.
 *  Every change that must reach disk bumps `saveSeq`; a change inside an open
 *  gesture defers its save until the gesture goes quiet, and unmount flushes. */
export function useRoomMapState(): UseRoomMapStateReturn {
  const [state, dispatch] = useReducer(roomMapReducer, undefined, initialRoomMapState);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [loadTry, setLoadTry] = useState(0);
  const [layouts, setLayouts] = useState<StoredRoomLayouts | null>(null);
  const [request, setRequest] = useState<RoomRequest | null>(null);
  const [roomFailed, setRoomFailed] = useState(false);
  // Each room as the editor last loaded or wrote it: a save writes only what changed since, so a
  // strip, LED count or channel another writer stored meanwhile survives (`mergeEditorSave`).
  // Read when a save runs, not when it is asked for: a save queued behind one that fails must
  // write whole, or the failed one's edit never reaches the file.
  const writtenRef = useRef(new Map<string, RoomMapConfig>([[FIRST_ROOM_ID, DEFAULT_ROOM_MAP]]));
  // Set as a room opens and not as it renders: a callback made in the room before reads it to know
  // its edit belongs there.
  const openRoomRef = useRef(FIRST_ROOM_ID);
  const owedRef = useRef<OwedEdit[]>([]);
  // Changes to the list that have not reached the file, by the room each is about.
  const owedListRef = useRef(new Map<string, RoomListEdit>());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  /** Whether the room is the one on screen: only then does an edit reach the file through the reducer. */
  const isShown = useCallback((roomId: string) => mountedRef.current && roomId === openRoomRef.current, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a reload is the trigger.
  useEffect(() => {
    let cancelled = false;
    const load = () => shellStore.load();
    (writes === null ? load() : writes.then(load))
      .then((stored) => {
        if (cancelled) return;
        const { activeId } = normalizeRoomLayouts(stored.roomLayouts);
        const config = stored.roomMap ? openedRoom(stored.roomMap) : DEFAULT_ROOM_MAP;
        openRoomRef.current = activeId;
        dispatch({ type: "hydrate", roomId: activeId, config });
        // The stored map as it is, not the converted copy, so the conversion reaches the file.
        writtenRef.current.set(activeId, stored.roomMap ?? DEFAULT_ROOM_MAP);
        setLayouts(stored.roomLayouts ? normalizeRoomLayouts(stored.roomLayouts) : null);
        setLoading(false);
      })
      .catch((err) => {
        if (cancelled) return;
        const reason = parseCommandError(err).message;
        console.error(`[LumaSync] Room map load failed: ${reason}`);
        setLoadFailed(true);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadTry]);

  const reload = useCallback(() => {
    setLoadFailed(false);
    setLoading(true);
    setLoadTry((n) => n + 1);
  }, []);

  const saved = useCallback(() => {
    if (owedRef.current.length === 0) setError(null);
  }, []);
  const failedToSave = useCallback((err: unknown) => {
    const reason = parseCommandError(err).message;
    console.error(`[LumaSync] Room map save failed: ${reason}`);
    setError(reason);
  }, []);

  const listLanded = useCallback((listed: StoredRoomLayouts | null) => {
    owedListRef.current.clear();
    if (listed) setLayouts(listed);
    setRoomFailed(false);
  }, []);

  /** One edit into the room it was made in, after any that room is still owed, and what the list is owed
   *  with it. */
  const writeEdit = useCallback(
    async (roomId: string, edit: OwedEdit["edit"]): Promise<boolean> => {
      const due = owedRef.current.filter((owed) => owed.roomId === roomId);
      const list = owedListRef.current;
      const write: { listed: StoredRoomLayouts | null } = { listed: null };
      try {
        await shellStore.update((current) => {
          const own = writeIntoRoom(current, roomId, (room) => edit(due.reduce((at, owed) => owed.edit(at), room)));
          const rooms: StoredRooms = { ...current, ...own };
          const { roomLayouts } = settleList(rooms, list.values());
          write.listed = roomLayouts === rooms.roomLayouts ? null : (roomLayouts ?? null);
          return write.listed ? { ...own, roomLayouts: write.listed } : own;
        });
        owedRef.current = owedRef.current.filter((owed) => !due.includes(owed));
        if (list.size > 0) listLanded(write.listed);
        saved();
        return true;
      } catch (err) {
        if (roomId !== openRoomRef.current) owedRef.current.push({ roomId, edit });
        failedToSave(err);
        return false;
      }
    },
    [saved, failedToSave, listLanded],
  );

  const persist = useCallback(
    (roomId: string, next: RoomMapConfig) =>
      enqueue(async () => {
        const base = writtenRef.current.get(roomId) ?? null;
        if (await writeEdit(roomId, (room) => mergeEditorSave(room, base, next))) writtenRef.current.set(roomId, next);
        else writtenRef.current.delete(roomId);
      }),
    [writeEdit],
  );

  // An edit from a room already left — an image copied in meanwhile, a zone the backend refused —
  // goes to that room's stored copy. The room open now never sees it. One whose room has opened again
  // by its turn is that map's: written past it, the next save from the screen would take it away. With
  // the map closed there is no screen, and the edit is written wherever its room is.
  const editLeftRoom = useCallback(
    (roomId: string, action: RoomMapAction) =>
      enqueue(async () => {
        if (isShown(roomId)) dispatch(action);
        else await writeEdit(roomId, (config) => roomMapReducer({ ...initialRoomMapState(), roomId, config }, action).config);
      }),
    [writeEdit, isShown],
  );

  const configRef = useRef(state.config);
  configRef.current = state.config;
  const { roomId, roomSeq, left } = state;
  const retrySave = useCallback(() => {
    if (owedRef.current.length > 0) {
      enqueue(async () => {
        const due = owedRef.current;
        try {
          await shellStore.update((current) => settleOwed({ roomMap: current.roomMap, roomLayouts: current.roomLayouts }, due));
          owedRef.current = owedRef.current.filter((owed) => !due.includes(owed));
          saved();
        } catch (err) {
          failedToSave(err);
        }
      });
    }
    persist(roomId, configRef.current);
  }, [persist, roomId, saved, failedToSave]);

  const pendingRef = useRef<{ roomId: string; config: RoomMapConfig } | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledSeqRef = useRef(0);

  /** Takes the save still waiting for its gesture to go quiet. */
  const takePending = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const pending = pendingRef.current;
    pendingRef.current = null;
    return pending;
  }, []);

  const flush = useCallback(() => {
    const pending = takePending();
    if (pending !== null) persist(pending.roomId, pending.config);
  }, [persist, takePending]);

  // Before the save below: what waits by now was made in the room just left, and `left` has it all.
  // biome-ignore lint/correctness/useExhaustiveDependencies: another room opening is the trigger.
  useEffect(() => {
    if (left === null) return;
    handledSeqRef.current = state.saveSeq;
    takePending();
    persist(left.roomId, left.config);
  }, [roomSeq]);

  useEffect(() => {
    if (state.saveSeq === handledSeqRef.current) return;
    handledSeqRef.current = state.saveSeq;
    pendingRef.current = { roomId: state.roomId, config: state.config };
    if (!state.saveDeferred) {
      flush();
      return;
    }
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(flush, GESTURE_COALESCE_MS);
  }, [state.saveSeq, state.saveDeferred, state.roomId, state.config, flush]);

  // Closing the editor mid-gesture must not drop the last nudge.
  useEffect(() => flush, [flush]);

  // `continued` joins however long the wait, so two drags across one field were one undo step.
  const pressedRef = useRef(false);
  useEffect(() => {
    const press = () => {
      pressedRef.current = true;
    };
    window.addEventListener("pointerdown", press, true);
    return () => window.removeEventListener("pointerdown", press, true);
  }, []);

  // From the press until the room is open or the write has failed, so a second one cannot start
  // from a room on its way out. A ref: two presses can come before a render.
  const changingRef = useRef(false);
  const ready = !loading && !loadFailed;
  const changeRoom = useCallback(
    (change: RoomChange) => {
      if (!ready || changingRef.current) return Promise.resolve<RoomChangeResult>("refused");
      changingRef.current = true;
      return new Promise<RoomChangeResult>((resolve) => setRequest({ change, resolve }));
    },
    [ready],
  );

  // Run from an effect, so an edit made in the same event as the press is in `state.config`. The
  // room's last edits, its move into the list and the room that opens are one write: another window
  // and Rust read either the old pair or the new one, and a failed write leaves the old room whole.
  const handledRequestRef = useRef<RoomRequest | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: the request is the trigger; the room is the one it was made in.
  useEffect(() => {
    if (request === null || handledRequestRef.current === request) return;
    handledRequestRef.current = request;
    const leaving = { roomId: state.roomId, config: state.config };
    const waiting = takePending() !== null;
    enqueue(async () => {
      const base = writtenRef.current.get(leaving.roomId) ?? null;
      const due = owedRef.current;
      let result: RoomChangeResult = "refused";
      try {
        const list = owedListRef.current;
        const write: { opened: RoomLayoutsWrite | null; listed: StoredRoomLayouts | null; undeleted: boolean } = { opened: null, listed: null, undeleted: false };
        await shellStore.update((stored) => {
          // First, so a room that opens has the edits it is owed on screen too.
          const current = settleOwed(stored, due);
          const listed = settleList(current, list.values());
          const room = mergeEditorSave(current.roomMap ?? DEFAULT_ROOM_MAP, base, leaving.config);
          const openFrom = ({ roomLayouts }: StoredRooms) => {
            const known = normalizeRoomLayouts(roomLayouts);
            return known.activeId === leaving.roomId ? request.change(known, room, stripsOf(current)) : null;
          };
          write.opened = openFrom(listed);
          if (!write.opened && listed !== current) {
            // It opens a room whose delete never got through: the user went there after all.
            write.opened = openFrom(current);
            write.undeleted = write.opened !== null;
          }
          if (write.opened) return write.opened;
          if (listed !== current) write.listed = listed.roomLayouts ?? null;
          const own = writeIntoRoom(listed, leaving.roomId, (kept) => mergeEditorSave(kept, base, leaving.config));
          return due.length > 0 || listed !== current ? { roomMap: listed.roomMap, roomLayouts: listed.roomLayouts, ...own } : own;
        });
        owedRef.current = owedRef.current.filter((owed) => !due.includes(owed));
        writtenRef.current.set(leaving.roomId, leaving.config);
        if (write.opened) {
          const { roomMap, roomLayouts } = write.opened;
          result = "opened";
          writtenRef.current.set(roomLayouts.activeId, roomMap);
          openRoomRef.current = roomLayouts.activeId;
          dispatch({ type: "open", roomId: roomLayouts.activeId, config: openedRoom(roomMap), written: leaving.config });
          setLayouts(roomLayouts);
        }
        // The rest the list is owed waits for the next write, where a delete of the open room comes to nothing.
        if (write.undeleted) setRoomFailed(false);
        else listLanded(write.listed);
        saved();
      } catch (err) {
        result = "failed";
        setRoomFailed(true);
        console.error(`[LumaSync] Room change failed: ${parseCommandError(err).message}`);
        // The room's own edits went down with it: the ones still waiting, or an earlier failed save's.
        if (waiting || base === null) failedToSave(err);
      }
      changingRef.current = false;
      setRequest(null);
      request.resolve(result);
    });
  }, [request]);

  const editLayouts = useCallback(
    (about: string, edit: RoomListEdit) =>
      new Promise<boolean>((resolve) => {
        enqueue(async () => {
          let ok = true;
          const list = owedListRef.current;
          // Last, whatever that room was owed before.
          list.delete(about);
          list.set(about, edit);
          try {
            const write: { listed: StoredRoomLayouts | null } = { listed: null };
            await shellStore.update((current) => {
              const listed = settleList(current, list.values());
              write.listed = listed === current ? null : (listed.roomLayouts ?? null);
              return write.listed && { roomLayouts: write.listed };
            });
            listLanded(write.listed);
          } catch (err) {
            ok = false;
            console.error(`[LumaSync] Room list save failed: ${parseCommandError(err).message}`);
            setRoomFailed(true);
          }
          resolve(ok);
        });
      }),
    [listLanded],
  );

  const apply = useCallback(
    (patch: RoomMapPatch, options?: ApplyOptions) => {
      if (!isShown(roomId)) {
        editLeftRoom(roomId, { type: "apply", patch, keepsLaidOut: options?.keepsLaidOut });
        return;
      }
      dispatch({
        type: "apply",
        patch,
        keepsLaidOut: options?.keepsLaidOut,
        gesture: options?.gesture
          ? { key: options.gesture, at: Date.now(), continued: options.continued && !pressedRef.current }
          : undefined,
      });
      pressedRef.current = false;
    },
    [roomId, editLeftRoom, isShown],
  );

  const adopt = useCallback(
    (patch: RoomMapPatch) => {
      if (!isShown(roomId)) editLeftRoom(roomId, { type: "adopt", patch });
      else dispatch({ type: "adopt", patch });
    },
    [roomId, editLeftRoom, isShown],
  );
  const replace = useCallback(
    (full: RoomMapConfig) => dispatch({ type: "apply", patch: full, replace: true }),
    [],
  );
  const undo = useCallback(() => dispatch({ type: "undo" }), []);
  const redo = useCallback(() => dispatch({ type: "redo" }), []);
  const select = useCallback(
    (objectId: string | null) => {
      if (roomId === openRoomRef.current) dispatch({ type: "select", objectId });
    },
    [roomId],
  );
  const selectHueZone = useCallback(
    (hueZoneId: string | null) => dispatch({ type: "selectHueZone", hueZoneId }),
    [],
  );
  const clearSelection = useCallback(() => dispatch({ type: "clearSelection" }), []);

  return {
    roomId,
    roomSeq,
    layouts,
    changeRoom,
    editLayouts,
    roomBusy: request !== null,
    roomFailed,
    config: state.config,
    selectedId: state.selection.objectId,
    activeHueZoneId: state.selection.hueZoneId,
    apply,
    adopt,
    replace,
    undo,
    redo,
    select,
    selectHueZone,
    clearSelection,
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
    editSeq: state.editSeq,
    loading,
    error,
    loadFailed,
    reload,
    retrySave,
  };
}

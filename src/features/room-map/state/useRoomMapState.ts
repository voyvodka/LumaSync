import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { hueAreaMoves } from "@/features/hue/hueAreaMoves";
import { shellStore } from "@/features/persistence/shellStore";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import type { ShellState } from "@/shared/contracts/shell";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import { parseCommandError } from "@/shared/contracts/status";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import { type HueAreaRead, lightReader, type NumberedLights, readLightsInRooms } from "../model/hueLightNumbers";
import { imageLabel } from "../model/imageLabel";
import { underArea } from "../model/movedArea";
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
  /** A typed size, worked out from the room before the first one in a row. */
  fromFirstSize?: boolean;
}

/** Makes another room the open one: handed the layouts, this room and the saved strips as they are
 *  stored, the room's last edits in it. `null` when there is no such change to make. */
export type RoomChange = (layouts: StoredRoomLayouts, room: RoomMapConfig, strips: readonly SavedStrip[]) => RoomLayoutsWrite | null;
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
  /** Bumped when the bridge has numbered its lights anew. */
  lightsSeq: number;
  /** The rooms as stored, `null` while the file keeps only the one map. */
  layouts: StoredRoomLayouts | null;
  changeRoom: (change: RoomChange) => Promise<RoomChangeResult>;
  /** A change to the list that opens no room; false when it did not reach the file. */
  editLayouts: (edit: RoomListEdit) => Promise<boolean>;
  /** Another room is being opened. A change to the list alone holds nothing up: both go through the queue. */
  roomBusy: boolean;
  config: RoomMapConfig;
  selectedId: string | null;
  activeHueZoneId: string | null;
  /** A user edit: one undo entry (or joins the open gesture) and one save. */
  apply: (patch: RoomMapPatch, options?: ApplyOptions) => void;
  /** Puts what the bridge says of an area's lights into every room, on file in one write and then on
   *  screen, outside undo history. False when it did not reach the file; the screen is then left as it was. */
  takeLights: (read: HueAreaRead) => Promise<boolean>;
  /** Bumped when a save lands after the file refused lights: whoever read them hands them over again. */
  takeAgain: number;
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

/** The map on screen, from when it is read until it closes: an edit in its room goes through its reducer,
 *  or the next save from the screen would take the edit away. */
let screen: { room: { readonly current: string }; dispatch: (action: RoomMapAction) => void } | null = null;

/** The first starts at once, so the unmount flush is under way before the editor is gone. */
function enqueue(run: () => Promise<void>): void {
  const mine = writes === null ? run() : writes.then(run);
  writes = mine;
  void mine.finally(() => {
    if (writes === mine) writes = null;
  });
}

/** An edit that failed to save and that no map on screen holds: its room was left, or the map closed. */
interface OwedEdit {
  roomId: string;
  edit: (room: RoomMapConfig) => RoomMapConfig;
}
type StoredRooms = Pick<ShellState, "roomMap" | "roomLayouts">;

/** The rooms with what is owed to them in place, in the order it was made. */
function settleOwed<T extends StoredRooms>(stored: T, owed: readonly OwedEdit[]): T {
  return owed.reduce((rooms, { roomId, edit }) => ({ ...rooms, ...writeIntoRoom(rooms, roomId, edit) }), stored);
}

// Outside the hook, as `writes` is: with the map closed there is nothing on screen to save again from.
let owed: OwedEdit[] = [];
let stopWaiting: (() => void) | null = null;

/** Every owed edit in one write; throws as the write does, and they stay owed. */
async function settleAll(): Promise<void> {
  const due = owed;
  if (due.length === 0) return;
  await shellStore.update((current) => settleOwed({ roomMap: current.roomMap, roomLayouts: current.roomLayouts }, due));
  owed = owed.filter((one) => !due.includes(one));
}

/** With the map closed, a save that lands anywhere says that the file can be written again. The shell's
 *  "settings can't be saved" notice stands until then. */
function settleOnNextSave(): void {
  if (owed.length === 0 || stopWaiting !== null) return;
  stopWaiting = shellStore.onSaved(() =>
    enqueue(async () => {
      try {
        // The map on screen says what it is owed, and offers to try again.
        if (screen === null) await settleAll();
      } catch (err) {
        console.error(`[LumaSync] Room map save failed again: ${parseCommandError(err).message}`);
      }
      if (owed.length > 0) return;
      stopWaiting?.();
      stopWaiting = null;
    }),
  );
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
  // Each room as the editor last loaded or wrote it: a save writes only what changed since, so a
  // strip, LED count or channel another writer stored meanwhile survives (`mergeEditorSave`).
  // Read when a save runs, not when it is asked for: a save queued behind one that fails must
  // write whole, or the failed one's edit never reaches the file.
  const writtenRef = useRef(new Map<string, RoomMapConfig>([[FIRST_ROOM_ID, DEFAULT_ROOM_MAP]]));
  // Set as a room opens and not as it renders: a callback made in the room before reads it to know
  // its edit belongs there.
  const openRoomRef = useRef(FIRST_ROOM_ID);
  /** The open room's edits that failed to save, by what they were made on. */
  const unsavedRef = useRef<{ roomId: string; base: RoomMapConfig | null } | null>(null);
  const isOnScreen = useCallback((roomId: string) => screen?.room === openRoomRef && roomId === openRoomRef.current, []);
  useEffect(
    () => () => {
      if (screen?.room === openRoomRef) screen = null;
      settleOnNextSave();
    },
    [],
  );
  const readRef = useRef(false);
  /** Whether the room is the one open here, on screen. So is what stands there until the file is read: it
   *  is no room's, and must not be written as one. */
  const isShown = useCallback((roomId: string) => !readRef.current || isOnScreen(roomId), [isOnScreen]);

  const lightsRefusedRef = useRef(false);
  const [takeAgain, setTakeAgain] = useState(0);
  const saved = useCallback(() => {
    if (owed.length === 0) setError(null);
    if (!lightsRefusedRef.current) return;
    // The room as it was went to the file, not the lights, and the error that said so goes with it.
    lightsRefusedRef.current = false;
    setTakeAgain((n) => n + 1);
  }, []);
  const failedToSave = useCallback((err: unknown) => {
    const reason = parseCommandError(err).message;
    console.error(`[LumaSync] Room map save failed: ${reason}`);
    setError(reason);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a reload is the trigger.
  useEffect(() => {
    let cancelled = false;
    // In the queue, so an edit made for the room meanwhile finds either the file or the screen.
    enqueue(async () => {
      // What a map closed before this one still owes, so the room opens with it.
      const stillOwed = owed.length > 0 ? await settleAll().then(() => null, (reason: unknown) => ({ reason })) : null;
      try {
        const stored = await shellStore.load();
        if (cancelled) return;
        const { activeId } = normalizeRoomLayouts(stored.roomLayouts);
        // This room's are the screen's from here on, unsaved as they are.
        const own = owed.filter((one) => one.roomId === activeId);
        owed = owed.filter((one) => one.roomId !== activeId);
        const room = own.reduce((at, one) => one.edit(at), stored.roomMap ?? DEFAULT_ROOM_MAP);
        const config = stored.roomMap || own.length > 0 ? openedRoom(room) : DEFAULT_ROOM_MAP;
        openRoomRef.current = activeId;
        readRef.current = true;
        screen = { room: openRoomRef, dispatch };
        dispatch({ type: "hydrate", roomId: activeId, config });
        // The stored map as it is, not the converted copy, so the conversion reaches the file.
        writtenRef.current.set(activeId, stored.roomMap ?? DEFAULT_ROOM_MAP);
        unsavedRef.current = own.length > 0 ? { roomId: activeId, base: stored.roomMap ?? DEFAULT_ROOM_MAP } : null;
        if (stillOwed) failedToSave(stillOwed.reason);
        setLayouts(stored.roomLayouts ? normalizeRoomLayouts(stored.roomLayouts) : null);
        setLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error(`[LumaSync] Room map load failed: ${parseCommandError(err).message}`);
        setLoadFailed(true);
        setLoading(false);
      }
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

  /** One edit into the room it was made in, after any that room is still owed. `later` is the edit as it is
   *  made once more after a failure, when others may have written the room in between. */
  const writeEdit = useCallback(
    async (roomId: string, edit: OwedEdit["edit"], later = edit): Promise<boolean> => {
      const due = owed.filter((one) => one.roomId === roomId);
      try {
        await shellStore.update((current) => writeIntoRoom(current, roomId, (room) => edit(due.reduce((at, one) => one.edit(at), room))));
        owed = owed.filter((one) => !due.includes(one));
        saved();
        return true;
      } catch (err) {
        if (!isOnScreen(roomId)) owed.push({ roomId, edit: later });
        if (screen === null) settleOnNextSave();
        failedToSave(err);
        return false;
      }
    },
    [saved, failedToSave, isOnScreen],
  );

  const persist = useCallback(
    (roomId: string, next: RoomMapConfig) =>
      enqueue(async () => {
        // Until the file is read, what is on screen is an empty stand-in, not the user's room.
        if (!readRef.current) return;
        const base = writtenRef.current.get(roomId) ?? null;
        const unsaved = unsavedRef.current?.roomId === roomId ? unsavedRef.current : { roomId, base };
        const ok = await writeEdit(roomId, (room) => mergeEditorSave(room, base, next), (room) => mergeEditorSave(room, unsaved.base, next));
        if (ok) writtenRef.current.set(roomId, next);
        else writtenRef.current.delete(roomId);
        if (!ok && isOnScreen(roomId)) unsavedRef.current = unsaved;
        else if (unsavedRef.current?.roomId === roomId) unsavedRef.current = null;
      }),
    [writeEdit, isOnScreen],
  );

  // An edit from a room already left — an image copied in meanwhile, a zone the backend refused —
  // goes to that room's stored copy. The room open now never sees it. One whose room is on screen again by
  // its turn, in this map or one opened since, is that map's.
  const editLeftRoom = useCallback(
    (roomId: string, action: RoomMapAction) =>
      enqueue(async () => {
        if (screen?.room.current === roomId) screen.dispatch(action);
        else await writeEdit(roomId, (config) => roomMapReducer({ ...initialRoomMapState(), roomId, config }, action).config);
      }),
    [writeEdit],
  );

  const configRef = useRef(state.config);
  configRef.current = state.config;
  const { roomId, roomSeq, lightsSeq, left } = state;
  const retrySave = useCallback(() => {
    if (owed.length > 0) {
      enqueue(async () => {
        try {
          await settleAll();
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

  // Closing the editor mid-gesture must not drop the last nudge, nor closing it on a failed save what that
  // one held: written once more, and owed if it fails again.
  useEffect(
    () => () => {
      flush();
      enqueue(async () => {
        const unsaved = unsavedRef.current;
        if (unsaved === null) return;
        unsavedRef.current = null;
        await writeEdit(unsaved.roomId, (room) => mergeEditorSave(room, unsaved.base, configRef.current));
      });
    },
    [flush, writeEdit],
  );

  // `continued` joins however long the wait, so two drags across one field were one undo step.
  const pressedRef = useRef(false);
  // A drag holds its light by number until it lets go, so no number changes on screen under one.
  const heldRef = useRef(false);
  const atLetGoRef = useRef<(() => void)[]>([]);
  useEffect(() => {
    const press = () => {
      pressedRef.current = true;
      heldRef.current = true;
    };
    const letGo = () => {
      heldRef.current = false;
      const due = atLetGoRef.current;
      atLetGoRef.current = [];
      // After the drop itself, which hears the same event later.
      if (due.length > 0) setTimeout(() => due.forEach((run) => run()));
    };
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", letGo, true);
    window.addEventListener("pointercancel", letGo, true);
    return () => {
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", letGo, true);
      window.removeEventListener("pointercancel", letGo, true);
    };
  }, []);

  /** The open room as the file has its lights by now, with what it was last known to hold. */
  const showLights = useCallback(
    (reader: (room: RoomMapConfig) => NumberedLights<RoomMapConfig>) => {
      const open = openRoomRef.current;
      const base = writtenRef.current.get(open);
      if (base) writtenRef.current.set(open, reader(base).room);
      const unsaved = unsavedRef.current;
      if (unsaved?.base) unsavedRef.current = { ...unsaved, base: reader(unsaved.base).room };
      dispatch({ type: "readLights", read: reader, resave: takePending() !== null });
    },
    [takePending],
  );

  // Rust has moved the file already; the next save from here would write the old id back.
  useEffect(
    () =>
      hueAreaMoves.subscribe(({ from, to }) =>
        enqueue(async () => {
          if (readRef.current && isOnScreen(openRoomRef.current)) showLights((room) => underArea(room, from, to));
        }),
      ),
    [showLights, isOnScreen],
  );

  const takeLights = useCallback(
    (read: HueAreaRead) =>
      new Promise<boolean>((resolve) => {
        const onceLetGo = (run: () => void) => {
          if (heldRef.current) atLetGoRef.current.push(run);
          else run();
        };
        const show = () => {
          showLights(lightReader(read));
          resolve(true);
        };
        const take = async () => {
          if (!readRef.current) return resolve(false);
          try {
            const write: { made: Pick<ShellState, "roomLayouts"> | null } = { made: null };
            await shellStore.update((stored) => (write.made = readLightsInRooms(stored, read)));
            if (write.made?.roomLayouts) setLayouts(normalizeRoomLayouts(write.made.roomLayouts));
            lightsRefusedRef.current = false;
            // An edit still not on file keeps the error, which is its own by then.
            if (owed.length === 0 && unsavedRef.current === null) setError(null);
            // Again, for a drag begun while it was written: a save in between is put right by `numberedAs`.
            onceLetGo(show);
          } catch (err) {
            lightsRefusedRef.current = true;
            failedToSave(err);
            resolve(false);
          }
        };
        onceLetGo(() => enqueue(take));
      }),
    [failedToSave, showLights],
  );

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
      // The edits still waiting, or an earlier failed save's.
      const unsaved = waiting || base === null;
      const due = owed;
      let result: RoomChangeResult = "refused";
      try {
        const write: { opened: RoomLayoutsWrite | null } = { opened: null };
        await shellStore.update((stored) => {
          // First, so a room that opens has the edits it is owed on screen too.
          const current = settleOwed(stored, due);
          const room = mergeEditorSave(current.roomMap ?? DEFAULT_ROOM_MAP, base, leaving.config);
          const known = normalizeRoomLayouts(current.roomLayouts);
          write.opened = known.activeId === leaving.roomId ? request.change(known, room, stripsOf(current)) : null;
          if (write.opened) return write.opened;
          if (!unsaved && due.length === 0) return null;
          const own = writeIntoRoom(current, leaving.roomId, (kept) => mergeEditorSave(kept, base, leaving.config));
          return due.length > 0 ? { roomMap: current.roomMap, roomLayouts: current.roomLayouts, ...own } : own;
        });
        owed = owed.filter((one) => !due.includes(one));
        writtenRef.current.set(leaving.roomId, leaving.config);
        unsavedRef.current = null;
        if (write.opened) {
          const { roomMap, roomLayouts } = write.opened;
          result = "opened";
          writtenRef.current.set(roomLayouts.activeId, roomMap);
          openRoomRef.current = roomLayouts.activeId;
          dispatch({ type: "open", roomId: roomLayouts.activeId, config: openedRoom(roomMap), written: leaving.config });
          setLayouts(roomLayouts);
        }
        saved();
      } catch (err) {
        result = "failed";
        console.error(`[LumaSync] Room change failed: ${parseCommandError(err).message}`);
        // The room's own edits went down with it.
        if (unsaved) {
          failedToSave(err);
          unsavedRef.current ??= { roomId: leaving.roomId, base };
        }
      }
      changingRef.current = false;
      setRequest(null);
      request.resolve(result);
    });
  }, [request]);

  const editLayouts = useCallback((edit: RoomListEdit) => {
    return new Promise<boolean>((resolve) => {
      enqueue(async () => {
        let ok = true;
        try {
          const write: { edited: StoredRoomLayouts | null } = { edited: null };
          await shellStore.update((current) => {
            write.edited = edit(normalizeRoomLayouts(current.roomLayouts), current.roomMap ?? DEFAULT_ROOM_MAP);
            return write.edited && { roomLayouts: write.edited };
          });
          if (write.edited) setLayouts(write.edited);
        } catch (err) {
          ok = false;
          console.error(`[LumaSync] Room list save failed: ${parseCommandError(err).message}`);
        }
        resolve(ok);
      });
    });
  }, []);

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
        fromFirstSize: options?.fromFirstSize,
        gesture: options?.gesture
          ? { key: options.gesture, at: Date.now(), continued: options.continued && !pressedRef.current }
          : undefined,
      });
      pressedRef.current = false;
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
    lightsSeq,
    layouts,
    changeRoom,
    editLayouts,
    roomBusy: request !== null,
    config: state.config,
    selectedId: state.selection.objectId,
    activeHueZoneId: state.selection.hueZoneId,
    apply,
    takeLights,
    takeAgain,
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

// Every write of a room in this window: one queue for as long as the page lives, the map on screen with its
// undo history, and the change of rooms. The hooks only show it. See docs/architecture/room-map.md.
import i18next, { type TFunction } from "i18next";

import { hueAreaMoves } from "@/features/hue/hueAreaMoves";
import { shellStore } from "@/features/persistence/shellStore";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { type StripSource, stripsOf } from "@/features/strips/model/stripSelectors";
import type { StoredChangedRoom, StoredRoomCopies } from "@/shared/contracts/roomCopies";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";
import {
  copiesAfter,
  copiesAfterOpening,
  copiesOfListed,
  copiesWrite,
  putBackKept,
  putBackOpen,
  type RemovalRefused,
  type RoomsNow,
  type RoomStep,
  type RoomsWrite,
  setRoomAside,
  takeRoomIn,
} from "../model/roomCopies";
import { type HueAreaRead, lightReader, type NumberedLights, readLightsInRooms } from "../model/hueLightNumbers";
import { imageLabel } from "../model/imageLabel";
import { underArea } from "../model/movedArea";
import { normalizeRoomLayouts, type RoomLayoutsWrite, writeIntoRoom } from "../model/roomLayouts";
import { mergeEditorSave } from "../model/roomMapMerge";
import { roomVersion } from "../model/roomVersion";
import { normalizeRoomCopies, type StoredRooms } from "../model/storedRooms";
import { cubeZones } from "../model/zoneCube";
import {
  GESTURE_COALESCE_MS,
  initialRoomMapState,
  type RoomMapAction,
  roomMapReducer,
  type RoomMapPatch,
  type RoomMapState,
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
/** The same for one that has to do with the copies. */
type CopiesChange = (...now: [...Parameters<RoomChange>, copies: StoredRoomCopies]) => (RoomLayoutsWrite & { roomCopies?: StoredRoomCopies }) | null;
/** A change to the list, handed it and the open room as they are stored. */
export type RoomListEdit = (layouts: StoredRoomLayouts, open: RoomMapConfig) => StoredRoomLayouts | null;
/** `refused`: another change was under way, or this one no longer applies. */
export type RoomChangeResult = "opened" | "failed" | "refused";

/** What the open map shows. */
export interface RoomMapView {
  map: RoomMapState;
  /** The rooms as stored, `null` while the file keeps only the one map. */
  layouts: StoredRoomLayouts | null;
  loading: boolean;
  /** The stored map could not be read: nothing may be written over it until a reload reads it. */
  loadFailed: boolean;
  error: string | null;
  /** Another room is being opened, from the press until its write settles. */
  changing: boolean;
  /** Bumped when a save lands after the file refused lights: whoever read them hands them over again. */
  takeAgain: number;
}

/** One visit to the room map, from when it opens until it closes. What is called after that writes to the
 *  file at most: nothing on screen would save it. */
export interface RoomMap {
  view: () => RoomMapView;
  /** Reads the map and hands `show` every change of the view; returns what closes it. */
  open: (show: (view: RoomMapView) => void) => () => void;
  /** An edit made in `roomId`, which may have been left since. */
  apply: (roomId: string, patch: RoomMapPatch, options?: ApplyOptions) => void;
  replace: (full: RoomMapConfig) => void;
  undo: () => void;
  redo: () => void;
  select: (roomId: string, objectId: string | null) => void;
  selectHueZone: (hueZoneId: string | null) => void;
  clearSelection: () => void;
  changeRoom: (change: RoomChange) => Promise<RoomChangeResult>;
  editLayouts: (edit: RoomListEdit) => Promise<boolean>;
  takeLights: (read: HueAreaRead) => Promise<boolean>;
  reload: () => void;
  retrySave: () => void;
}

// Every room-map write of this window, one after another, so a later one never lands before an
// earlier one. A map opened again waits for what the last one was still writing.
let writes: Promise<void> | null = null;

/** The map on screen, from when it is read until it closes: an edit in its room goes through its reducer,
 *  or the next save from the screen would take the edit away. */
let screen: OnScreen | null = null;

interface OnScreen {
  roomId: () => string;
  dispatch: (action: RoomMapAction) => void;
  /** Runs `run` once nothing is held and every step by hand is on its way to the file, or the map closes.
   *  False when that is so now, and nothing will be run. */
  waitForHand: (run: () => void) => boolean;
  /** A write from outside the editor into this map's room, and its save. */
  writeOutside: (edit: OutsideWrite["edit"]) => Promise<OutsideWriteResult>;
  /** The room as it was before the first of those, as one step that undo takes back. */
  putBack: (unlessEdited: boolean) => Promise<PutBackResult>;
  /** Another room opens in this turn of the queue. */
  changeRoom: (change: CopiesChange) => Promise<RoomChangeResult>;
  /** What was done from outside stays: no copy of the room is written later. */
  keepAsIs: () => void;
  /** One into another room is in: `layouts` as it left them, when it changed them. */
  wroteElsewhere: (layouts: StoredRoomLayouts | undefined) => void;
}

export const newStripId = () => `usb-${crypto.randomUUID()}`;
/** For the names two rooms share, which nothing but the words of the language can tell. */
const wordsNow = () => i18next.t.bind(i18next) as TFunction;

/** The first starts at once, so the flush of a map that closes is under way before the editor is gone. */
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
  outside?: OutsideMark;
}
/** An edit with a change from outside in it, whose copy goes to the file in the same write. */
type OutsideMark = "back" | { at: number; left?: string; was: (room: RoomMapConfig) => RoomMapConfig };
type UndoTrail = Pick<RoomStep, "undone" | "redoable">;

const NO_TRAIL: UndoTrail = {};

/** One edit in its room, and what it does to the room's copy. */
function editInto(stored: StoredRooms, { roomId, edit, outside }: OwedEdit, trail = NO_TRAIL): { write: Partial<StoredRooms> | null; undone: StoredChangedRoom | null } {
  const made: { was: RoomMapConfig; now: RoomMapConfig }[] = [];
  const write = writeIntoRoom(stored, roomId, (room) => {
    const now = edit(room);
    made.push({ was: outside && outside !== "back" ? outside.was(room) : room, now });
    return now;
  });
  const [step] = made;
  if (!write || !step) return { write, undone: null };
  const known = normalizeRoomCopies(stored.roomCopies);
  const { copies, undone } = copiesAfter(known, { roomId, now: step.now, outside: outside && outside !== "back" ? { ...outside, was: step.was } : outside, ...trail });
  return { write: { ...write, ...copiesWrite(known, copies) }, undone };
}

/** The rooms with what is owed to them in place, in the order it was made. */
function settleOwed<T extends StoredRooms>(stored: T, owed: readonly OwedEdit[]): T {
  return owed.reduce((rooms, one) => ({ ...rooms, ...editInto(rooms, one).write }), stored);
}

const roomsOf = ({ roomMap, roomLayouts, roomCopies }: StoredRooms): StoredRooms => ({ roomMap, roomLayouts, roomCopies });

// Not the open map's, as `writes` is not: with the map closed there is nothing on screen to save again from.
let owed: OwedEdit[] = [];
let stopWaiting: (() => void) | null = null;

/** Every owed edit in one write; throws as the write does, and they stay owed. */
async function settleAll(): Promise<void> {
  const due = owed;
  if (due.length === 0) return;
  await shellStore.update((current) => settleOwed(roomsOf(current), due));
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

interface RoomEdit {
  roomId: string;
  edit: (room: RoomMapConfig, stored: StoredRooms & StripSource) => RoomMapConfig | null;
  outside?: OutsideMark;
}

/** One edit into the room it was made in, after any that room is still owed. `null` from `edit` drops it, and
 *  then nothing at all is written; nothing is either for a room that is gone. */
async function storeEdit({ roomId, edit, outside }: RoomEdit, trail?: UndoTrail) {
  const due = owed.filter((one) => one.roomId === roomId);
  const made = { write: null as Partial<StoredRooms> | null, dropped: false, undone: null as StoredChangedRoom | null };
  await shellStore.update((current) => {
    made.dropped = false;
    const settled = settleOwed(roomsOf(current), due);
    const last = editInto(settled, {
      roomId,
      edit: (room) => {
        const next = edit(room, { ...current, ...settled });
        made.dropped = next === null;
        return next ?? room;
      },
      outside,
    }, trail);
    made.undone = last.undone;
    made.write = made.dropped || !last.write ? null : { ...(due.length > 0 && settled), ...last.write };
    return made.write;
  });
  if (!made.dropped) owed = owed.filter((one) => !due.includes(one));
  return made;
}

/** The room after `action`, for one that is not on screen. */
const editedRoom = (roomId: string, config: RoomMapConfig, action: RoomMapAction): RoomMapConfig =>
  roomMapReducer({ ...initialRoomMapState(), roomId, config }, action).config;

export interface OutsideWrite {
  roomId: string;
  /** What changes, handed the room as it is at the write's turn, with every edit made by hand until then;
   *  `null` to write nothing after all. It can be asked again, when another window wrote meanwhile. */
  edit: (room: RoomMapConfig) => Partial<RoomMapConfig> | null;
  /** By `Date.now()`: once this is past nothing is written, for a caller that no longer waits. */
  until: number;
}

/**
 * - `written`: on file, or the room was so already.
 * - `unsaved`: made in the room on screen, and kept as an edit by hand is that could not be saved: the editor
 *   says so and offers to try again. Sent once more it would be there twice.
 * - `failed`: nothing was written, and nothing will be later.
 * - `refused`: `edit` said no. `late`: `until` was past. `gone`: there is no such room.
 */
export type OutsideWriteResult = "written" | "unsaved" | "failed" | "refused" | "late" | "gone";

/** `run` in its turn of the queue, handed the map when `roomId` is on screen: then it waits until the user
 *  lets go of what they hold there. */
function inTurn<T>(roomId: string | null, failed: T, run: (open: OnScreen | null) => Promise<T>): Promise<T> {
  return new Promise((resolve) => {
    const ask = () =>
      enqueue(async () => {
        const open = roomId !== null && screen?.roomId() === roomId ? screen : null;
        if (open?.waitForHand(ask)) return;
        try {
          resolve(await run(open));
        } catch (err) {
          console.error(`[LumaSync] Room write from outside the editor failed: ${parseCommandError(err).message}`);
          resolve(failed);
        }
      });
    ask();
  });
}

/** A write from outside the editor, into any room, whether the map is open or not. In the room on screen it
 *  waits until the user lets go of what they hold, and is an undo step of its own after theirs. The first one
 *  leaves a copy of the room as it was, in the same write. */
export function writeFromOutside({ roomId, edit, until }: OutsideWrite): Promise<OutsideWriteResult> {
  const isLate = () => Date.now() > until;
  return inTurn<OutsideWriteResult>(roomId, "failed", async (open) => {
    if (open) return isLate() ? "late" : open.writeOutside(edit);
    let said: OutsideWriteResult = "written";
    const { write, dropped } = await storeEdit({
      roomId,
      outside: { at: Date.now(), was: (room) => room },
      edit: (room) => {
        // Here and not before the file's turn, which can be long in coming.
        if (isLate()) {
          said = "late";
          return null;
        }
        const patch = edit(room);
        said = patch === null ? "refused" : "written";
        const next = patch === null ? room : editedRoom(roomId, room, { type: "apply", patch });
        return next === room ? null : next;
      },
    });
    if (write) screen?.wroteElsewhere(write.roomLayouts);
    return write || dropped ? said : "gone";
  });
}

/**
 * - `back`: on file. `unsaved`: back on screen, and saved with the editor's own retry.
 * - `none`: nothing was changed from outside. `edited`: the user has edited the room since. `late`: `until` was past.
 * - `failed`: nothing was written.
 */
export type PutBackResult = "back" | "unsaved" | "none" | "edited" | "late" | "failed";

export interface PutBack {
  roomId: string;
  /** For whoever is not the user: only while the room is as the last change from outside left it. */
  unlessEdited?: boolean;
  until?: number;
}

/** The room as it was before the first change from outside, whatever was done since. */
export function putRoomBack({ roomId, unlessEdited = false, until = Infinity }: PutBack): Promise<PutBackResult> {
  return inTurn<PutBackResult>(roomId, "failed", async (open) => {
    if (open) return Date.now() > until ? "late" : open.putBack(unlessEdited);
    let said: PutBackResult = "none";
    const { write } = await storeEdit({
      roomId,
      outside: "back",
      edit: (room, stored) => {
        const copy = normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === roomId);
        said = Date.now() > until ? "late" : !copy ? "none" : unlessEdited && roomVersion(room) !== copy.left ? "edited" : "back";
        if (said !== "back" || !copy) return null;
        const isOpen = normalizeRoomLayouts(stored.roomLayouts).activeId === roomId;
        const patch = isOpen ? putBackOpen(room, copy.config, stripsOf(stored), newStripId) : putBackKept(room, copy.config);
        return editedRoom(roomId, room, { type: "apply", patch, replace: true });
      },
    });
    if (write) screen?.wroteElsewhere(write.roomLayouts);
    return said;
  });
}

/** One write for a change of the list that leaves the room on screen where it is. What `change` answers instead
 *  of a write is the answer, and nothing is written. */
async function storeRooms<R extends string>(change: (rooms: RoomsNow, saved: readonly SavedStrip[]) => Partial<RoomsWrite> | R): Promise<R | "written"> {
  const due = owed;
  const made: { said: R | "written"; layouts?: StoredRoomLayouts } = { said: "written" };
  await shellStore.update((stored) => {
    const current = settleOwed(roomsOf(stored), due);
    const copies = normalizeRoomCopies(current.roomCopies);
    const now = { layouts: normalizeRoomLayouts(current.roomLayouts), open: current.roomMap ?? DEFAULT_ROOM_MAP, copies };
    const write = change(now, stripsOf({ ...stored, ...current }));
    made.said = typeof write === "string" ? write : "written";
    if (typeof write === "string") return null;
    const { roomCopies, ...rooms } = write;
    made.layouts = rooms.roomLayouts;
    return { ...(due.length > 0 && current), ...rooms, ...copiesWrite(copies, roomCopies ?? copies) };
  });
  if (made.said !== "written") return made.said;
  owed = owed.filter((one) => !due.includes(one));
  screen?.wroteElsewhere(made.layouts);
  return "written";
}

export interface OutsideRemoval {
  roomId: string;
  /** The last word, handed the room as it is at the write's turn. */
  allow?: (room: RoomMapConfig) => boolean;
  until: number;
}
export type OutsideRemovalResult = "removed" | RemovalRefused | "refused" | "late" | "failed";

/** A room out of the list and kept aside, from outside the editor. The open one leaves for its neighbour, on
 *  screen too, and what is not saved of it yet goes along. */
export function removeFromOutside({ roomId, allow, until }: OutsideRemoval): Promise<OutsideRemovalResult> {
  const remove = (rooms: RoomsNow, saved: readonly SavedStrip[]): RoomsWrite | Exclude<OutsideRemovalResult, "removed" | "failed"> => {
    if (Date.now() > until) return "late";
    const room = roomId === rooms.layouts.activeId ? rooms.open : rooms.layouts.rooms.find((one) => one.id === roomId)?.config;
    if (room && allow && !allow(room)) return "refused";
    return setRoomAside(rooms, roomId, Date.now(), saved, newStripId, wordsNow());
  };
  return inTurn<OutsideRemovalResult>(roomId, "failed", async (open) => {
    if (!open) {
      const said = await storeRooms<Exclude<OutsideRemovalResult, "removed" | "failed">>(remove);
      return said === "written" ? "removed" : said;
    }
    let said: OutsideRemovalResult = "failed";
    const result = await open.changeRoom((layouts, room, saved, copies) => {
      const write = remove({ layouts, open: room, copies }, saved);
      said = typeof write === "string" ? write : "removed";
      return typeof write === "string" ? null : write;
    });
    return result === "failed" ? "failed" : said;
  });
}

/** A removed room back in the list, where it stood. It is not opened, so no light follows it. */
export function bringRoomBack(id: string): Promise<"back" | "gone" | "full" | "failed"> {
  return inTurn<"back" | "gone" | "full" | "failed">(null, "failed", async () => {
    const said = await storeRooms<"gone" | "full">((rooms) => takeRoomIn(rooms, id, () => crypto.randomUUID(), wordsNow()));
    return said === "written" ? "back" : said;
  });
}

/** The user keeps what was done to the room from outside: there is no way back from it any more. */
export const keepRoom = (roomId: string): Promise<boolean> => {
  return inTurn(null, false, async () => {
    await storeRooms(({ copies }) => ({ roomCopies: { ...copies, changed: copies.changed.filter((copy) => copy.roomId !== roomId) } }));
    if (screen?.roomId() === roomId) screen.keepAsIs();
    return true;
  });
};

/** A removed room for good, by the user's word alone. */
export const clearRemovedRoom = (id: string): Promise<boolean> =>
  inTurn(null, false, async () => {
    await storeRooms(({ copies }) => ({ roomCopies: { ...copies, removed: copies.removed.filter((room) => room.id !== id) } }));
    return true;
  });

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

type UnsavedMark = "back" | { at: number; left: string; before: RoomMapConfig };

/** The mark a write takes along, with `base` what its edit is worked out from. */
function markOn(mark: UnsavedMark | undefined, base: RoomMapConfig | null, isNew: boolean): OutsideMark | undefined {
  if (mark === undefined || mark === "back") return mark;
  // One made just now leaves the room as the file has it afterwards, with what others wrote there.
  return { at: mark.at, was: (room) => mergeEditorSave(room, base, mark.before), ...(isNew ? {} : { left: mark.left }) };
}

/** Config, undo history and selection for the room-map editor, in one reducer.
 *  Every change that must reach disk bumps `saveSeq`; a change inside an open
 *  gesture defers its save until the gesture goes quiet, and closing flushes. */
export function createRoomMap(): RoomMap {
  let view: RoomMapView = {
    map: initialRoomMapState(),
    layouts: null,
    loading: true,
    loadFailed: false,
    error: null,
    changing: false,
    takeAgain: 0,
  };
  /** `null` while the map is closed. */
  let show: ((view: RoomMapView) => void) | null = null;
  const set = (part: Partial<RoomMapView>) => {
    // Every save that lands clears the error, and one with none to clear must not render the room again.
    if ((Object.keys(part) as (keyof RoomMapView)[]).every((key) => Object.is(view[key], part[key]))) return;
    view = { ...view, ...part };
    show?.(view);
  };

  // Each room as the editor last loaded or wrote it: a save writes only what changed since, so a
  // strip, LED count or channel another writer stored meanwhile survives (`mergeEditorSave`).
  // Read when a save runs, not when it is asked for: a save queued behind one that fails must
  // write whole, or the failed one's edit never reaches the file.
  const written = new Map<string, RoomMapConfig>([[FIRST_ROOM_ID, DEFAULT_ROOM_MAP]]);
  /** The open room's edits that failed to save, by what they were made on. `outside`: a change from outside is
   *  among them, whose copy is not on file either. */
  let unsaved: { roomId: string; base: RoomMapConfig | null; outside?: UnsavedMark } | null = null;
  /** The copy that undo made pointless, while redo can still need it: as long as the history. */
  let undone: StoredChangedRoom | null = null;
  let hasRead = false;
  let lightsRefused = false;

  const isOnScreen = (roomId: string) => screen === self && roomId === view.map.roomId;
  /** Whether the room is the one open here, on screen. So is what stands there until the file is read: it
   *  is no room's, and must not be written as one. */
  const isShown = (roomId: string) => !hasRead || isOnScreen(roomId);

  const saved = () => {
    if (owed.length === 0) set({ error: null });
    if (!lightsRefused) return;
    // The room as it was went to the file, not the lights, and the error that said so goes with it.
    lightsRefused = false;
    set({ takeAgain: view.takeAgain + 1 });
  };
  const failedToSave = (err: unknown) => {
    const reason = parseCommandError(err).message;
    console.error(`[LumaSync] Room map save failed: ${reason}`);
    set({ error: reason });
  };

  /** `later` is the edit as it is made once more after a failure, when others may have written the room in
   *  between. */
  const writeEdit = async (one: OwedEdit, later = one, redoable = false): Promise<boolean> => {
    const { roomId } = one;
    try {
      const { undone: now } = await storeEdit(one, isOnScreen(roomId) ? { undone, redoable } : undefined);
      if (isOnScreen(roomId)) undone = now;
      saved();
      return true;
    } catch (err) {
      if (!isOnScreen(roomId)) owed.push(later);
      if (screen === null) settleOnNextSave();
      failedToSave(err);
      return false;
    }
  };

  /** False when it did not reach the file. */
  const writeRoom = async (roomId: string, next: RoomMapConfig, { outside: made, redoable }: { outside?: UnsavedMark; redoable?: boolean } = {}): Promise<boolean> => {
    // Until the file is read, what is on screen is an empty stand-in, not the user's room.
    if (!hasRead) return false;
    const base = written.get(roomId) ?? null;
    const owing = unsaved?.roomId === roomId ? unsaved : { roomId, base };
    const first = owing.outside;
    const outside: UnsavedMark | undefined =
      made && made !== "back" && first && first !== "back" ? { ...made, at: first.at, before: first.before } : (made ?? first);
    const ok = await writeEdit(
      { roomId, edit: (room) => mergeEditorSave(room, base, next), outside: markOn(outside, base, first === undefined) },
      { roomId, edit: (room) => mergeEditorSave(room, owing.base, next), outside: markOn(outside, owing.base, false) },
      redoable,
    );
    if (ok) written.set(roomId, next);
    else written.delete(roomId);
    if (!ok && isOnScreen(roomId)) unsaved = { ...owing, outside };
    else if (unsaved?.roomId === roomId) unsaved = null;
    return ok;
  };
  const persist = (roomId: string, next: RoomMapConfig) => {
    const redoable = view.map.future.length > 0;
    enqueue(async () => void (await writeRoom(roomId, next, { redoable })));
  };

  // A drag holds its light by number until it lets go, so no number changes on screen under one.
  let held = false;
  // Writes from outside, which come after what the user is at.
  let others: (() => void)[] = [];
  const letOthersIn = () => {
    const due = others;
    others = [];
    // After the drop itself, which hears the release later, and behind the save that is being asked for.
    if (due.length > 0) setTimeout(() => due.forEach((run) => run()));
  };

  let pending: { roomId: string; config: RoomMapConfig } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Takes the save still waiting for its gesture to go quiet. */
  const takePending = () => {
    clearTimeout(timer);
    const waiting = pending;
    pending = null;
    letOthersIn();
    return waiting;
  };
  const flush = () => {
    const waiting = takePending();
    if (waiting !== null) persist(waiting.roomId, waiting.config);
  };

  const dispatch = (action: RoomMapAction) => {
    if (show === null) return;
    const before = view.map;
    const map = roomMapReducer(before, action);
    if (map === before) return;
    set({ map });
    if (map.roomSeq !== before.roomSeq && map.left !== null) {
      // What waits by now was made in the room just left, and `left` has it all.
      takePending();
      persist(map.left.roomId, map.left.config);
    }
    if (map.saveSeq === before.saveSeq) return;
    pending = { roomId: map.roomId, config: map.config };
    if (!map.saveDeferred) return flush();
    clearTimeout(timer);
    timer = setTimeout(flush, GESTURE_COALESCE_MS);
  };
  const self: OnScreen = {
    roomId: () => view.map.roomId,
    dispatch,
    waitForHand: (run) => {
      if (!held && pending === null) return false;
      others.push(run);
      return true;
    },
    writeOutside: async (edit) => {
      const before = view.map;
      const patch = edit(before.config);
      if (patch === null) return "refused";
      const map = roomMapReducer(before, { type: "apply", patch });
      set({ map });
      const changed = map.saveSeq !== before.saveSeq;
      // One that an earlier save could not write is still to be saved, though nothing changes now.
      if (!changed && unsaved === null) return "written";
      const outside = changed ? { at: Date.now(), left: roomVersion(map.config), before: before.config } : undefined;
      return (await writeRoom(map.roomId, map.config, { outside })) ? "written" : "unsaved";
    },
    putBack: async (unlessEdited) => {
      const stored = await shellStore.load();
      const { roomId, config } = view.map;
      const room = mergeEditorSave(stored.roomMap ?? DEFAULT_ROOM_MAP, written.get(roomId) ?? null, config);
      const kept = normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === roomId);
      const mark = unsaved?.outside === "back" ? undefined : unsaved?.outside;
      const copy = kept?.config ?? mark?.before;
      if (!copy) return "none";
      if (unlessEdited && roomVersion(room) !== (mark ?? kept)?.left) return "edited";
      const back = openedRoom(putBackOpen(room, copy, stripsOf(stored), newStripId));
      const map = roomMapReducer(view.map, { type: "apply", patch: back, replace: true });
      set({ map });
      return (await writeRoom(roomId, map.config, { outside: "back" })) ? "back" : "unsaved";
    },
    changeRoom: (change) => openRoom({ roomId: view.map.roomId, config: view.map.config }, false, change),
    keepAsIs: () => {
      undone = null;
      if (unsaved) unsaved = { ...unsaved, outside: undefined };
    },
    wroteElsewhere: (layouts) => {
      if (layouts) set({ layouts: normalizeRoomLayouts(layouts) });
      if (unsaved === null) saved();
    },
  };

  // An edit from a room already left — an image copied in meanwhile, a zone the backend refused —
  // goes to that room's stored copy. The room open now never sees it. One whose room is on screen again by
  // its turn, in this map or one opened since, is that map's.
  const editLeftRoom = (roomId: string, action: RoomMapAction) =>
    enqueue(async () => {
      if (screen?.roomId() === roomId) screen.dispatch(action);
      else await writeEdit({ roomId, edit: (config) => editedRoom(roomId, config, action) });
    });

  let reads = 0;
  const read = () => {
    reads += 1;
    const mine = reads;
    // In the queue, so an edit made for the room meanwhile finds either the file or the screen.
    enqueue(async () => {
      // What a map closed before this one still owes, so the room opens with it.
      const stillOwed = owed.length > 0 ? await settleAll().then(() => null, (reason: unknown) => ({ reason })) : null;
      try {
        const stored = await shellStore.load();
        if (reads !== mine) return;
        const { activeId } = normalizeRoomLayouts(stored.roomLayouts);
        // This room's are the screen's from here on, unsaved as they are.
        const own = owed.filter((one) => one.roomId === activeId);
        owed = owed.filter((one) => one.roomId !== activeId);
        let room = stored.roomMap ?? DEFAULT_ROOM_MAP;
        let outside: UnsavedMark | undefined;
        for (const { edit, outside: mark } of own) {
          const was = room;
          room = edit(was);
          if (mark === "back") outside = mark;
          else if (mark) outside = { at: mark.at, left: mark.left ?? roomVersion(room), before: mark.was(was), ...(outside && outside !== "back" && { at: outside.at, before: outside.before }) };
        }
        undone = null;
        const config = stored.roomMap || own.length > 0 ? openedRoom(room) : DEFAULT_ROOM_MAP;
        hasRead = true;
        screen = self;
        dispatch({ type: "hydrate", roomId: activeId, config });
        // The stored map as it is, not the converted copy, so the conversion reaches the file.
        written.set(activeId, stored.roomMap ?? DEFAULT_ROOM_MAP);
        unsaved = own.length > 0 ? { roomId: activeId, base: stored.roomMap ?? DEFAULT_ROOM_MAP, outside } : null;
        if (stillOwed) failedToSave(stillOwed.reason);
        set({ layouts: stored.roomLayouts ? normalizeRoomLayouts(stored.roomLayouts) : null, loading: false });
      } catch (err) {
        if (reads !== mine) return;
        console.error(`[LumaSync] Room map load failed: ${parseCommandError(err).message}`);
        set({ loadFailed: true, loading: false });
      }
    });
  };

  // `continued` joins however long the wait, so two drags across one field were one undo step.
  let pressed = false;
  let atLetGo: (() => void)[] = [];
  const press = () => {
    pressed = true;
    held = true;
  };
  const letGo = () => {
    held = false;
    const due = atLetGo;
    atLetGo = [];
    // After the drop itself, which hears the same event later.
    if (due.length > 0) setTimeout(() => due.forEach((run) => run()));
    letOthersIn();
  };
  const onceLetGo = (run: () => void) => {
    if (held) atLetGo.push(run);
    else run();
  };

  /** The open room as the file has its lights by now, with what it was last known to hold. */
  const showLights = (reader: (room: RoomMapConfig) => NumberedLights<RoomMapConfig>) => {
    const { roomId } = view.map;
    const base = written.get(roomId);
    if (base) written.set(roomId, reader(base).room);
    if (unsaved) {
      const { base: made, outside } = unsaved;
      unsaved = { ...unsaved, base: made && reader(made).room, outside: outside && outside !== "back" ? { ...outside, before: reader(outside.before).room } : outside };
    }
    const { lightsSeq } = view.map;
    dispatch({ type: "readLights", read: reader, resave: takePending() !== null });
    if (view.map.lightsSeq !== lightsSeq) undone = null;
  };

  const open = (next: (view: RoomMapView) => void) => {
    show = next;
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("pointerup", letGo, true);
    window.addEventListener("pointercancel", letGo, true);
    // Rust has moved the file already; the next save from here would write the old id back.
    const stopMoves = hueAreaMoves.subscribe(({ from, to }) =>
      enqueue(async () => {
        if (hasRead && isOnScreen(view.map.roomId)) showLights((room) => underArea(room, from, to));
      }),
    );
    read();

    return () => {
      if (screen === self) screen = null;
      settleOnNextSave();
      // A read still on its way is no longer this map's.
      reads += 1;
      // Closing mid-gesture must not drop the last nudge, nor closing on a failed save what that one held:
      // written once more, and owed if it fails again.
      flush();
      enqueue(async () => {
        const last = unsaved;
        if (last === null) return;
        unsaved = null;
        await writeEdit({ roomId: last.roomId, edit: (room) => mergeEditorSave(room, last.base, view.map.config), outside: markOn(last.outside, last.base, false) });
      });
      show = null;
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("pointerup", letGo, true);
      window.removeEventListener("pointercancel", letGo, true);
      stopMoves();
    };
  };

  // The room's last edits, its move into the list and the room that opens are one write: another window
  // and Rust read either the old pair or the new one, and a failed write leaves the old room whole.
  /** In its turn of the queue. `waiting`: the room being left had edits that nobody has saved. */
  const openRoom = async (leaving: { roomId: string; config: RoomMapConfig }, waiting: boolean, change: CopiesChange): Promise<RoomChangeResult> => {
    const base = written.get(leaving.roomId) ?? null;
    // The edits still waiting, or an earlier failed save's.
    const isUnsaved = waiting || base === null;
    const due = owed;
    const trail = { undone, redoable: view.map.future.length > 0 };
    const own: OwedEdit = { roomId: leaving.roomId, edit: (kept) => mergeEditorSave(kept, base, leaving.config), outside: markOn(unsaved?.outside, base, false) };
    let result: RoomChangeResult = "refused";
    try {
      const write = { opened: null as RoomLayoutsWrite | null, undone: null as StoredChangedRoom | null };
      await shellStore.update((stored) => {
        // First, so a room that opens has the edits it is owed on screen too.
        const current = settleOwed(stored, due);
        const last = editInto(current, own, trail);
        const left = { ...current, ...last.write };
        write.undone = last.undone;
        const known = normalizeRoomLayouts(left.roomLayouts);
        const copies = normalizeRoomCopies(left.roomCopies);
        const opened = known.activeId === leaving.roomId ? change(known, left.roomMap ?? DEFAULT_ROOM_MAP, stripsOf(current), copies) : null;
        write.opened = opened;
        if (opened) {
          const { roomMap, roomLayouts, roomCopies = copies } = opened;
          const was = known.rooms.find((room) => room.id === roomLayouts.activeId)?.config;
          const now = copiesAfterOpening(copiesOfListed(roomCopies, roomLayouts), roomLayouts.activeId, was, roomMap);
          return { roomMap, roomLayouts, ...(left.roomCopies !== stored.roomCopies && { roomCopies: left.roomCopies }), ...copiesWrite(copies, now) };
        }
        return isUnsaved || due.length > 0 ? roomsOf(left) : null;
      });
      owed = owed.filter((one) => !due.includes(one));
      written.set(leaving.roomId, leaving.config);
      unsaved = null;
      undone = write.undone;
      if (write.opened) {
        const { roomMap, roomLayouts } = write.opened;
        result = "opened";
        undone = null;
        written.set(roomLayouts.activeId, roomMap);
        dispatch({ type: "open", roomId: roomLayouts.activeId, config: openedRoom(roomMap), written: leaving.config });
        set({ layouts: roomLayouts });
      }
      saved();
    } catch (err) {
      result = "failed";
      console.error(`[LumaSync] Room change failed: ${parseCommandError(err).message}`);
      // The room's own edits went down with it.
      if (isUnsaved) {
        failedToSave(err);
        unsaved ??= { roomId: leaving.roomId, base };
      }
    }
    return result;
  };
  const changeRoom = (change: RoomChange) => {
    // From the press on, so a second one cannot start from a room on its way out.
    if (show === null || view.loading || view.loadFailed || view.changing) return Promise.resolve<RoomChangeResult>("refused");
    set({ changing: true });
    const leaving = { roomId: view.map.roomId, config: view.map.config };
    const waiting = takePending() !== null;
    return new Promise<RoomChangeResult>((resolve) =>
      enqueue(async () => {
        const result = await openRoom(leaving, waiting, change);
        set({ changing: false });
        resolve(result);
      }),
    );
  };

  const editLayouts = (edit: RoomListEdit) =>
    new Promise<boolean>((resolve) =>
      enqueue(async () => {
        let ok = true;
        try {
          const write: { edited: StoredRoomLayouts | null } = { edited: null };
          await shellStore.update((current) => {
            write.edited = edit(normalizeRoomLayouts(current.roomLayouts), current.roomMap ?? DEFAULT_ROOM_MAP);
            const copies = normalizeRoomCopies(current.roomCopies);
            return write.edited && { roomLayouts: write.edited, ...copiesWrite(copies, copiesOfListed(copies, write.edited)) };
          });
          if (write.edited) set({ layouts: write.edited });
        } catch (err) {
          ok = false;
          console.error(`[LumaSync] Room list save failed: ${parseCommandError(err).message}`);
        }
        resolve(ok);
      }),
    );

  const takeLights = (lights: HueAreaRead) =>
    new Promise<boolean>((resolve) => {
      const showThem = () => {
        showLights(lightReader(lights));
        resolve(true);
      };
      const take = async () => {
        if (!hasRead) return resolve(false);
        try {
          const write: { made: Pick<ShellState, "roomLayouts"> | null } = { made: null };
          await shellStore.update((stored) => (write.made = readLightsInRooms(stored, lights)));
          if (write.made?.roomLayouts) set({ layouts: normalizeRoomLayouts(write.made.roomLayouts) });
          lightsRefused = false;
          // An edit still not on file keeps the error, which is its own by then.
          if (owed.length === 0 && unsaved === null) set({ error: null });
          // Again, for a drag begun while it was written: a save in between is put right by `numberedAs`.
          onceLetGo(showThem);
        } catch (err) {
          lightsRefused = true;
          failedToSave(err);
          resolve(false);
        }
      };
      onceLetGo(() => enqueue(take));
    });

  const retrySave = () => {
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
    persist(view.map.roomId, view.map.config);
  };

  return {
    view: () => view,
    open,
    apply: (roomId, patch, options) => {
      if (!isShown(roomId)) return editLeftRoom(roomId, { type: "apply", patch, keepsLaidOut: options?.keepsLaidOut });
      dispatch({
        type: "apply",
        patch,
        keepsLaidOut: options?.keepsLaidOut,
        fromFirstSize: options?.fromFirstSize,
        gesture: options?.gesture ? { key: options.gesture, at: Date.now(), continued: options.continued && !pressed } : undefined,
      });
      pressed = false;
    },
    replace: (full) => dispatch({ type: "apply", patch: full, replace: true }),
    undo: () => dispatch({ type: "undo" }),
    redo: () => dispatch({ type: "redo" }),
    select: (roomId, objectId) => {
      if (roomId === view.map.roomId) dispatch({ type: "select", objectId });
    },
    selectHueZone: (hueZoneId) => dispatch({ type: "selectHueZone", hueZoneId }),
    clearSelection: () => dispatch({ type: "clearSelection" }),
    changeRoom,
    editLayouts,
    takeLights,
    reload: () => {
      if (show === null) return;
      set({ loadFailed: false, loading: true });
      read();
    },
    retrySave,
  };
}

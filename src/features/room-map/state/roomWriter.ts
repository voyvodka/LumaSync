// Every write of a room in this window: one queue for as long as the page lives, the map on screen with its
// undo history, and the change of rooms. The hooks only show it. See docs/architecture/room-map.md.
import i18next, { type TFunction } from "i18next";

import { hueAreaMoves } from "@/features/hue/hueAreaMoves";
import { shellStore } from "@/features/persistence/shellStore";
import type { SavedStrip } from "@/features/strips/model/placementStrip";
import { type StripSource, stripsOf } from "@/features/strips/model/stripSelectors";
import type { StoredRoomCopies, StoredRoomCopy } from "@/shared/contracts/roomCopies";
import type { StoredRoomLayouts } from "@/shared/contracts/roomLayouts";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP, withReadableScreenAngle } from "@/shared/contracts/roomMap";
import type { ShellState } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";
import { watchHand } from "@/shared/lib/watchHand";
import {
  copiesAfterList,
  copiesWrite,
  copyAfterOutside,
  copyMovedAlong,
  copyOfNow,
  putBackKept,
  putBackOpen,
  type RemovalRefused,
  type RoomsNow,
  type RoomsWrite,
  setRoomAside,
  takeRoomIn,
  withCopy,
} from "../model/roomCopies";
import { type HueAreaRead, lightReader, numberedAs, type NumberedLights, readLightsInRooms } from "../model/hueLightNumbers";
import { imageLabel } from "../model/imageLabel";
import { underArea } from "../model/movedArea";
import { looksOnFile } from "../model/looksOnFile";
import { normalizeRoomLayouts, type RoomLayoutsWrite, writeIntoRoom } from "../model/roomLayouts";
import { mergeEditorSave } from "../model/roomMapMerge";
import { keepRoomNumbers } from "../model/roomNames";
import { roomVersion } from "../model/roomVersion";
import { normalizeRoomCopies, type StoredRooms } from "../model/storedRooms";
import { cubeZones } from "../model/zoneCube";
import {
  editedRoom,
  GESTURE_COALESCE_MS,
  initialRoomMapState,
  type RoomMapAction,
  roomMapReducer,
  type RoomMapPatch,
  type RoomMapState,
} from "./roomMapReducer";
import { brandStrips } from "./useSavedStrips";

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
  /** What follows from what the lights are, and is no edit of anybody's: no step to undo. */
  settle: (edit: (room: RoomMapConfig) => RoomMapConfig) => void;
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
  room: () => RoomMapConfig;
  dispatch: (action: RoomMapAction) => void;
  /** Runs `run` once nothing is held and every step by hand is on its way to the file, or the map closes.
   *  False when that is so now, and nothing will be run. */
  waitForHand: (run: () => void) => boolean;
  /** A write from outside the editor into this map's room, and its save. */
  writeOutside: (edit: OutsideWrite["edit"]) => Promise<OutsideWriteResult>;
  /** The room as it was before the first of those, as one step that undo takes back. `stored`: the file as it is. */
  putBack: (stored: ShellState, asked: Pick<PutBack, "unlessEdited" | "allow">) => Promise<PutBackResult>;
  /** The lights as the bridge has them, into every room and what is shown here. */
  takeLights: (read: HueAreaRead) => Promise<boolean>;
  /** The last change from outside in this room undone. */
  undoOutside: () => Promise<OutsideUndoResult>;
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
  copy?: CopyStep;
}
/** What the edit does to the room's copy, in the same write: handed the one on file, answers the one after it.
 *  Without it the copy stays. */
type CopyStep = (found: StoredRoomCopy | undefined, was: RoomMapConfig, now: RoomMapConfig) => StoredRoomCopy | undefined;

/** One edit in its room, and what it does to the room's copy. An edit of the user's for a room that was removed
 *  from outside before it was written goes where the room is kept (`aside`). `null`: the room is gone. */
function editInto(stored: StoredRooms, { roomId, edit, copy: step = (found) => found }: OwedEdit, aside = true): Partial<StoredRooms> | null {
  const copies = normalizeRoomCopies(stored.roomCopies);
  const made: { copy?: StoredRoomCopy } = {};
  const editing = (found: StoredRoomCopy | undefined) => (was: RoomMapConfig) => {
    const now = edit(was);
    made.copy = copyOfNow(step(found, was, now), now);
    return now;
  };
  const write = writeIntoRoom(stored, roomId, editing(copies.changed.find((one) => one.roomId === roomId)));
  if (write) return { ...write, ...copiesWrite(copies, withCopy(copies, roomId, made.copy)) };
  const gone = aside && copies.removed.find((room) => room.id === roomId);
  if (!gone) return null;
  const { before, ...room } = gone;
  const config = editing(before)(gone.config);
  const now = { ...room, config, ...(made.copy && { before: made.copy }) };
  return copiesWrite(copies, { ...copies, removed: copies.removed.map((one) => (one === gone ? now : one)) });
}

/** The rooms with what is owed to them in place, in the order it was made. */
function settleOwed<T extends StoredRooms>(stored: T, owed: readonly OwedEdit[]): T {
  return owed.reduce((rooms, one) => ({ ...rooms, ...editInto(rooms, one) }), stored);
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
  copy?: CopyStep;
}

/** One edit into the room it was made in, after any that room is still owed. `null` from `edit` drops it, and
 *  then nothing at all is written; nothing is either for a room that is gone. */
async function storeEdit({ roomId, edit, copy }: RoomEdit, aside = false) {
  const due = owed.filter((one) => one.roomId === roomId);
  const made = { write: null as Partial<StoredRooms> | null, dropped: false };
  await shellStore.update((current) => {
    made.dropped = false;
    const settled = settleOwed(roomsOf(current), due);
    const asked = (room: RoomMapConfig) => {
      const next = edit(room, { ...current, ...settled });
      made.dropped = next === null;
      return next ?? room;
    };
    const write = editInto(settled, { roomId, edit: asked, copy }, aside);
    made.write = made.dropped || !write ? null : { ...(due.length > 0 && settled), ...write };
    return made.write;
  });
  if (made.write) owed = owed.filter((one) => !due.includes(one));
  return made;
}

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

/** In place of a room's id: whichever is on screen. */
const ANY_ON_SCREEN = Symbol("any room on screen");

/** `run` in its turn of the queue, handed the map when `roomId` is on screen: then it waits until the user
 *  lets go of what they hold there. Up to its first `await` nobody can take hold of anything again, so what it
 *  does to the screen it does before, and what it needs from the file is read by `prepare`. */
function inTurn<T, P = undefined>(roomId: string | typeof ANY_ON_SCREEN | null, failed: T, run: (open: OnScreen | null, prepared: P) => Promise<T>, prepare?: () => Promise<P>): Promise<T> {
  return new Promise((resolve) => {
    const ask = () =>
      enqueue(async () => {
        try {
          const prepared = (await prepare?.()) as P;
          const open = roomId === ANY_ON_SCREEN || (roomId !== null && screen?.roomId() === roomId) ? screen : null;
          if (open?.waitForHand(ask)) return;
          resolve(await run(open, prepared));
        } catch (err) {
          console.error(`[LumaSync] The rooms could not be reached from outside the editor: ${parseCommandError(err).message}`);
          resolve(failed);
        }
      });
    ask();
  });
}

export interface RoomsRead {
  rooms: RoomsNow;
  /** The rest of the file, with those rooms in it. */
  stored: ShellState;
}

/** The rooms as a write from outside would find them now: what is on file with every edit still owed to it, and the one
 *  on screen as it is there. Writes nothing; null when the file could not be read. */
export function readRoomsNow(): Promise<RoomsRead | null> {
  return inTurn<RoomsRead | null>(null, null, async () => {
    const file = await shellStore.load();
    const stored = { ...file, ...settleOwed(roomsOf(file), owed) };
    const layouts = normalizeRoomLayouts(stored.roomLayouts);
    const open = (screen?.roomId() === layouts.activeId ? screen.room() : stored.roomMap) ?? DEFAULT_ROOM_MAP;
    return { rooms: { layouts, open, copies: normalizeRoomCopies(stored.roomCopies) }, stored };
  });
}

/** The lights of an area as the bridge has them now, into every room under their new numbers, as the editor does when it
 *  reads them. Nobody's edit: no copy is made and no step to undo. False when the file could not be written. */
export function takeLightsFromOutside(read: HueAreaRead): Promise<boolean> {
  if (screen) return screen.takeLights(read);
  return inTurn(null, false, async () => {
    await shellStore.update((stored) => readLightsInRooms(stored, read));
    return true;
  });
}

/** The last change from outside in a room: what it found, how it left the room, and the copy there was before it. For as
 *  long as the app runs; the copy is the way back after that. */
interface OutsideChange {
  was: RoomMapConfig;
  left: string;
  copy: StoredRoomCopy | undefined;
}
const lastOutside = new Map<string, OutsideChange>();

/** That change, while nobody has edited the room since. The room's copy knows it too, and goes along where the bridge
 *  or an opening changed the room and no person did. */
function changeToUndo(roomId: string, room: RoomMapConfig, copy: StoredRoomCopy | undefined): OutsideChange | "none" | "edited" {
  const last = lastOutside.get(roomId);
  const now = roomVersion(room);
  return !last ? "none" : last.left === now || copy?.left === now ? last : "edited";
}

/** The copy the room has once that change is undone: the one from before it, as others have written it since. */
const copyBefore = ({ was, copy }: OutsideChange, found: StoredRoomCopy | undefined, now: RoomMapConfig): StoredRoomCopy | undefined =>
  copy && { ...(found?.at === copy.at ? found : copy), left: copy.left === roomVersion(was) ? roomVersion(now) : copy.left };

/** The room with that change undone: where it is no step of the screen, as a step would have done it. Not as `putBackOpen`
 *  has it: that one keeps a strip the change itself put there. */
function withoutChange({ was }: OutsideChange, room: RoomMapConfig, isOpen: boolean): RoomMapConfig {
  const before = putBackKept(room, numberedAs(was, room));
  return isOpen ? roomMapReducer({ ...initialRoomMapState(), config: room, past: [before] }, { type: "undo" }).config : before;
}

/** The room as `undoFromOutside` would leave it, for one that is only asked. */
export function roomBeforeOutside({ layouts, open, copies }: RoomsNow, roomId: string): RoomMapConfig | "none" | "edited" {
  const room = roomId === layouts.activeId ? open : layouts.rooms.find((one) => one.id === roomId)?.config;
  if (!room) return "none";
  const change = changeToUndo(roomId, room, copies.changed.find((one) => one.roomId === roomId));
  return typeof change === "string" ? change : withoutChange(change, room, roomId === layouts.activeId);
}

export type OutsideUndoResult = Exclude<PutBackResult, "refused">;

/** One step back: the last change from outside in the room, while nobody has edited it since. In the room on screen it
 *  is the user's own undo, whose redo brings it back. */
export function undoFromOutside({ roomId, until }: { roomId: string; until: number }): Promise<OutsideUndoResult> {
  return inTurn<OutsideUndoResult>(roomId, "failed", async (open) => {
    if (Date.now() > until) return "late";
    if (open) return open.undoOutside();
    let said: OutsideUndoResult = "none";
    const made: { change?: OutsideChange } = {};
    const { write } = await storeEdit({
      roomId,
      copy: (found, _was, now) => made.change && copyBefore(made.change, found, now),
      edit: (room, stored) => {
        const change = changeToUndo(roomId, room, normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === roomId));
        said = Date.now() > until ? "late" : typeof change === "string" ? change : "back";
        if (said !== "back" || typeof change === "string") return null;
        made.change = change;
        const patch = withoutChange(change, room, normalizeRoomLayouts(stored.roomLayouts).activeId === roomId);
        return editedRoom(roomId, room, { type: "apply", patch, replace: true });
      },
    });
    if (write) {
      lastOutside.delete(roomId);
      screen?.wroteElsewhere(write.roomLayouts);
    }
    return said;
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
    const made: { change?: OutsideChange } = {};
    const { write, dropped } = await storeEdit({
      roomId,
      copy: (found, was, now) => {
        made.change = { was, left: roomVersion(now), copy: found };
        return copyAfterOutside(found, was, now, Date.now());
      },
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
    if (write && made.change) lastOutside.set(roomId, made.change);
    if (write) screen?.wroteElsewhere(write.roomLayouts);
    return write || dropped ? said : "gone";
  });
}

/** An edit the user makes on a page that has no room open: an edit by hand, so what came from outside before it stays
 *  what it was, and is no longer the last. False when it did not reach the file. */
export function editByHand(roomId: string, edit: (room: RoomMapConfig) => Partial<RoomMapConfig>): Promise<boolean> {
  return inTurn(roomId, false, async (open) => {
    if (open) {
      open.dispatch({ type: "apply", patch: edit(open.room()) });
      return true;
    }
    const { write } = await storeEdit({ roomId, edit: (room) => editedRoom(roomId, room, { type: "apply", patch: edit(room) }) });
    if (write) screen?.wroteElsewhere(write.roomLayouts);
    return write !== null;
  });
}

/**
 * - `back`: on file. `unsaved`: back on screen, and saved with the editor's own retry.
 * - `none`: nothing was changed from outside. `edited`: the user has edited the room since. `late`: `until` was past.
 * - `refused`: `allow` said no. `failed`: nothing was written.
 */
export type PutBackResult = "back" | "unsaved" | "none" | "edited" | "refused" | "late" | "failed";

export interface PutBack {
  roomId: string;
  /** For whoever is not the user: only while the room is as the last change from outside left it. */
  unlessEdited?: boolean;
  /** The last word, handed the room as it is at the write's turn. */
  allow?: (room: RoomMapConfig) => boolean;
  until?: number;
}

/** The room as it was before the first change from outside, whatever was done since. */
export function putRoomBack({ roomId, unlessEdited = false, allow, until = Infinity }: PutBack): Promise<PutBackResult> {
  const putBack = async (open: OnScreen | null, now: ShellState): Promise<PutBackResult> => {
    if (Date.now() > until) return "late";
    const said = await (open ? open.putBack(now, { unlessEdited, allow }) : putBackOnFile());
    // All of it is taken back, and no single change is left to undo.
    if (said === "back" || said === "unsaved") lastOutside.delete(roomId);
    return said;
  };
  const putBackOnFile = async (): Promise<PutBackResult> => {
    let said: PutBackResult = "none";
    const { write } = await storeEdit({
      roomId,
      copy: () => undefined,
      edit: (room, stored) => {
        const copy = normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === roomId);
        said = Date.now() > until ? "late" : !copy ? "none" : allow && !allow(room) ? "refused" : unlessEdited && roomVersion(room) !== copy.left ? "edited" : "back";
        if (said !== "back" || !copy) return null;
        const isOpen = normalizeRoomLayouts(stored.roomLayouts).activeId === roomId;
        const patch = isOpen ? putBackOpen(room, copy.config, roomStripsIn(stored), newStripId) : putBackKept(room, copy.config);
        return editedRoom(roomId, room, { type: "apply", patch, replace: true });
      },
    });
    if (write) screen?.wroteElsewhere(write.roomLayouts);
    return said;
  };
  return inTurn(roomId, "failed", putBack, () => shellStore.load());
}

/** Every strip a room can be of. Those of other brands are not among the ones on file here. */
const roomStripsIn = (state: StripSource): readonly SavedStrip[] => [...stripsOf(state), ...brandStrips()];

/** One write for a change of the list that leaves the room on screen where it is. What `change` answers instead
 *  of a write is the answer, and nothing is written. */
async function storeRooms<R extends string>(change: (rooms: RoomsNow, saved: readonly SavedStrip[]) => Partial<RoomsWrite> | R): Promise<R | "written"> {
  const due = owed;
  const made: { said: R | "written"; layouts?: StoredRoomLayouts } = { said: "written" };
  await shellStore.update((stored) => {
    const current = settleOwed(roomsOf(stored), due);
    const copies = normalizeRoomCopies(current.roomCopies);
    const now = { layouts: normalizeRoomLayouts(current.roomLayouts), open: current.roomMap ?? DEFAULT_ROOM_MAP, copies };
    const write = change(now, roomStripsIn({ ...stored, ...current }));
    made.said = typeof write === "string" ? write : "written";
    if (typeof write === "string") return null;
    const { roomCopies = copies, ...rooms } = write;
    made.layouts = rooms.roomLayouts;
    const kept = rooms.roomLayouts ? copiesAfterList(roomCopies, now.layouts, rooms.roomLayouts, rooms.roomMap ?? now.open) : roomCopies;
    return { ...(due.length > 0 && current), ...rooms, ...copiesWrite(copies, kept) };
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

export interface OutsideOpening {
  /** Which room opens in place of the one that is open, handed the rooms as they are at the write's turn; null for none. */
  change: (rooms: RoomsNow, saved: readonly SavedStrip[]) => RoomLayoutsWrite | null;
  until: number;
}
export type OutsideOpeningResult = "opened" | "refused" | "late" | "failed";

/** Another room opened, or a new one, from outside the editor: on screen too, once the user has let go of what they hold
 *  in the one that leaves. */
export function openFromOutside({ change, until }: OutsideOpening): Promise<OutsideOpeningResult> {
  const opened = (rooms: RoomsNow, saved: readonly SavedStrip[]): RoomLayoutsWrite | "refused" | "late" => {
    if (Date.now() > until) return "late";
    const write = change(rooms, saved);
    return write ? { ...write, roomLayouts: keepRoomNumbers(rooms.layouts, rooms.open, write.roomLayouts, write.roomMap, wordsNow()) } : "refused";
  };
  return inTurn<OutsideOpeningResult>(ANY_ON_SCREEN, "failed", async (open) => {
    if (!open) {
      const said = await storeRooms<"refused" | "late">(opened);
      return said === "written" ? "opened" : said;
    }
    let said: OutsideOpeningResult = "refused";
    const result = await open.changeRoom((layouts, room, saved, copies) => {
      const write = opened({ layouts, open: room, copies }, saved);
      if (typeof write !== "string") return write;
      said = write;
      return null;
    });
    return result === "refused" ? said : result;
  });
}

export interface OutsideListEdit {
  /** The list as it is to be, handed the rooms as they are at the write's turn; null to leave it. */
  edit: (rooms: RoomsNow) => StoredRoomLayouts | null;
  until: number;
}
export type OutsideListEditResult = "written" | "refused" | "late" | "failed";

/** A name or a copy in the list, from outside the editor. The open room stays open. */
export function editListFromOutside({ edit, until }: OutsideListEdit): Promise<OutsideListEditResult> {
  return inTurn<OutsideListEditResult>(ANY_ON_SCREEN, "failed", (shown) =>
    storeRooms<"refused" | "late">(({ layouts, open: onFile, copies }) => {
      if (Date.now() > until) return "late";
      const open = shown?.roomId() === layouts.activeId ? shown.room() : onFile;
      const edited = edit({ layouts, open, copies });
      return edited ? { roomLayouts: keepRoomNumbers(layouts, open, edited, open, wordsNow()) } : "refused";
    }),
  );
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
    lastOutside.delete(roomId);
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
  return cubeZones(withReadableScreenAngle(loaded));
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
  /** The open room's edits that failed to save, by what they were made on. */
  let unsaved: { roomId: string; base: RoomMapConfig | null } | null = null;
  /** The copy each state of a room has, those in the undo history too: a step back or forward, or a save made
   *  later, finds the one of the very room it is about. None for a room that nothing from outside is in. */
  const copyAt = new WeakMap<RoomMapConfig, StoredRoomCopy>();
  const setCopy = (room: RoomMapConfig, copy: StoredRoomCopy | undefined) => void (copy ? copyAt.set(room, copy) : copyAt.delete(room));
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

  /** The copy of `next` for the file, `base` being what the edit is worked out from. The one that is there keeps
   *  what others wrote into it, and `left` is the file's own: others may have written into the room too. */
  const copyOf = (next: RoomMapConfig, base: RoomMapConfig | null): CopyStep => (found, was, now) => {
    const copy = copyAt.get(next);
    if (!copy) return undefined;
    const isLeft = copy.left === roomVersion(next);
    if (found?.at !== copy.at) return { config: mergeEditorSave(was, base, copy.config), at: copy.at, left: isLeft ? roomVersion(now) : copy.left };
    return isLeft ? copyMovedAlong(found, was, now) : found;
  };
  const editOf = (roomId: string, base: RoomMapConfig | null, next: RoomMapConfig): OwedEdit => ({
    roomId,
    edit: (room) => mergeEditorSave(room, base, next),
    copy: copyOf(next, base),
  });

  /** `later` is the edit as it is made once more after a failure, when others may have written the room in
   *  between. */
  const writeEdit = async (one: OwedEdit, later = one): Promise<boolean> => {
    try {
      await storeEdit(one, true);
      saved();
      return true;
    } catch (err) {
      if (!isOnScreen(one.roomId)) owed.push(later);
      if (screen === null) settleOnNextSave();
      failedToSave(err);
      return false;
    }
  };

  /** False when it did not reach the file. */
  const writeRoom = async (roomId: string, next: RoomMapConfig): Promise<boolean> => {
    // Until the file is read, what is on screen is an empty stand-in, not the user's room.
    if (!hasRead) return false;
    const base = written.get(roomId) ?? null;
    const owing = unsaved?.roomId === roomId ? unsaved : { roomId, base };
    const ok = await writeEdit(editOf(roomId, base, next), editOf(roomId, owing.base, next));
    if (ok) written.set(roomId, next);
    else written.delete(roomId);
    if (!ok && isOnScreen(roomId)) unsaved = owing;
    else if (unsaved?.roomId === roomId) unsaved = null;
    return ok;
  };
  const persist = (roomId: string, next: RoomMapConfig) => enqueue(async () => void (await writeRoom(roomId, next)));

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

  /** Each step's room with the copy that goes with it. */
  const carryCopies = (before: RoomMapState, action: RoomMapAction, map: RoomMapState) => {
    if (action.type === "readLights") {
      const readCopy = (room: RoomMapConfig, now: RoomMapConfig) => {
        const copy = copyAt.get(room);
        if (copy) setCopy(now, { ...copyMovedAlong(copy, room, now), config: action.read(copy.config).room });
      };
      for (const room of [...map.past, ...map.future]) {
        const copy = copyAt.get(room);
        if (copy) setCopy(room, { ...copyMovedAlong(copy, room, action.read(room).room), config: action.read(copy.config).room });
      }
      return readCopy(before.config, map.config);
    }
    // A gesture that ends where it began gives its step up: that is the room it began with again.
    const isGivenUp = action.type === "apply" && map.past.length < before.past.length;
    const from = action.type === "undo" || isGivenUp ? before.past[before.past.length - 1]! : action.type === "redo" ? before.future[before.future.length - 1]! : before.config;
    const copy = copyAt.get(from);
    // From a room that is as its copy, an edit by hand goes on without: nothing from outside is in it.
    const isOwn = action.type === "apply" && !isGivenUp && map.past !== before.past;
    setCopy(map.config, isOwn ? copyOfNow(copy, from) : copy);
  };
  const dispatch = (action: RoomMapAction) => {
    if (show === null) return;
    const before = view.map;
    const map = roomMapReducer(before, action);
    if (map === before) return;
    if (map.config !== before.config) carryCopies(before, action, map);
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
    // A hand that rests on its way through a drag has not let go: one drag is one save.
    timer = setTimeout(() => onceLetGo(flush), GESTURE_COALESCE_MS);
  };
  const self: OnScreen = {
    roomId: () => view.map.roomId,
    room: () => view.map.config,
    dispatch,
    takeLights: (read) => takeLights(read),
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
      if (map.config !== before.config) {
        const copy = copyAt.get(before.config);
        setCopy(map.config, copyAfterOutside(copy, before.config, map.config, Date.now()));
        lastOutside.set(before.roomId, { was: before.config, left: roomVersion(map.config), copy });
      }
      set({ map });
      // One that an earlier save could not write is still to be saved, though nothing changes now.
      if (map.saveSeq === before.saveSeq && unsaved === null) return "written";
      return (await writeRoom(map.roomId, map.config)) ? "written" : "unsaved";
    },
    putBack: async (stored, { unlessEdited, allow }) => {
      const { roomId, config } = view.map;
      const copy = copyAt.get(config);
      if (!copy) return "none";
      if (allow && !allow(config)) return "refused";
      const onFile = stored.roomMap ?? DEFAULT_ROOM_MAP;
      const kept = normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === roomId && one.at === copy.at);
      // Another page may have written into the room since, which the screen does not show.
      const isEdited = copy.left !== roomVersion(config) || (kept !== undefined && unsaved === null && kept.left !== roomVersion(onFile));
      if (unlessEdited && isEdited) return "edited";
      const room = mergeEditorSave(onFile, written.get(roomId) ?? null, config);
      const patch = openedRoom(putBackOpen(room, (kept ?? copy).config, roomStripsIn(stored), newStripId));
      const map = roomMapReducer(view.map, { type: "apply", patch, replace: true });
      setCopy(map.config, undefined);
      set({ map });
      return (await writeRoom(roomId, map.config)) ? "back" : "unsaved";
    },
    undoOutside: async () => {
      const before = view.map;
      const { roomId, config, past } = before;
      const change = changeToUndo(roomId, config, copyAt.get(config));
      if (typeof change === "string") return change;
      const step = past[past.length - 1];
      const isStep = step !== undefined && roomVersion(step) === roomVersion(change.was);
      // Made while the map was closed it is no step here, and becomes one.
      const action: RoomMapAction = isStep ? { type: "undo" } : { type: "apply", patch: openedRoom(withoutChange(change, config, true)), replace: true };
      const map = roomMapReducer(before, action);
      if (isStep) carryCopies(before, action, map);
      else setCopy(map.config, copyBefore(change, copyAt.get(config), map.config));
      lastOutside.delete(roomId);
      set({ map });
      return (await writeRoom(roomId, map.config)) ? "back" : "unsaved";
    },
    changeRoom: (change) => openRoom({ roomId: view.map.roomId, config: view.map.config }, false, change),
    keepAsIs: () => {
      const { past, config, future } = view.map;
      for (const room of [...past, config, ...future]) setCopy(room, undefined);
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
        let copy: StoredRoomCopy | undefined = normalizeRoomCopies(stored.roomCopies).changed.find((one) => one.roomId === activeId);
        for (const one of own) {
          const was = room;
          room = one.edit(was);
          if (one.copy) copy = one.copy(copy, was, room);
        }
        const config = stored.roomMap || own.length > 0 ? openedRoom(room) : DEFAULT_ROOM_MAP;
        hasRead = true;
        screen = self;
        dispatch({ type: "hydrate", roomId: activeId, config });
        setCopy(view.map.config, copy && copyMovedAlong(copy, room, view.map.config));
        // The stored map as it is, not the converted copy, so the conversion reaches the file.
        written.set(activeId, stored.roomMap ?? DEFAULT_ROOM_MAP);
        unsaved = own.length > 0 ? { roomId: activeId, base: stored.roomMap ?? DEFAULT_ROOM_MAP } : null;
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
    if (unsaved?.base) unsaved = { ...unsaved, base: reader(unsaved.base).room };
    dispatch({ type: "readLights", read: reader, resave: takePending() !== null });
  };

  const open = (next: (view: RoomMapView) => void) => {
    show = next;
    const stopHand = watchHand({ down: press, up: letGo });
    // Rust has moved the file already; the next save from here would write the old id back.
    const stopMoves = hueAreaMoves.subscribe(({ from, to }) =>
      enqueue(async () => {
        if (hasRead && isOnScreen(view.map.roomId)) showLights((room) => underArea(room, from, to));
      }),
    );
    const stopLooks = shellStore.onSaved((saved) => {
      if (!saved.roomMap) return;
      enqueue(async () => {
        const stored = await shellStore.load();
        const { roomId } = view.map;
        if (!hasRead || !isOnScreen(roomId) || !stored.roomMap || normalizeRoomLayouts(stored.roomLayouts).activeId !== roomId) return;
        const reader = looksOnFile(stored.roomMap);
        if (reader(view.map.config).room !== view.map.config) showLights(reader);
      });
    });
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
        await writeEdit(editOf(last.roomId, last.base, view.map.config));
      });
      show = null;
      stopHand();
      stopMoves();
      stopLooks();
    };
  };

  // The room's last edits, its move into the list and the room that opens are one write: another window
  // and Rust read either the old pair or the new one, and a failed write leaves the old room whole.
  /** In its turn of the queue. `waiting`: the room being left had edits that nobody has saved. */
  const openRoom = async (leaving: { roomId: string; config: RoomMapConfig }, waiting: boolean, change: CopiesChange): Promise<RoomChangeResult> => {
    const base = written.get(leaving.roomId) ?? null;
    const failed = unsaved?.roomId === leaving.roomId ? unsaved : null;
    // The edits still waiting, or an earlier failed save's.
    const isUnsaved = waiting || failed !== null || base === null;
    const due = owed;
    const own = editOf(leaving.roomId, base, leaving.config);
    let result: RoomChangeResult = "refused";
    try {
      const write = { opened: null as RoomLayoutsWrite | null, copy: undefined as StoredRoomCopy | undefined };
      await shellStore.update((stored) => {
        // First, so a room that opens has the edits it is owed on screen too.
        const current = settleOwed(stored, due);
        const left = { ...current, ...editInto(current, own) };
        const known = normalizeRoomLayouts(left.roomLayouts);
        const copies = normalizeRoomCopies(left.roomCopies);
        const opened = known.activeId === leaving.roomId ? change(known, left.roomMap ?? DEFAULT_ROOM_MAP, roomStripsIn(current), copies) : null;
        write.opened = opened;
        if (opened) {
          const { roomMap, roomLayouts, roomCopies = copies } = opened;
          const now = copiesAfterList(roomCopies, known, roomLayouts, roomMap);
          write.copy = now.changed.find((one) => one.roomId === roomLayouts.activeId);
          return { roomMap, roomLayouts, ...(left.roomCopies !== stored.roomCopies && { roomCopies: left.roomCopies }), ...copiesWrite(copies, now) };
        }
        return isUnsaved || due.length > 0 ? roomsOf(left) : null;
      });
      owed = owed.filter((one) => !due.includes(one));
      written.set(leaving.roomId, leaving.config);
      if (unsaved === failed) unsaved = null;
      if (write.opened) {
        const { roomMap, roomLayouts } = write.opened;
        result = "opened";
        written.set(roomLayouts.activeId, roomMap);
        dispatch({ type: "open", roomId: roomLayouts.activeId, config: openedRoom(roomMap), written: leaving.config });
        setCopy(view.map.config, write.copy && copyMovedAlong(write.copy, roomMap, view.map.config));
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
            const [known, open] = [normalizeRoomLayouts(current.roomLayouts), current.roomMap ?? DEFAULT_ROOM_MAP];
            write.edited = edit(known, open);
            const copies = normalizeRoomCopies(current.roomCopies);
            return write.edited && { roomLayouts: write.edited, ...copiesWrite(copies, copiesAfterList(copies, known, write.edited, open)) };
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
    settle: (edit) => {
      const run = () => {
        if (!hasRead || !isOnScreen(view.map.roomId) || edit(view.map.config) === view.map.config) return;
        dispatch({ type: "readLights", read: (room) => ({ room: edit(room), moved: false }), resave: true });
      };
      if (!self.waitForHand(run)) run();
    },
    reload: () => {
      if (show === null) return;
      set({ loadFailed: false, loading: true });
      read();
    },
    retrySave,
  };
}

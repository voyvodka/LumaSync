import type { RoomMapConfig } from "@/shared/contracts/roomMap";
import { DEFAULT_ROOM_MAP, isSameHueChannel, resolveLaidOut, withReadableScreenAngle } from "@/shared/contracts/roomMap";
import { FIRST_ROOM_ID } from "@/shared/contracts/roomLayouts";
import { placedByHand, seatBacklight } from "../model/backlight";
import { detachHueChannel } from "../model/hueChannelPosition";
import type { NumberedLights } from "../model/hueLightNumbers";
import { lampLooksOf } from "../model/looksOnFile";
import { parseObjectId } from "../model/objectId";
import { keepStripInside, roomBoxOf } from "../model/pieceGeometry";
import { roomObjectAdapter } from "../model/roomObjectKinds";
import { facingSaid } from "../model/screenTurned";

export const MAX_HISTORY = 50;

/** How long a gesture key stays open. Long enough to span the gap between a
 *  key press and its first auto-repeat, short enough that two deliberate
 *  presses a beat apart stay two undo steps. */
export const GESTURE_COALESCE_MS = 600;

/** A function patch is also handed the map as it stood before the open gesture it joins (the
 *  current map otherwise), for a change each step should make from where the gesture began. */
export type RoomMapPatch =
  | Partial<RoomMapConfig>
  | ((config: RoomMapConfig, gestureBase: RoomMapConfig) => Partial<RoomMapConfig>);

export interface RoomMapSelection {
  objectId: string | null;
  hueZoneId: string | null;
}

export interface RoomMapGesture {
  key: string;
  at: number;
}

export interface RoomMapState {
  /** The room `config` is. */
  roomId: string;
  config: RoomMapConfig;
  /** Bumped each time another room opens in place of this one. */
  roomSeq: number;
  /** Bumped when the bridge has numbered its lights anew: an object id held from before names another. */
  lightsSeq: number;
  /** The room left by the last `open` with edits its write did not carry, which still have to reach it. */
  left: { roomId: string; config: RoomMapConfig } | null;
  past: RoomMapConfig[];
  future: RoomMapConfig[];
  selection: RoomMapSelection;
  /** The coalescing gesture still open, or `null` once anything else lands. */
  gesture: RoomMapGesture | null;
  /** Bumped by every change that has to reach disk. */
  saveSeq: number;
  /** Bumped by the user's own changes alone: an edit, an undo, a redo. */
  editSeq: number;
  /** The last change belongs to an open gesture: save once it goes quiet. */
  saveDeferred: boolean;
}

export type RoomMapAction =
  | { type: "hydrate"; roomId: string; config: RoomMapConfig }
  /** Another room takes this one's place; `written` is this one as the switch wrote it. */
  | { type: "open"; roomId: string; config: RoomMapConfig; written: RoomMapConfig }
  | {
      type: "apply";
      patch: RoomMapPatch;
      /** Replace the whole config instead of merging top-level keys. */
      replace?: boolean;
      /** The room's size or finish alone: one laid out from a template is still as it was. Anything
       *  else marks it as worked on without being told to. */
      keepsLaidOut?: boolean;
      /** A typed size: the patch and the strips start from the room as it was before the first of the sizes
       *  in a row, so a corrected number finds every piece where the wrong one took it from. */
      fromFirstSize?: boolean;
      gesture?: RoomMapGesture & {
        /** An auto-repeat of the same key: joins the open gesture however long
         *  the OS waited before repeating. */
        continued?: boolean;
      };
    }
  /** The bridge's lights were read, and the file has them: `read` puts the room under their numbers too.
   *  `resave`: an edit was still waiting to be written, and goes now. */
  | { type: "readLights"; read: (config: RoomMapConfig) => NumberedLights<RoomMapConfig>; resave: boolean }
  | { type: "undo" }
  | { type: "redo" }
  | { type: "select"; objectId: string | null }
  | { type: "selectHueZone"; hueZoneId: string | null }
  /** Nothing selected: a click on bare floor. `select(null)` alone leaves a zone active. */
  | { type: "clearSelection" };

export function initialRoomMapState(): RoomMapState {
  return {
    roomId: FIRST_ROOM_ID,
    config: DEFAULT_ROOM_MAP,
    roomSeq: 0,
    lightsSeq: 0,
    left: null,
    past: [],
    future: [],
    selection: { objectId: null, hueZoneId: null },
    gesture: null,
    saveSeq: 0,
    editSeq: 0,
    saveDeferred: false,
  };
}

/** The room each typed size was worked out from. Kept by the room it made, so any other change makes a room
 *  with none, and an undo back to a sized one finds its own again. */
const firstSizes = new WeakMap<RoomMapConfig, RoomMapConfig>();

export const roomBeforeSizes = (config: RoomMapConfig): RoomMapConfig | undefined => firstSizes.get(config);

function resolvePatch(patch: RoomMapPatch, config: RoomMapConfig, gestureBase: RoomMapConfig = config): Partial<RoomMapConfig> {
  return typeof patch === "function" ? patch(config, gestureBase) : patch;
}

function objectExists(config: RoomMapConfig, objectId: string): boolean {
  const ref = parseObjectId(objectId);
  return ref ? roomObjectAdapter(ref).exists(config, ref) : false;
}

/** Undo can take away the very object that is selected; a selection pointing
 *  at nothing would leave the inspector dangling. */
function reconcileSelection(config: RoomMapConfig, selection: RoomMapSelection): RoomMapSelection {
  const objectId =
    selection.objectId !== null && objectExists(config, selection.objectId) ? selection.objectId : null;
  const hueZoneId =
    selection.hueZoneId !== null && config.zones.some((z) => z.id === selection.hueZoneId)
      ? selection.hueZoneId
      : null;
  if (objectId === selection.objectId && hueZoneId === selection.hueZoneId) return selection;
  return { objectId, hueZoneId };
}

function pushBounded(stack: RoomMapConfig[], entry: RoomMapConfig): RoomMapConfig[] {
  return [...stack.slice(-(MAX_HISTORY - 1)), entry];
}

function joinsOpenGesture(
  open: RoomMapGesture | null,
  next: NonNullable<Extract<RoomMapAction, { type: "apply" }>["gesture"]>,
): boolean {
  if (!open || open.key !== next.key) return false;
  return next.continued === true || next.at - open.at <= GESTURE_COALESCE_MS;
}

/** A piece saved without a rotation stands as one at 0° does, which is what a whole turn leaves it at. The screen's own
 *  0 is the back wall, and none is the front one. */
const asSeen = (of: keyof RoomMapConfig) => (key: string, value: unknown) => (of !== "tvAnchor" && key === "rotation" && value === 0 ? undefined : value);

/** Whether two rooms are the same to look at. Where the room came from is no part of that, or a drag
 *  given up would leave an undo step behind. */
export function changesNothing(from: RoomMapConfig, to: RoomMapConfig): boolean {
  const keys = new Set([...Object.keys(from), ...Object.keys(to)]) as Set<keyof RoomMapConfig>;
  keys.delete("laidOut");
  for (const key of keys) {
    if (from[key] !== to[key] && JSON.stringify(from[key], asSeen(key)) !== JSON.stringify(to[key], asSeen(key))) return false;
  }
  return true;
}

function withLaidOut(config: RoomMapConfig, laidOut: RoomMapConfig["laidOut"]): RoomMapConfig {
  if (config.laidOut === laidOut) return config;
  const { laidOut: _was, ...rest } = config;
  return laidOut === undefined ? rest : { ...rest, laidOut };
}

function markEdited(config: RoomMapConfig): RoomMapConfig {
  const laidOut = resolveLaidOut(config);
  return laidOut && !laidOut.edited ? withLaidOut(config, { ...laidOut, edited: true }) : config;
}

/** A step back or forward with what the bridge has said since, and where a light was set to look, which is done
 *  outside the editor: no edit adds a light, names one or sets its look, so the user cannot have meant to undo it. A light would be gone until the map is opened again, and one without
 *  its key takes another's place the next time the area changes. */
function keepNamedLights(before: RoomMapConfig, now: RoomMapConfig): RoomMapConfig {
  let unnamed = false;
  const known = before.hueChannels.map((light) => {
    const is = now.hueChannels.find((other) => isSameHueChannel(other, light));
    if (!is || (is.lightKey === light.lightKey && is.channelId === light.channelId && is.lookAt === light.lookAt)) return light;
    unnamed = true;
    const { lookAt: _, ...rest } = light;
    return { ...rest, channelId: is.channelId, ...(is.lightKey == null ? {} : { lightKey: is.lightKey }), ...(is.lookAt === undefined ? {} : { lookAt: is.lookAt }) };
  });
  const structures = lampLooksOf(now, before.structures);
  const step = unnamed || structures !== before.structures ? { ...before, hueChannels: known, ...(structures && { structures }) } : before;
  const named = now.hueChannels.filter((light) => !step.hueChannels.some((known) => isSameHueChannel(known, light) || (!known.entertainmentAreaId && known.channelIndex === light.channelIndex)));
  return named.length === 0 ? step : { ...step, hueChannels: [...step.hueChannels, ...named.map((light) => detachHueChannel(light, now.zones))] };
}

/** One place for every writer: whatever moved the screen or a strip, the screen's own ends behind it.
 *  `from` is the room the edit began in, null for a room put in its place. */
function settleStrips(config: RoomMapConfig, from: RoomMapConfig | null): RoomMapConfig {
  const room = roomBoxOf(config);
  const inside = (strip: RoomMapConfig["usbStrips"][number]) => keepStripInside(strip, room);
  let next = config;
  const settle = (usbStrips: RoomMapConfig["usbStrips"] | null) => {
    if (usbStrips) next = { ...next, usbStrips };
  };
  if (from) {
    settle(seatBacklight(next, from, inside));
    settle(placedByHand(next, from));
  }
  settle(seatBacklight(next, null, inside));
  return next;
}

export function roomMapReducer(state: RoomMapState, action: RoomMapAction): RoomMapState {
  switch (action.type) {
    case "hydrate": {
      const config = settleStrips(action.config, null);
      return {
        ...state,
        roomId: action.roomId,
        config,
        past: [],
        future: [],
        gesture: null,
        selection: reconcileSelection(config, state.selection),
      };
    }
    // The selection goes whole: a copied room has pieces with the same ids.
    case "open":
      return {
        roomId: action.roomId,
        config: action.config,
        roomSeq: state.roomSeq + 1,
        lightsSeq: state.lightsSeq,
        left: state.config === action.written ? null : { roomId: state.roomId, config: state.config },
        past: [],
        future: [],
        selection: { objectId: null, hueZoneId: null },
        gesture: null,
        saveSeq: state.saveSeq,
        editSeq: state.editSeq,
        saveDeferred: false,
      };
    case "apply": {
      const merges = action.gesture !== undefined && joinsOpenGesture(state.gesture, action.gesture);
      const base = merges ? state.past[state.past.length - 1] : undefined;
      const began = base ?? state.config;
      const from = (action.fromFirstSize && firstSizes.get(began)) || began;
      const partial = resolvePatch(action.patch, state.config, from);
      const merged = action.replace ? (partial as RoomMapConfig) : { ...state.config, ...partial };
      const settled = facingSaid(from, settleStrips(merged, action.replace ? null : from));
      // An arrow held against a wall rebuilt the array it left as it was: no undo step, no save.
      // It still ends the gesture it does not join, or the drag's next step would join the one before.
      if (changesNothing(state.config, settled)) {
        // A blank room picked over the empty map: which room it is is new, and there is nothing to undo.
        if (action.replace && JSON.stringify(settled.laidOut) !== JSON.stringify(state.config.laidOut)) {
          return { ...state, config: withLaidOut(state.config, settled.laidOut), gesture: null, saveSeq: state.saveSeq + 1, editSeq: state.editSeq + 1, saveDeferred: false };
        }
        return merges || !state.gesture ? state : { ...state, gesture: null };
      }
      // A drag given up, back where it began: nothing is left to undo.
      const putBack = base !== undefined && changesNothing(base, settled);
      const config = putBack ? withLaidOut(settled, base.laidOut) : action.replace || action.keepsLaidOut ? settled : markEdited(settled);
      if (action.fromFirstSize) firstSizes.set(config, from);
      return {
        ...state,
        config,
        past: putBack ? state.past.slice(0, -1) : merges ? state.past : pushBounded(state.past, state.config),
        future: [],
        selection: reconcileSelection(config, state.selection),
        gesture: action.gesture && !putBack ? { key: action.gesture.key, at: action.gesture.at } : null,
        saveSeq: state.saveSeq + 1,
        editSeq: state.editSeq + 1,
        saveDeferred: action.gesture !== undefined,
      };
    }
    // What the user did not do skips history on purpose: an undo entry they cannot account for is worse than
    // none. Once a number names another light, a step back would put a light's place under the other's, and
    // the selection would be of the other.
    case "readLights": {
      const { room: config, moved } = action.read(state.config);
      if (config === state.config && !action.resave) return state;
      const next = { ...state, config, gesture: null, ...(action.resave && { saveSeq: state.saveSeq + 1, saveDeferred: false }) };
      if (!moved) return { ...next, selection: reconcileSelection(config, state.selection) };
      return { ...next, lightsSeq: state.lightsSeq + 1, past: [], future: [], selection: { objectId: null, hueZoneId: null } };
    }
    case "undo": {
      const last = state.past[state.past.length - 1];
      if (last === undefined) return state;
      const previous = keepNamedLights(last, state.config);
      return {
        ...state,
        config: previous,
        past: state.past.slice(0, -1),
        future: [...state.future, state.config],
        selection: reconcileSelection(previous, state.selection),
        gesture: null,
        saveSeq: state.saveSeq + 1,
        editSeq: state.editSeq + 1,
        saveDeferred: false,
      };
    }
    case "redo": {
      const undone = state.future[state.future.length - 1];
      if (undone === undefined) return state;
      const next = keepNamedLights(undone, state.config);
      return {
        ...state,
        config: next,
        past: pushBounded(state.past, state.config),
        future: state.future.slice(0, -1),
        selection: reconcileSelection(next, state.selection),
        gesture: null,
        saveSeq: state.saveSeq + 1,
        editSeq: state.editSeq + 1,
        saveDeferred: false,
      };
    }
    case "select":
      if (state.selection.objectId === action.objectId) return state;
      return { ...state, selection: { ...state.selection, objectId: action.objectId } };
    // Exclusive with an object: the inspector and the side list must never
    // disagree about what is selected.
    case "selectHueZone": {
      const objectId = action.hueZoneId !== null ? null : state.selection.objectId;
      if (state.selection.hueZoneId === action.hueZoneId && state.selection.objectId === objectId) {
        return state;
      }
      return { ...state, selection: { objectId, hueZoneId: action.hueZoneId } };
    }
    case "clearSelection":
      if (state.selection.objectId === null && state.selection.hueZoneId === null) return state;
      return { ...state, selection: { objectId: null, hueZoneId: null } };
  }
}

/** The room after `action`, for one that is not on screen. */
export const editedRoom = (roomId: string, config: RoomMapConfig, action: RoomMapAction): RoomMapConfig =>
  roomMapReducer({ ...initialRoomMapState(), roomId, config: withReadableScreenAngle(config) }, action).config;

/** A stored room as the editor has it once it opens, for one that is read alone. */
export const roomAsOpened = (config: RoomMapConfig): RoomMapConfig => settleStrips(withReadableScreenAngle(config), null);

/**
 * Hue entertainment areas made, changed and deleted here. The bridge is read again before every write
 * and believed after it: what a change came to is what the second read says, not what the write was
 * answered. See docs/architecture/hue.md ("Areas are changed from here").
 */

import type { HUE_RUNTIME_STATUS, HUE_STATUS, HueEntertainmentAreaSummary } from "./hue";
import type { CommandStatusOf } from "./status";

/** On all that carry a `username`, `""` means "resolve from the OS keychain", as in `HUE_COMMANDS`. */
export const HUE_AREA_COMMANDS = {
  /** One area as the bridge has it, or none for a new one, with every light that can be in it and
   *  where each most likely stands. Writes nothing. */
  READ: "read_hue_area",
  CREATE: "create_hue_area",
  /** Writes only what differs from the bridge. */
  SAVE: "save_hue_area",
  /** Takes Hue out of the running mode first where the area is the lit one. */
  DELETE: "delete_hue_area",
  /** Takes back the change named, which is the last one or none. */
  UNDO: "undo_hue_area_change",
  /** The user's yes to changing an area that was not made here. Asked once for each. */
  ALLOW: "allow_hue_area_change",
} as const;

// ---------------------------------------------------------------------------
// Where a light stands
// ---------------------------------------------------------------------------

/** The nine places a light can be given without the room: across, seen facing the screen, by depth. */
export const HUE_AREA_SPOT = {
  FRONT_LEFT: "frontLeft",
  FRONT_MIDDLE: "frontMiddle",
  FRONT_RIGHT: "frontRight",
  MIDDLE_LEFT: "middleLeft",
  MIDDLE: "middle",
  MIDDLE_RIGHT: "middleRight",
  BACK_LEFT: "backLeft",
  BACK_MIDDLE: "backMiddle",
  BACK_RIGHT: "backRight",
} as const;

export type HueAreaSpot = (typeof HUE_AREA_SPOT)[keyof typeof HUE_AREA_SPOT];

/** Where each is, across and in depth: `SPOTS` in `commands/hue/areas/place.rs`, which moves a light there.
 *  A place the bridge did not take while it streamed is kept in the room from these. */
export const HUE_AREA_SPOT_AT = {
  [HUE_AREA_SPOT.FRONT_LEFT]: [-0.8, 0.9],
  [HUE_AREA_SPOT.FRONT_MIDDLE]: [0, 0.9],
  [HUE_AREA_SPOT.FRONT_RIGHT]: [0.8, 0.9],
  [HUE_AREA_SPOT.MIDDLE_LEFT]: [-0.8, 0],
  [HUE_AREA_SPOT.MIDDLE]: [0, 0],
  [HUE_AREA_SPOT.MIDDLE_RIGHT]: [0.8, 0],
  [HUE_AREA_SPOT.BACK_LEFT]: [-0.8, -0.8],
  [HUE_AREA_SPOT.BACK_MIDDLE]: [0, -0.8],
  [HUE_AREA_SPOT.BACK_RIGHT]: [0.8, -0.8],
} as const satisfies Record<HueAreaSpot, readonly [x: number, y: number]>;

/** A point in the Hue cube, `[-1, 1]` each: x left to right, y +1 at the screen's wall, z floor to ceiling. */
export interface HueAreaPoint {
  x: number;
  y: number;
  z: number;
}

/** What a light's place goes by. */
export const HUE_AREA_PLACE_FROM = {
  /** The area on the bridge has it there. */
  BRIDGE: "bridge",
  /** The user placed it in the room; for a light of the area the room says otherwise than the bridge. */
  ROOM: "room",
  /** A word in its name: left, right, back, ceiling. */
  NAME: "name",
  /** What it is: a ceiling lamp, a strip behind the TV. */
  TYPE: "type",
  /** Nothing says where: it stands along the front with the others. The one to mark as a guess. */
  SPREAD: "spread",
} as const;

export type HueAreaPlaceFrom = (typeof HUE_AREA_PLACE_FROM)[keyof typeof HUE_AREA_PLACE_FROM];

/** A light that can be in an area, or is in this one. */
export interface HueAreaLight {
  /** The entertainment service: what an area holds, and the front part of a channel's `lightKey`. */
  serviceId: string;
  /** What `identify_hue_lights` takes. `null` when the bridge does not say. */
  lightId: string | null;
  name: string | null;
  archetype: string | null;
  roomId: string | null;
  roomName: string | null;
  inArea: boolean;
  /** `false` for a light of the area of which the bridge no longer says that it can join one. */
  canJoin: boolean;
  /** One, or the two ends of a light with several colours. */
  points: HueAreaPoint[];
  /** The nearest to its middle. */
  spot: HueAreaSpot;
  placeFrom: HueAreaPlaceFrom;
  /** Ticked at first in a new area: the lights of one Hue room, ten at most. */
  suggested: boolean;
}

// ---------------------------------------------------------------------------
// An area
// ---------------------------------------------------------------------------

export const HUE_AREA_STREAMER = {
  NONE: "none",
  /** This app: lit, starting or being brought back. */
  OURS: "ours",
  OTHER_APP: "otherApp",
} as const;

export type HueAreaStreamer = (typeof HUE_AREA_STREAMER)[keyof typeof HUE_AREA_STREAMER];

/** Where the bridge now has one of the area's channels. The stream's own list keeps the places from
 *  its start, so a save while lit is read here. */
export interface HueAreaChannelPlace {
  channelId: number;
  /** As in `HueAreaChannelInfo`. */
  lightKey?: string;
  positionX: number;
  positionY: number;
  positionZ: number | null;
}

export interface HueAreaState {
  id: string;
  name: string;
  /** The bridge's `configuration_type`, an open set: `screen`, `music` and so on. */
  kind: string;
  /** Of its name, lights and places. A save and a delete send back the one they were shown. */
  revision: string;
  streamer: HueAreaStreamer;
  /** `false` ⇒ ask before the first change (`ALLOW`). The bridge does not say who made an area. */
  mayChange: boolean;
  channels: HueAreaChannelPlace[];
}

/** A Hue room a new area can be made of. */
export interface HueAreaRoom {
  /** `null` for the lights that are in no room. */
  roomId: string | null;
  name: string | null;
  /** What an area of it is called: the room's name, with a number where another area has that. */
  areaName: string | null;
  /** The lights to take: ten at most, those beside the screen first. */
  serviceIds: string[];
  /** How many of its lights can be in an area. `0` ⇒ it has lights, and none of them can. */
  lightCount: number;
}

/** `area` and `lights` are empty on every failure. */
export interface HueAreaReadResult {
  status: CommandStatusOf<ReadHueAreaStatusCode>;
  /** `null` for a new one. */
  area: HueAreaState | null;
  lights: HueAreaLight[];
  /** For a new one: the rooms it can be made of, the likeliest first. Its lights are the ones `suggested`. */
  rooms: HueAreaRoom[];
  /** For a new one: the name of the Hue room its ticked lights are in, with a number where that is taken. */
  suggestedName: string | null;
  /** Every area there is. `CREATE` sends them back, to be told when another has appeared. */
  areaIds: string[];
}

/** What the bridge takes as a name: 1 to this many characters. */
export const HUE_AREA_NAME_MAX = 32;

export interface HueAreaPlacedLight {
  serviceId: string;
  /** As `READ` gave them. */
  points: HueAreaPoint[];
  /** Picked by the user: the points move there together, keeping length, direction and height. */
  spot?: HueAreaSpot;
}

export interface HueAreaDraft {
  name: string;
  lights: HueAreaPlacedLight[];
}

/** Absent leaves it. */
export interface HueAreaChange {
  name?: string;
  moved?: HueAreaMove[];
  added?: HueAreaPlacedLight[];
  /** Service ids. */
  removed?: string[];
}

export interface HueAreaMove {
  serviceId: string;
  spot: HueAreaSpot;
}

export const HUE_AREA_PART = {
  NAME: "name",
  LIGHTS: "lights",
  PLACES: "places",
  /** Each light's share of the brightness, which only an undone delete writes. */
  BALANCE: "balance",
  /** The lamp chosen by hand to pass the stream on. Only an undone delete writes it. */
  RELAY: "relay",
} as const;

export type HueAreaPart = (typeof HUE_AREA_PART)[keyof typeof HUE_AREA_PART];

export const HUE_AREA_UNDO_OF = {
  CREATE: "create",
  EDIT: "edit",
  DELETE: "delete",
} as const;

export type HueAreaUndoOf = (typeof HUE_AREA_UNDO_OF)[keyof typeof HUE_AREA_UNDO_OF];

/** The one change that can be taken back, until the next one or until the app closes. An edit goes back
 *  without what somebody else changed on the bridge while it was saved. */
export interface HueAreaUndo {
  id: number;
  of: HueAreaUndoOf;
  areaId: string;
  areaName: string;
}

/** None of the commands rejects. */
export interface HueAreaChangeResult<TCode extends string> {
  status: CommandStatusOf<TCode>;
  /** The area as the last read has it; `null` when it is gone, was never made, or could not be read. */
  area: HueAreaState | null;
  /** The list by the last read, as `list_hue_entertainment_areas` gives it. `null`: not read. */
  areas: HueEntertainmentAreaSummary[] | null;
  /** What was asked for and is not on the bridge. */
  notSaved: HueAreaPart[];
  /** What can be taken back now, whatever this command came to. */
  undo: HueAreaUndo | null;
  /** An undone delete makes the area anew, under an id of its own. This is the one it had: whatever was
   *  saved under it has been moved to `area.id`. */
  replacedAreaId: string | null;
}

// ---------------------------------------------------------------------------
// Status codes. One union per command, each exactly what its Rust constructor puts on `status.code`.
// ---------------------------------------------------------------------------

type Code<T> = T[keyof T];

/** What stops any of them before a write. */
type HueAreaBridgeCode =
  | typeof HUE_STATUS.IP_INVALID
  | typeof HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED;

export const READ_HUE_AREA_STATUS = {
  READ: "HUE_AREA_READ",
  /** The bridge has no area of this id any more. */
  GONE: "HUE_AREA_GONE",
  NOT_REACHED: "HUE_AREA_NOT_REACHED",
} as const;

export const CREATE_HUE_AREA_STATUS = {
  CREATED: "HUE_AREA_CREATED",
  /** It is there, and `notSaved` says in what it differs from what was asked. */
  IN_PART: "HUE_AREA_IN_PART",
  /** An area has appeared that `seenAreaIds` does not have. Nothing was made; `areas` has it. */
  LIST_CHANGED: "HUE_AREA_LIST_CHANGED",
  /** `details` names the field. Nothing was sent. */
  INVALID: "HUE_AREA_CHANGE_INVALID",
  /** The bridge said no, or said yes and has none. `details` has its words. */
  REFUSED: "HUE_AREA_REFUSED",
  /** It holds no more areas. */
  BRIDGE_FULL: "HUE_AREA_BRIDGE_FULL",
  /** No answer. If the write was sent, the read after it found nothing done. */
  NOT_REACHED: "HUE_AREA_NOT_REACHED",
  /** Sent, and the bridge could not be read afterwards. The next try reads the list first. */
  UNKNOWN: "HUE_AREA_OUTCOME_UNKNOWN",
} as const;

export const SAVE_HUE_AREA_STATUS = {
  SAVED: "HUE_AREA_SAVED",
  /** Some of it is on the bridge, and `notSaved` names the rest. */
  IN_PART: "HUE_AREA_IN_PART",
  /** The bridge has all of it already. */
  NOTHING_TO_SAVE: "HUE_AREA_NOTHING_TO_SAVE",
  INVALID: "HUE_AREA_CHANGE_INVALID",
  /** Not made here, and the user has not said yes yet. */
  ASK_FIRST: "HUE_AREA_ASK_FIRST",
  /** Its name, lights or places are not those of `revision` any more. `area` has them as they are. */
  CHANGED_ELSEWHERE: "HUE_AREA_CHANGED_ELSEWHERE",
  /** Another app streams to it. */
  IN_USE: "HUE_AREA_IN_USE",
  /** Lights come or go while this app lights the area, and Hue did not let go of it for that: its stream
   *  did not end, or the bridge still reports one. Nothing was sent, a new name included. */
  STILL_LIT: "HUE_AREA_STILL_LIT",
  GONE: "HUE_AREA_GONE",
  REFUSED: "HUE_AREA_REFUSED",
  NOT_REACHED: "HUE_AREA_NOT_REACHED",
  UNKNOWN: "HUE_AREA_OUTCOME_UNKNOWN",
} as const;

export const DELETE_HUE_AREA_STATUS = {
  DELETED: "HUE_AREA_DELETED",
  ASK_FIRST: "HUE_AREA_ASK_FIRST",
  CHANGED_ELSEWHERE: "HUE_AREA_CHANGED_ELSEWHERE",
  IN_USE: "HUE_AREA_IN_USE",
  /** Hue would not leave the running mode, was switched on again meanwhile, its stream did not end, or the
   *  bridge still reports one after our stop. The area stands. */
  STILL_LIT: "HUE_AREA_STILL_LIT",
  /** It was gone already. If it was the chosen one, none is chosen now. */
  GONE: "HUE_AREA_GONE",
  REFUSED: "HUE_AREA_REFUSED",
  NOT_REACHED: "HUE_AREA_NOT_REACHED",
  /** Sent, and the bridge could not be read afterwards. `undo` is on offer: it makes the area again, or,
   *  where the bridge still has it, chooses it again if it was the chosen one. */
  UNKNOWN: "HUE_AREA_OUTCOME_UNKNOWN",
} as const;

export const UNDO_HUE_AREA_STATUS = {
  UNDONE: "HUE_AREA_UNDONE",
  IN_PART: "HUE_AREA_IN_PART",
  /** There is another change by now, or none. */
  EXPIRED: "HUE_AREA_UNDO_EXPIRED",
  /** The area was changed since by someone else, so it is left as it is and the undo is over. */
  CHANGED_ELSEWHERE: "HUE_AREA_CHANGED_ELSEWHERE",
  IN_USE: "HUE_AREA_IN_USE",
  STILL_LIT: "HUE_AREA_STILL_LIT",
  GONE: "HUE_AREA_GONE",
  REFUSED: "HUE_AREA_REFUSED",
  BRIDGE_FULL: "HUE_AREA_BRIDGE_FULL",
  NOT_REACHED: "HUE_AREA_NOT_REACHED",
  UNKNOWN: "HUE_AREA_OUTCOME_UNKNOWN",
  /** The deleted area is back, but its places in the rooms are still under the old id: the settings
   *  could not be written. */
  NOT_KEPT: "HUE_AREA_NOT_KEPT",
} as const;

export const ALLOW_HUE_AREA_STATUS = {
  ALLOWED: "HUE_AREA_ALLOWED",
  /** The id is no area's, as on `update_hue_channel_positions`. */
  INVALID: "HUE_AREA_INVALID",
  NOT_KEPT: "HUE_AREA_NOT_KEPT",
} as const;

export type ReadHueAreaStatusCode = Code<typeof READ_HUE_AREA_STATUS> | HueAreaBridgeCode;
export type CreateHueAreaStatusCode = Code<typeof CREATE_HUE_AREA_STATUS> | HueAreaBridgeCode;
export type SaveHueAreaStatusCode = Code<typeof SAVE_HUE_AREA_STATUS> | HueAreaBridgeCode;
export type DeleteHueAreaStatusCode = Code<typeof DELETE_HUE_AREA_STATUS> | HueAreaBridgeCode;
export type UndoHueAreaStatusCode = Code<typeof UNDO_HUE_AREA_STATUS> | HueAreaBridgeCode;
export type AllowHueAreaStatusCode = Code<typeof ALLOW_HUE_AREA_STATUS>;

/**
 * The lights' own colours, for the 3D room of the main window: a page asks for them while it shows the
 * room's View face, gets raw frames on a `Channel`, and lets go.
 *
 * A frame starts with the header of {@link LIGHT_FRAME} and is cut for one
 * {@link RoomLightsLayout}, which says whose colours they are. An unchanged frame is not sent, so silence
 * is no fault: a still screen sends none.
 *
 * Rust ends the feed itself when the window is hidden, minimised or loaded anew and when the channel is
 * gone. A page that is back asks again. docs/architecture/room-map.md, "The room shows the strips' own
 * colours".
 *
 * Rust handoff: `src-tauri/src/commands/room_feed.rs`.
 */

import type { LightId } from "./lights";
import type { CommandStatusOf } from "./status";

/**
 * A frame of the lights' colours: a little-endian header of four u32 — seq, the layout revision it was cut for,
 * LED count, lamp count — then packed RGB for every LED of a strip and every Hue lamp, as the light looks on a
 * screen. Rust writes it in `light_frames.rs`.
 */
export const LIGHT_FRAME = {
  HEADER_BYTES: 16,
  SEQ_OFFSET: 0,
  REVISION_OFFSET: 4,
  LED_COUNT_OFFSET: 8,
  LAMP_COUNT_OFFSET: 12,
} as const;

export const ROOM_LIGHTS_COMMANDS = {
  /** The room is on screen: its frames go to this channel from here on, and to no earlier one. */
  SUBSCRIBE: "subscribe_room_lights",
  /** It is no more. Ends the feed the number is of, and no later one. */
  UNSUBSCRIBE: "unsubscribe_room_lights",
} as const;

export const ROOM_LIGHTS_EVENTS = {
  /** The payload is a {@link RoomLightsLayout}. To the main window, for each new one while it asks. */
  LAYOUT: "room://lights-layout",
} as const;

/** Every strip the running mode drives now, and none it does not. */
export interface RoomLightsLayout {
  /** Grows with every new layout and never resets; a frame names the one it was cut for. */
  layoutRevision: number;
  /** In frame order, the strip the mode is for first. Empty for a run on Hue alone, whose frames are the
   *  lamps' colours only. An Off sends no layout: the page knows it by the mode. */
  strips: RoomLightsStrip[];
  /** The Hue entertainment channels in frame order, after the strips' LEDs: one for each zone of a lamp. A frame
   *  with another number of colours for them has none yet. */
  lamps: number[];
}

export interface RoomLightsStrip {
  /** `null` for an output no saved light is. */
  id: LightId | null;
  leds: number;
}

/** A Tauri `Channel` of raw frames, named by shape so the contracts stay free of the Tauri API. */
export interface RoomLightsChannel {
  onmessage: (frame: ArrayBuffer) => void;
  /** How a channel crosses `invoke` (`__CHANNEL__:<id>`); a plain object without it fails in Rust. */
  toJSON(): string;
}

export interface SubscribeRoomLightsArgs {
  onFrame: RoomLightsChannel;
  /** At most 5 frames a second in place of 15, for a computer that draws the room slowly. */
  slow: boolean;
}

/** `subscription` and `layout` are `null` when nothing was opened. */
export interface RoomLightsSubscribeResult {
  subscription: number | null;
  layout: RoomLightsLayout | null;
  status: CommandStatusOf<RoomLightsSubscribeStatusCode>;
}

export interface RoomLightsUnsubscribeResult {
  status: CommandStatusOf<typeof ROOM_LIGHTS_STATUS.UNSUBSCRIBED>;
}

export const ROOM_LIGHTS_STATUS = {
  SUBSCRIBED: "ROOM_LIGHTS_SUBSCRIBED",
  /** The main window is not on screen; the page asks again once it is. */
  WINDOW_HIDDEN: "ROOM_LIGHTS_WINDOW_HIDDEN",
  /** The running lights could not be read; the log says why, and the room keeps its still picture. */
  FAILED: "ROOM_LIGHTS_FAILED",
  /** Also for a feed that had ended already. */
  UNSUBSCRIBED: "ROOM_LIGHTS_UNSUBSCRIBED",
} as const;

export type RoomLightsSubscribeStatusCode = Exclude<
  (typeof ROOM_LIGHTS_STATUS)[keyof typeof ROOM_LIGHTS_STATUS],
  typeof ROOM_LIGHTS_STATUS.UNSUBSCRIBED
>;

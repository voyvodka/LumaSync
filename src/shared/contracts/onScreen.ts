/**
 * What the app sets on the real screen: which part of the picture a lamp takes its colour from, how late the lights
 * are, pictures of its own to try them with, and how a strip lies round it.
 *
 * One session, opened by a press and by nothing else, with Ambilight running for it on the user's settings. It
 * has an overlay that takes the clicks and the keys, and under it, for a picture of the app's own, a second
 * window that Ambilight sees. The mode it interrupted comes back with its end, whatever ended it, and a mode
 * chosen from anywhere ends it.
 *
 * Rust handoff: `src-tauri/src/commands/on_screen/`. docs/architecture/ui-and-shell.md, "Set on the screen".
 */

import type { LedCalibrationConfig } from "./calibration";
import type { DisplayId } from "./display";
import type { LightAreaAsk } from "./lightAreas";
import type { LightId } from "./lights";
import type { HueLookAt } from "./roomMap";
import type { CommandStatusOf } from "./status";

export const ON_SCREEN_COMMANDS = {
  /** Opens the session, or goes on with another lamp in the one that is open. Answers once the lights are up or
   *  are known not to come, which a slow bridge can take seconds for. */
  OPEN: "open_on_screen",
  /** Done, and Escape. */
  CLOSE: "close_on_screen",
  /** The session as it is; a window reads it on mount, then follows {@link ON_SCREEN_EVENTS.SESSION}. */
  GET: "get_on_screen",
  /** A key or a pick that tells Rust nothing else: a session nobody touches ends by itself. */
  TOUCH: "touch_on_screen",
  /** Has a lamp look there at once, and with `keep` for good. */
  SET_LOOK: "set_on_screen_look",
  /** Holds the lights back so long at once, and with `keep` for good: `outputDelayMs`, as its slider in the main
   *  window sets it. */
  SET_DELAY: "set_on_screen_delay",
  /** One of {@link TEST_SCENES} in place of what is on the screen, or with `null` that again. */
  SET_PICTURE: "set_on_screen_picture",
  /** The lamps' colours, as {@link lampColours} reads them. */
  SUBSCRIBE_COLORS: "subscribe_on_screen_colors",
  /** Of the strip that is set up, the LEDs `from` to before `to` on the wire, and no other. */
  LIGHT_STRIP: "light_on_screen_strip",
} as const;

export const ON_SCREEN_EVENTS = {
  /** `OnScreenSession`, to the session's windows and the main window, when it changes. */
  SESSION: "on-screen://session",
  /** {@link LatencyResult}, to the overlay, after each flash. */
  DELAY: "on-screen://delay",
} as const;

export interface OnScreenLamp {
  name: string;
  /** Every part of it. */
  channelIds: number[];
}

export interface OnScreenArea {
  areaId: string;
  /** The lamp being set, by one of its parts. */
  channelId: number;
  /** Every lamp of the area, so that the overlay asks no bridge. */
  lamps: OnScreenLamp[];
  /** For `read_light_areas`. */
  lights: LightAreaAsk[];
}

/** The app's own pictures, for the lights to follow. */
export const TEST_SCENES = ["edgeTour", "spiral", "sunset", "colorFields", "letterbox"] as const;

export type TestScene = (typeof TEST_SCENES)[number];

/** `scenes` with none named goes on with the one that was chosen last. */
export type OpenOnScreenPayload = ({ show: "area" } & OnScreenArea) | { show: "delay" } | { show: "scenes"; scene?: TestScene } | ({ show: "strip" } & StripOnScreen);

/** A strip that is set up by pressing on the screen where its LEDs are. No picture is followed meanwhile. */
export interface StripOnScreen {
  /** `null` for one that is connected and not saved. */
  stripId: LightId | null;
  /** How many LEDs it has, where that is known. */
  leds: number | null;
}

/** What the presses came to. LED Setup has it as a draft: the user looks at it there and saves it. */
export interface FoundStrip {
  stripId: LightId | null;
  layout: LedCalibrationConfig;
  /** All the LEDs the strip has, more than the layout lights where some are left over. */
  leds: number;
}

/** Where the picture lies on the screen, inside its black bars, as shares of the screen. */
export interface PictureContent {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface OpenSessionFields {
  /** The screen the light comes from. */
  displayId: DisplayId;
  /** Its lights are still on their way. */
  starting: boolean;
  content: PictureContent;
  /** Of the app's own pictures the one that was chosen last. */
  testScene: TestScene;
}

/** Why a session ended. */
export const ON_SCREEN_END = [
  "done",
  /** Nobody touched it for a minute, five while a strip is set up, or a quarter of an hour where one only watches. */
  "untouched",
  "modeChosen",
  /** The light comes from another screen now, or this one is unplugged. */
  "displayGone",
  "hueLost",
  /** Another program came to the front. */
  "otherProgram",
  "ledSetup",
  "away",
  "failed",
] as const;

export type OnScreenEnd = (typeof ON_SCREEN_END)[number];

/** The session as Rust holds it. Never stored: nothing opens on its own. */
export type OnScreenSession =
  /** `null` when none was open since the app started. */
  | { state: "closed"; endedBy: OnScreenEnd | null; found?: FoundStrip }
  | ({
      state: "open";
      show: "area";
      /** `testScene` lies under the overlay. */
      picture: boolean;
    } & OpenSessionFields &
      OnScreenArea)
  | ({ state: "open"; show: "delay" | "scenes" } & OpenSessionFields)
  | ({ state: "open"; show: "strip" } & OpenSessionFields & StripOnScreen);

export type OpenSession = Extract<OnScreenSession, { state: "open" }>;
export type AreaSession = Extract<OnScreenSession, { show: "area" }>;
export type StripSession = Extract<OnScreenSession, { show: "strip" }>;

export interface SetOnScreenLookPayload {
  /** Every part of one lamp. */
  channelIds: number[];
  /** `null` for where it looks by itself. */
  lookAt: HueLookAt | null;
  /** The user has let go: it is saved. Without, it lasts as long as the session. */
  keep: boolean;
}

export interface SetOnScreenDelayPayload {
  /** `OUTPUT_DELAY_RANGE_MS`. */
  delayMs: number;
  /** The user has let go: it is saved. */
  keep: boolean;
}

/** Named by shape so the contracts stay free of the Tauri API. */
export interface LampColoursChannel {
  onmessage: (frame: ArrayBuffer) => void;
  /** How a channel crosses `invoke` (`__CHANNEL__:<id>`); a plain object without it fails in Rust. */
  toJSON(): string;
}

/** A frame is four bytes for each lamp: its channel, red, green, blue as a screen shows them. */
export function lampColours(frame: ArrayBuffer): Map<number, Uint8Array> {
  const count = Math.floor(frame.byteLength / 4);
  const bytes = new Uint8Array(frame);
  return new Map(Array.from({ length: count }, (_, at) => [bytes[at * 4]!, bytes.subarray(at * 4 + 1, at * 4 + 4)]));
}

/**
 * The delay as measured, after each flash: from the moment the system composed or showed the frame to the last byte
 * out, a USB strip's cable and the delay the user has set included. The strip's and the display's own delays are not in it.
 */
export interface LatencyResult {
  /** The newest samples, oldest first, in milliseconds. */
  samplesMs: number[];
  medianMs: number;
  /** Flips that reached no output in time, or were overtaken by the next. */
  dropped: number;
}

export interface OnScreenResult {
  session: OnScreenSession;
  status: CommandStatusOf<OnScreenStatusCode>;
}

export const ON_SCREEN_STATUS = {
  /** The overlay is up and the lights follow. */
  OPENED: "ON_SCREEN_OPENED",
  /** The open session goes on with another lamp, picture or look, or another press opens one already. */
  UPDATED: "ON_SCREEN_UPDATED",
  CLOSED: "ON_SCREEN_CLOSED",
  /** Nothing to change or to close, or it ended before its lights were there. */
  NOT_OPEN: "ON_SCREEN_NOT_OPEN",
  SUBSCRIBED: "ON_SCREEN_SUBSCRIBED",
  /** The strip that is set up takes no light: it is not connected, or its test did not start. */
  STRIP_DARK: "ON_SCREEN_STRIP_DARK",
  /** It is switched off, so no test lights it. */
  STRIP_OFF: "ON_SCREEN_STRIP_OFF",
  /** Neither a strip nor Hue can be lit. */
  NO_OUTPUT: "ON_SCREEN_NO_OUTPUT",
  /** Hue does not light, so there is no lamp to set. */
  NO_LIGHT: "ON_SCREEN_NO_LIGHT",
  /** The saved room cannot be read, and no light goes by it. */
  NO_GEOMETRY: "ON_SCREEN_NO_GEOMETRY",
  /** Screen recording is not allowed, so Ambilight sees nothing. */
  CAPTURE_DENIED: "ON_SCREEN_CAPTURE_DENIED",
  DISPLAY_NOT_FOUND: "ON_SCREEN_DISPLAY_NOT_FOUND",
  /** Nothing keeps the overlay out of what the lights follow on this system: Linux, and Windows before 2004. */
  UNSUPPORTED: "ON_SCREEN_UNSUPPORTED",
  /** A window or Ambilight did not start; `details` says which. The lights are as before. */
  OPEN_FAILED: "ON_SCREEN_OPEN_FAILED",
  /** A window survived its destroy; `details` names it. */
  CLOSE_FAILED: "ON_SCREEN_CLOSE_FAILED",
  /** Where the lamp looks was not written, and it looks where it did before; or the delay was not. */
  SAVE_FAILED: "ON_SCREEN_SAVE_FAILED",
  /** The lights did not go back to the mode that was interrupted. */
  RESTORE_FAILED: "ON_SCREEN_RESTORE_FAILED",
} as const;

type Code<T extends Record<string, string>> = T[keyof T];

export type OnScreenStatusCode = Exclude<Code<typeof ON_SCREEN_STATUS>, typeof ON_SCREEN_STATUS.SUBSCRIBED | typeof ON_SCREEN_STATUS.SAVE_FAILED | typeof ON_SCREEN_STATUS.STRIP_DARK | typeof ON_SCREEN_STATUS.STRIP_OFF>;

export type LightOnScreenStripStatusCode = typeof ON_SCREEN_STATUS.UPDATED | typeof ON_SCREEN_STATUS.STRIP_DARK | typeof ON_SCREEN_STATUS.STRIP_OFF | typeof ON_SCREEN_STATUS.NOT_OPEN;

/** Of a look and of a delay. */
export type SetOnScreenLookStatusCode = typeof ON_SCREEN_STATUS.UPDATED | typeof ON_SCREEN_STATUS.NOT_OPEN | typeof ON_SCREEN_STATUS.SAVE_FAILED;

export type SubscribeOnScreenColorsStatusCode = typeof ON_SCREEN_STATUS.SUBSCRIBED | typeof ON_SCREEN_STATUS.NOT_OPEN;

/** The overlay's window. A counter follows, never given twice: a label is reserved until its destroy completes. */
export const ON_SCREEN_LABEL_PREFIX = "on-screen-area-" as const;

/** The window of the app's own pictures. */
export const ON_SCREEN_PICTURE_LABEL_PREFIX = "on-screen-picture-" as const;

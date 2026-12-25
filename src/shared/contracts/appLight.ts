/**
 * The light of an app: the user lists a game or a player and gives it a light. The light starts by
 * itself once that app has been in front for a moment, and ends when the app closes.
 *
 * Only what the user listed is stored, on this computer. No title of a window is ever read, and the
 * log names no app. docs/architecture/app-light.md
 *
 * Rust handoff: `src-tauri/src/app_light/`.
 */

import type { LightingOutcome } from "./lightingRuntime";
import type { LightingModeKind } from "./mode";

export const APP_LIGHT_COMMANDS = {
  /**
   * A scene is being edited with the page's own controls: until it is let go, no app's light starts or
   * ends. Rust lets go by itself when the page goes or its window is put away.
   */
  HOLD_APP_LIGHTS: "hold_app_lights",
  /** The apps with a window open now. Tens of milliseconds, off the main thread; nothing of it is kept. */
  LIST_OPEN_APPS: "list_open_apps",
  GET_APP_LIGHTS: "get_app_lights",
} as const;

export const APP_LIGHT_EVENTS = {
  /** The payload is an {@link AppLightsSnapshot}. Sent to the main window when it changes. */
  CHANGED: "app-light://changed",
} as const;

/** {@link AppLightsSnapshot} names the row for other full-screen apps by this; no entry has it for an id. */
export const FULL_SCREEN_ROW = "fullScreen";

/**
 * What an app is known by: the first of these that Windows can tell. `appId` is the id of its window,
 * on macOS the bundle id and on X11 the window class. `file` is the program's name and `folder` the
 * folder it lies in, without a folder that is only a version. Compared without regard to case, and
 * never made or changed by a window: it comes from an {@link OpenApp}.
 */
export type AppMatch = { appId: string } | { package: string } | { file: string; folder: string };

/**
 * One of the user's scenes, a mode as it was last set, or `off`. A scene has to be in
 * `ShellState.scenes`: a window that offers the seeded ones saves that list in the same write.
 */
export type AppLight = { sceneId: string } | { kind: LightingModeKind };

/**
 * One entry of `ShellState.appRules`. An entry whose scene is gone, or whose kind this build does not
 * know, stays in the list and does nothing until another light is picked.
 */
export type StoredAppRule = {
  /** A uuid. An app that is taken out and added again is a new entry. */
  id: string;
  match: AppMatch;
  /** The app's own name as the list showed it, for the window alone: Rust does not read it. */
  name: string;
} & AppLight;

/** `status.details` of {@link RefusedAppLight.why} where the user has every output switched off. Nothing is
 *  missing then, and a choice by hand has no word for it. From `NoOutput` in `outputs/app_light.rs`. */
export const APP_LIGHT_NO_OUTPUT_ON = "NO_OUTPUT_ON";

/** What the list says beside its rows. A row is the id of an entry, or {@link FULL_SCREEN_ROW}. */
export interface AppLightsSnapshot {
  /** Strictly increasing; a listener drops anything older than what it holds. */
  revision: number;
  /** The row whose light is on. */
  on: string | null;
  refused: RefusedAppLight | null;
}

/**
 * The light that was asked for last and did not start. It holds until another light starts or the list
 * changes, so it can still be read once the app is closed. What ran before goes on.
 */
export interface RefusedAppLight {
  row: string;
  /** In the words of a choice by hand, though none was made: `requestId` answers nothing. */
  why: LightingOutcome;
}

/** An app with a window open now, for the list a new entry is picked from. */
export interface OpenApp {
  match: AppMatch;
  name: string;
}

export interface OpenAppList {
  /** False where the system does not tell which app is in front, as on Wayland. */
  supported: boolean;
  /** Last used first. An app that cannot be told apart from others is left out, and so is LumaSync. */
  apps: OpenApp[];
}

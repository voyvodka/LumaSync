/**
 * Scenes: whole looks the user keeps under the mode strip, one press each. The frontend's — stored
 * in `ShellState.scenes`, of which Rust reads the ids alone (`appLight.ts`; the tray is handed them
 * ready to play, `TrayScene`); applying one is an ordinary
 * `apply_outputs` with the scene's mode, saying that it is one (`ScenePlay`). A scene's brightness is
 * its level when the user made or changed it; a ready-made one left as it came plays at theirs.
 */

import type { AmbilightPayload, EffectPayload, LitModeKind, SolidColorPayload } from "./mode";

/** The suggested library's scenes; also the `lights:scenes.suggested.*` name keys. */
export const SUGGESTED_SCENE_IDS = {
  MOVIE: "movie",
  GAME: "game",
  WARM_EVENING: "warmEvening",
  READING: "reading",
  FOCUS: "focus",
  NIGHT_LIGHT: "nightLight",
  SUNSET: "sunset",
  DEEP_BLUE: "deepBlue",
  FIREPLACE: "fireplace",
  CANDLELIGHT: "candlelight",
  AURORA: "aurora",
  OCEAN: "ocean",
  PARTY: "party",
  WAKE_UP: "wakeUp",
  DAYLIGHT: "daylight",
} as const;

export type SuggestedSceneId = (typeof SUGGESTED_SCENE_IDS)[keyof typeof SUGGESTED_SCENE_IDS];

/** A scene is a running look; Off is not one. */
export type SceneKind = LitModeKind;

/**
 * One entry of `ShellState.scenes`, flat like `LightingModeConfig`: only the payload of its `kind`
 * is set. Read leniently and kept as written — a kind or effect a newer build saved stays in the
 * list, shown unavailable, and is never rewritten into something this build knows. `scenes` stays
 * a list: a later shape needs a new key, since this build leaves a non-list unedited.
 */
export interface StoredScene {
  /** A uuid; the seeded list uses `seed-<suggestedId>`. */
  id: string;
  /** Set when it came from the library; its localised name shows until the user renames it. */
  suggestedId?: SuggestedSceneId;
  /** The user's name, trimmed and at most `SCENE_LIMITS.nameMaxCodePoints`. */
  name?: string;
  kind: SceneKind;
  solid?: SolidColorPayload;
  /** Its `lightingSmoothingPreset` is the scene's smoothing, saved to the global preference on apply. */
  /** Never holds `outputDelayMs`: a late screen is no part of a look. */
  ambilight?: AmbilightPayload;
  /** Never carries `startedAtMs`: a sunrise scene starts over, except over a sunrise that runs, which it goes on from. */
  effect?: EffectPayload;
}

export const SCENE_LIMITS = {
  maxScenes: 24,
  nameMaxCodePoints: 40,
} as const;

/** The plain names a colour scene is suggested under, in hue order. */
export const COLOUR_NAMES = [
  "white",
  "grey",
  "red",
  "orange",
  "amber",
  "yellow",
  "lime",
  "green",
  "teal",
  "cyan",
  "blue",
  "indigo",
  "purple",
  "magenta",
  "pink",
] as const;
export type ColourName = (typeof COLOUR_NAMES)[number];

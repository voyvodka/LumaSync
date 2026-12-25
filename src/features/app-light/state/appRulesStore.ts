/**
 * The apps the user gave a light, read with the boot read so the page opens on them, then kept in step
 * with every save. Rust runs them; this window alone writes them, through `shellStore.update`, so an edit
 * replays on the list as stored.
 */

import { shellStore } from "@/features/persistence/shellStore";
import { readStoredScenes } from "@/features/scenes/model/sceneLibrary";
import type { AppLight } from "@/shared/contracts/appLight";
import type { ShellState } from "@/shared/contracts/shell";
import { createStore, useStoreSelector } from "@/shared/lib/store";

import { readLight, type StoredRules } from "../model/appRules";

const APP_RULES_UNREADABLE = "APP_RULES_UNREADABLE";

export interface AppRules {
  listed: StoredRules;
  /** The light of any other app in full screen; `null`, as at first, changes nothing. */
  fullScreen: AppLight | null;
}

const NONE: AppRules = { listed: [], fullScreen: null };
const store = createStore<AppRules>(NONE);
/** As last known to be stored, which a failed edit falls back to. */
let stored = NONE;
/** This window's own edits still being written; their echoes would show an older list meanwhile. */
let pending = 0;
let stopFollowingSaves: (() => void) | null = null;

const has = (state: Partial<ShellState>, key: keyof ShellState) => Object.prototype.hasOwnProperty.call(state, key);

const readRules = (state: Partial<ShellState>): AppRules => ({
  listed: Array.isArray(state.appRules) ? state.appRules : [],
  fullScreen: readLight(state.fullScreenRule),
});

/** Starts following the stored rules. `loaded` is a state this window already read at boot. */
export function hydrateAppRules(loaded: Partial<ShellState>): void {
  if (stopFollowingSaves !== null) return;
  stopFollowingSaves = shellStore.onSaved((saved) => {
    const said = readRules(saved);
    if (has(saved, "appRules")) stored = { ...stored, listed: said.listed };
    if (has(saved, "fullScreenRule")) stored = { ...stored, fullScreen: said.fullScreen };
    if (pending === 0) store.set(stored);
  });
  stored = readRules(loaded);
  store.set(stored);
}

export function useAppRules(): AppRules {
  return useStoreSelector(store, (rules) => rules);
}

const namesScene = (light: unknown) => typeof light === "object" && light !== null && "sceneId" in light;

/** Only what `edit` changed, so an entry or a light of a newer build is not written anew. */
function toSave(before: AppRules, next: AppRules, state: ShellState): Partial<ShellState> | null {
  const partial: Partial<ShellState> = {};
  if (next.listed !== before.listed) partial.appRules = next.listed as ShellState["appRules"];
  if (next.fullScreen !== before.fullScreen) partial.fullScreenRule = next.fullScreen ?? undefined;
  if (Object.keys(partial).length === 0) return null;
  // Rust knows a scene by the saved list, which the seeded ones are not in until the first edit of it.
  const offersSeeded = state.scenes === undefined && [...next.listed, next.fullScreen].some(namesScene);
  return offersSeeded ? { ...partial, scenes: readStoredScenes(undefined) } : partial;
}

/**
 * Shown at once, then written on what is stored; a failed write puts that back and rejects. `edit` runs on
 * both, and again on a retry, so it must be pure.
 */
export async function editAppRules(edit: (rules: AppRules) => AppRules): Promise<void> {
  store.set(edit(store.get()));
  pending += 1;
  try {
    const written = await shellStore.update((state) => {
      // A shape a newer build wrote is left alone: this build would overwrite it with its own.
      if (state.appRules !== undefined && !Array.isArray(state.appRules)) throw new Error(APP_RULES_UNREADABLE);
      const before = readRules(state);
      return toSave(before, edit(before), state);
    });
    stored = readRules(written);
  } catch (error) {
    console.error("[LumaSync] saving the lights of the apps failed:", error);
    throw error;
  } finally {
    pending -= 1;
    if (pending === 0) store.set(stored);
  }
}

/** Test-only: back to an empty list that follows nothing. */
export function __resetAppRulesForTests(): void {
  stopFollowingSaves?.();
  stopFollowingSaves = null;
  pending = 0;
  stored = NONE;
  store.set(NONE);
}

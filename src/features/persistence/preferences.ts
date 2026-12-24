/**
 * View preferences kept in `ShellState` — and `lastLitKind`, which Rust writes and the windows only
 * read: one store for all of them, read once per window and kept in step with every window's
 * writes, so a change applies everywhere with no restart. Adding one is a row in `PREFERENCES`.
 *
 * Each is a flat top-level key: a save replaces a top-level key whole, so two windows writing
 * different parts of one nested object would overwrite each other. Absent or unrecognised reads
 * as the row's default, which is why none of them is in `DEFAULT_SHELL_STATE`.
 */

import { useEffect } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { APP_VERSION } from "@/shared/constants/app";
import {
  resolveAwayLights,
  resolveCloseAction,
  resolveHideStripOffNotice,
  resolveLaunchLights,
  resolveMotionPreference,
  resolveNotificationsPreference,
  resolveRoomAmbient,
  resolveRoomMapScreenUnit,
  resolveRoomMapSnapToObjects,
  resolveUiZoom,
  resolveUpdateChannel,
  type ShellState,
} from "@/shared/contracts/shell";
import { DEFAULT_LIGHTING_SMOOTHING_PRESET, type LightingSmoothingPreset } from "@/shared/contracts/lighting";
import { resolveLitModeKind } from "@/shared/contracts/mode";
import { createStore, useStoreSelector } from "@/shared/lib/store";

function resolveSmoothingPreset(stored: unknown): LightingSmoothingPreset {
  return stored === "subtle" || stored === "moderate" || stored === "intense"
    ? stored
    : DEFAULT_LIGHTING_SMOOTHING_PRESET;
}

const PREFERENCES = {
  showNerdStats: (stored: unknown): boolean => stored === true,
  motion: resolveMotionPreference,
  updateChannel: (stored: unknown) => resolveUpdateChannel(stored, APP_VERSION),
  uiZoom: resolveUiZoom,
  closeAction: resolveCloseAction,
  notifications: resolveNotificationsPreference,
  launchLights: resolveLaunchLights,
  awayLights: resolveAwayLights,
  lightingIntensityPreset: resolveSmoothingPreset,
  roomMapAmbient: resolveRoomAmbient,
  roomMapScreenUnit: resolveRoomMapScreenUnit,
  roomMapSnapToObjects: resolveRoomMapSnapToObjects,
  hideStripOffNotice: resolveHideStripOffNotice,
  // Read only: Rust writes it with every lit choice.
  lastLitKind: resolveLitModeKind,
} satisfies { [K in keyof ShellState]?: (stored: unknown) => NonNullable<ShellState[K]> };

export type PreferenceKey = keyof typeof PREFERENCES;

/**
 * Rust reads these off disk to decide something (the update feed, the webview zoom, what the close
 * button does, notifications, the launch restore, the lights while away, Ambilight's smoothing). A failed save reverts them: showing a choice
 * Rust never saw would say one thing while the app did another.
 */
const READ_BY_RUST: ReadonlySet<PreferenceKey> = new Set<PreferenceKey>([
  "updateChannel",
  "uiZoom",
  "closeAction",
  "notifications",
  "launchLights",
  "awayLights",
  "lightingIntensityPreset",
]);
export type PreferenceValue<K extends PreferenceKey> = ReturnType<(typeof PREFERENCES)[K]>;
type Preferences = { [K in PreferenceKey]: PreferenceValue<K> };

const KEYS = Object.keys(PREFERENCES) as PreferenceKey[];
const hasOwn = (state: Partial<ShellState>, key: PreferenceKey) => Object.prototype.hasOwnProperty.call(state, key);

function resolve<K extends PreferenceKey>(key: K, stored: unknown): PreferenceValue<K> {
  return PREFERENCES[key](stored) as PreferenceValue<K>;
}

function defaults(): Preferences {
  return Object.fromEntries(KEYS.map((key) => [key, resolve(key, undefined)])) as Preferences;
}

const store = createStore<Preferences>(defaults());

let hydrated = false;
/** A choice made before the persisted value arrived wins over it, per key. */
const chosenBeforeLoad = new Set<PreferenceKey>();
/** What is on disk, as far as this window has heard: where a failed save goes back to. */
const stored: Partial<Preferences> = {};
/** The last choice made per key, so a save that fails late does not undo a newer one. */
const lastChoice = new Map<PreferenceKey, symbol>();
let stopFollowingSaves: (() => void) | null = null;

function noteStored(state: Partial<ShellState>, skip: (key: PreferenceKey) => boolean): void {
  for (const key of KEYS) {
    if (!skip(key) && hasOwn(state, key)) (stored as Record<PreferenceKey, unknown>)[key] = resolve(key, state[key]);
  }
}

function merge(state: Partial<ShellState>, skip: ReadonlySet<PreferenceKey>): void {
  const next = { ...store.get() };
  let changed = false;
  for (const key of KEYS) {
    if (skip.has(key) || !hasOwn(state, key)) continue;
    const value = resolve(key, state[key]);
    if (!Object.is(next[key], value)) {
      (next as Record<PreferenceKey, unknown>)[key] = value;
      changed = true;
    }
  }
  if (changed) store.set(next);
}

/**
 * Starts following the persisted preferences. `loaded` is a state this window already read at
 * boot, so no second read is made for it.
 */
export function hydratePreferences(loaded?: Partial<ShellState>): void {
  if (hydrated) return;
  hydrated = true;

  // Another window's write, or this one's own echo; a removed key arrives as its own `undefined`.
  stopFollowingSaves = shellStore.onSaved((saved) => {
    noteStored(saved, () => false);
    merge(saved, new Set());
  });

  const apply = (state: Partial<ShellState>) => {
    const complete = { ...defaults(), ...state };
    // A save heard before the read answered is the newer of the two.
    noteStored(complete, (key) => key in stored);
    merge(complete, chosenBeforeLoad);
  };
  if (loaded) {
    apply(loaded);
    return;
  }
  shellStore
    .load()
    .then(apply)
    .catch((err: unknown) => {
      console.error("[LumaSync] loading preferences failed:", err);
    });
}

export function usePreference<K extends PreferenceKey>(key: K): PreferenceValue<K> {
  useEffect(() => {
    hydratePreferences();
  }, []);
  return useStoreSelector(store, (prefs) => prefs[key]) as PreferenceValue<K>;
}

export function getPreference<K extends PreferenceKey>(key: K): PreferenceValue<K> {
  return store.get()[key] as PreferenceValue<K>;
}

/** Calls `listener` whenever `key` changes, outside React. */
export function followPreference<K extends PreferenceKey>(key: K, listener: (value: PreferenceValue<K>) => void): () => void {
  let last = getPreference(key);
  return store.subscribe(() => {
    const value = getPreference(key);
    if (Object.is(value, last)) return;
    last = value;
    listener(value);
  });
}

/**
 * Applies at once. A view preference holds for the session even when the save fails. One Rust reads
 * off disk (`READ_BY_RUST`) reverts instead, since showing a choice that was never stored would lie;
 * the shell's "settings can't be saved" notice says some changes won't stick, which covers both.
 */
export async function setPreference<K extends PreferenceKey>(
  key: K,
  value: PreferenceValue<K>,
  { revertOnFailure = READ_BY_RUST.has(key) }: { revertOnFailure?: boolean } = {},
): Promise<void> {
  const choice = Symbol(key);
  lastChoice.set(key, choice);
  chosenBeforeLoad.add(key);
  store.set({ ...store.get(), [key]: value });
  try {
    const saved = { [key]: value } as Partial<ShellState>;
    await shellStore.save(saved);
    noteStored(saved, () => false);
  } catch (err) {
    console.error(`[LumaSync] shellStore.save(${key}) failed:`, err);
    if (!revertOnFailure || lastChoice.get(key) !== choice) return;
    // The read may still be out; the value it brings is then the one to show.
    chosenBeforeLoad.delete(key);
    store.set({ ...store.get(), [key]: stored[key] ?? resolve(key, undefined) });
  }
}

/** Shows `value` in this window without saving it: a slider's live value, saved when let go. */
export function previewPreference<K extends PreferenceKey>(key: K, value: PreferenceValue<K>): void {
  store.set({ ...store.get(), [key]: value });
}

/** Test-only: seed a value without touching the persisted state. */
export function __setPreferenceForTests<K extends PreferenceKey>(key: K, value: PreferenceValue<K>): void {
  hydrated = true;
  chosenBeforeLoad.add(key);
  (stored as Record<PreferenceKey, unknown>)[key] = value;
  store.set({ ...store.get(), [key]: value });
}

/** Test-only: back to cold, unhydrated defaults. */
export function __resetPreferencesForTests(): void {
  stopFollowingSaves?.();
  stopFollowingSaves = null;
  hydrated = false;
  chosenBeforeLoad.clear();
  lastChoice.clear();
  for (const key of KEYS) delete stored[key];
  store.set(defaults());
}

/**
 * Shell Store
 *
 * The public API for reading and writing `ShellState`: everything the app keeps between launches
 * (settings, strips, rooms, scenes, the Hue pairing, window geometry). It delegates to
 * `windowShellState`, which holds this window's write queue and reaches the Rust-owned file
 * through `shellStateApi`.
 *
 * Usage:
 *   import { shellStore } from './shellStore';
 *   const state = await shellStore.load();
 *   await shellStore.save({ lastSection: 'lights' });
 */

import {
  loadShellState,
  onShellStateSaved,
  saveShellState,
  updateShellState,
  type ShellStateSavedListener,
} from "./windowShellState";
import { getShellState } from "./shellStateApi";
import type { ShellState } from "@/shared/contracts/shell";
import { DEFAULT_SHELL_STATE } from "@/shared/contracts/shell";

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export const shellStore = {
  /**
   * Load the full persisted shell state.
   * Returns merged defaults so callers always get a complete ShellState.
   */
  async load(): Promise<ShellState> {
    return loadShellState();
  },

  /** Whether nothing has ever been saved: a new install, before its first write. */
  async isFirstLaunch(): Promise<boolean> {
    return (await getShellState()).state === null;
  },

  /**
   * Persist a partial update to shell state.
   * Merges with existing state so callers only specify changed fields.
   */
  async save(partial: Partial<ShellState>): Promise<void> {
    return saveShellState(partial);
  },

  /**
   * Derive a partial from the stored state and write it only if nothing else
   * was written meanwhile, retrying on a fresh read — see {@link updateShellState}.
   * For a nested key such as `roomMap`, where `save` would revert a field
   * another writer changed between the read and the save.
   */
  async update(update: (current: ShellState) => Partial<ShellState> | null): Promise<ShellState> {
    return updateShellState(update);
  },

  /** Fires after every successful save, in any window — see {@link onShellStateSaved}. */
  onSaved(listener: ShellStateSavedListener): () => void {
    return onShellStateSaved(listener);
  },
};

// ---------------------------------------------------------------------------
// Named re-exports for direct import convenience
// ---------------------------------------------------------------------------

export { loadShellState, onShellStateSaved, saveShellState, updateShellState };
export type { ShellStateSavedListener };
export type { ShellState };
export { DEFAULT_SHELL_STATE };

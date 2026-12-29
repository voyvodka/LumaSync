/**
 * The schedule of the lights, read with the boot read so the page opens on it, then kept in step with every
 * save. Rust runs it; the window only writes it, through `shellStore.update`, so an edit replays on the list
 * as stored.
 */

import { shellStore } from "@/features/persistence/shellStore";
import { readStoredScenes } from "@/features/scenes/model/sceneLibrary";
import type { LightScheduleSnapshot, RefusedScheduleEntry } from "@/shared/contracts/lightSchedule";
import type { ShellState } from "@/shared/contracts/shell";
import { createRevisionedStore, useRevisioned } from "@/shared/lib/revisionedStore";
import { createStore, useStoreSelector } from "@/shared/lib/store";

import type { StoredSchedule } from "../model/schedule";
import { getLightSchedule } from "../scheduleApi";
import { listenLightScheduleChanged } from "../scheduleEventsApi";

const LIGHT_SCHEDULE_UNREADABLE = "LIGHT_SCHEDULE_UNREADABLE";

const NONE: StoredSchedule = [];
const store = createStore<StoredSchedule>(NONE);
/** As last known to be stored, which a failed edit falls back to. */
let stored = NONE;
/** This window's own edits still being written; their echoes would show an older list meanwhile. */
let pending = 0;
let stopFollowingSaves: (() => void) | null = null;

const read = ({ lightSchedule }: Partial<ShellState>): StoredSchedule => (Array.isArray(lightSchedule) ? lightSchedule : NONE);

/** Starts following the stored list. `loaded` is a state this window already read at boot. */
export function hydrateSchedule(loaded: Partial<ShellState>): void {
  if (stopFollowingSaves !== null) return;
  stopFollowingSaves = shellStore.onSaved((saved) => {
    if (!("lightSchedule" in saved)) return;
    stored = read(saved);
    if (pending === 0) store.set(stored);
  });
  stored = read(loaded);
  store.set(stored);
}

export function useSchedule(): StoredSchedule {
  return useStoreSelector(store, (list) => list);
}

const namesScene = (entry: unknown) => typeof entry === "object" && entry !== null && "sceneId" in entry;

/**
 * Shown at once, then written on what is stored; a failed write puts that back and rejects. `edit` runs on
 * both, and again on a retry, so it must be pure.
 */
export async function editSchedule(edit: (list: StoredSchedule) => StoredSchedule): Promise<void> {
  store.set(edit(store.get()));
  pending += 1;
  try {
    const written = await shellStore.update((state) => {
      // A shape a newer build wrote is left alone: this build would overwrite it with its own.
      if (state.lightSchedule !== undefined && !Array.isArray(state.lightSchedule)) throw new Error(LIGHT_SCHEDULE_UNREADABLE);
      const next = edit(read(state));
      // Rust knows a scene by the saved list, which the seeded ones are not in until the first edit of it.
      const offersSeeded = state.scenes === undefined && next.some(namesScene);
      return {
        lightSchedule: next as ShellState["lightSchedule"],
        ...(offersSeeded ? { scenes: readStoredScenes(undefined) } : {}),
      };
    });
    stored = read(written);
  } catch (error) {
    console.error("[LumaSync] saving the schedule of the lights failed:", error);
    throw error;
  } finally {
    pending -= 1;
    if (pending === 0) store.set(stored);
  }
}

const ranStore = createRevisionedStore<LightScheduleSnapshot>("the schedule of the lights", {
  read: getLightSchedule,
  listen: listenLightScheduleChanged,
});

/** Why the entry did nothing, while it is the one that ran last. */
export function useEntryRefusal(id: string): RefusedScheduleEntry | null {
  return useRevisioned(ranStore, ({ snapshot }) => (snapshot?.refused?.id === id ? snapshot.refused : null));
}

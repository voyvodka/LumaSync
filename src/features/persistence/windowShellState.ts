/**
 * This window's side of the shell-state facade: reads, the write queue and the
 * saved listeners. Rust owns the file — see docs/architecture/contracts-and-state.md,
 * "Shell-state ownership".
 */

import {
  DEFAULT_SHELL_STATE,
  SHELL_STATE_SCHEMA_VERSION,
  type ShellState,
  type ShellStateChanged,
} from "@/shared/contracts/shell";
import { wellFormed } from "@/shared/lib/wholeText";
import { reportShellStateWrite } from "./writeHealth";
import {
  getShellState,
  onShellStateChanged,
  patchShellState,
  replaceShellState,
  toShellStatePatch,
} from "./shellStateApi";

/** Tags this window's writes, so it can drop the echo of its own change events. */
const WRITER_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/** A conflict means another window wrote in between; its state is re-read and
 * re-migrated, which normally settles on the second try. */
const MIGRATION_WRITE_ATTEMPTS = 3;

/** Every build up to schema 6 puts this default back on each save and `6 → 7` deletes it, so in a
 * file at the current version it says that an older build has saved since. */
const OLDER_BUILD_MARK = "startupEnabled";

/** A stored snapshot as the app reads it: defaults filled in, then migrated. The steps load only
 *  for a snapshot that needs them, so every window's entry does not carry them. */
async function readSnapshot(saved: Partial<ShellState>): Promise<ShellState> {
  // `schemaVersion` defaults to `1`, NOT the latest — an absent version is a
  // legacy snapshot the shim below still has to upgrade.
  const merged: ShellState = {
    ...DEFAULT_SHELL_STATE,
    ...saved,
    schemaVersion: saved.schemaVersion ?? 1,
  };

  // A damaged record is dropped and a failing step skipped inside `migrateShellState`. Caught
  // for the rest, the import included: the unmigrated shape boots and the next launch retries.
  const olderBuildSaved = merged.schemaVersion === SHELL_STATE_SCHEMA_VERSION && OLDER_BUILD_MARK in merged;
  if (merged.schemaVersion >= SHELL_STATE_SCHEMA_VERSION && !olderBuildSaved) return merged;
  try {
    const { adoptOlderBuildWrites, migrateShellState } = await import("./migrations");
    return olderBuildSaved ? adoptOlderBuildWrites(merged) : migrateShellState(merged);
  } catch (error) {
    console.warn(
      "[LumaSync] migration: schemaVersion upgrade failed; keeping legacy shape until next launch",
      error,
    );
    return merged;
  }
}

/**
 * One read shared by the loads that start while it is in flight: at launch every screen reads the
 * state for itself, and each read is a round trip and a migration pass. A write ends the sharing:
 * this window's when it is issued and again when it lands, another writer's when this window hears
 * of it. So a load asked for after either never gets an answer read before it. Each caller gets its
 * own copy, so one mutating what it was handed cannot change another's.
 */
let sharedRead: Promise<ShellState> | null = null;
let sharedReadEpoch = 0;
let writeEpoch = 0;

export function loadShellState(): Promise<ShellState> {
  if (sharedRead === null || sharedReadEpoch !== writeEpoch) {
    const read = readShellState().finally(() => {
      if (sharedRead === read) sharedRead = null;
    });
    sharedRead = read;
    sharedReadEpoch = writeEpoch;
  }
  return sharedRead.then((state) => structuredClone(state));
}

async function readShellState(): Promise<ShellState> {
  for (let attempt = 1; ; attempt++) {
    const { state: saved, revision } = await getShellState();
    if (!saved) return { ...DEFAULT_SHELL_STATE };

    const migrated = await readSnapshot(saved);

    if (
      saved.schemaVersion !== undefined &&
      migrated.schemaVersion === saved.schemaVersion &&
      OLDER_BUILD_MARK in migrated === OLDER_BUILD_MARK in saved
    ) {
      return migrated;
    }

    // Persist the migrated shape back so subsequent reads skip this branch —
    // but only over the state it was derived from, never over a newer write.
    try {
      const result = await replaceShellState({
        state: migrated,
        expectedRevision: revision,
        writerId: WRITER_ID,
      });
      if (result.applied) return migrated;
    } catch (error) {
      // Not fatal: a window over the real screen has no grant for the write-back, and the migrated
      // shape is correct in memory either way. The next load retries.
      console.warn(
        "[LumaSync] migration: write-back failed; using the migrated shape unsaved",
        error,
      );
      return migrated;
    }

    if (attempt >= MIGRATION_WRITE_ATTEMPTS) {
      console.warn(
        `[LumaSync] migration: write-back lost ${attempt} races to other writes; using the migrated shape unsaved`,
      );
      return migrated;
    }
  }
}

/** Tail of the serialised write chain — see {@link saveShellState}. */
let shellWriteQueue: Promise<void> = Promise.resolve();

export type ShellStateSavedListener = (saved: Partial<ShellState>) => void;

const shellStateSavedListeners = new Set<ShellStateSavedListener>();

/** Settles once this window listens for other windows' writes. */
let changeSubscription: Promise<void> | null = null;

function subscribeToOtherWindowsWrites(): void {
  if (changeSubscription !== null) return;
  changeSubscription = onShellStateChanged((changed) => {
    // This window's own writes were delivered when they resolved.
    if (changed.writerId === WRITER_ID) return;
    reportShellStateWrite(true);
    notifyShellStateSaved(toSavedPartial(changed));
  }).then(
    () => undefined,
    (error: unknown) => {
      console.error(
        "[LumaSync] shell-state change subscription failed; other windows' saves will not reach this window's listeners:",
        error,
      );
    },
  );
}

/** The partial a listener would have been handed in the writing window: a
 * removed key reads as `undefined`, which is how it was written. */
function toSavedPartial(changed: ShellStateChanged): Partial<ShellState> {
  const saved: Record<string, unknown> = { ...changed.set };
  for (const key of changed.remove) saved[key] = undefined;
  return saved as Partial<ShellState>;
}

/** Called with each partial once it is on disk: this window's writes as soon as
 * they resolve, every other window's through the change event. Returns the
 * unsubscribe. */
export function onShellStateSaved(listener: ShellStateSavedListener): () => void {
  subscribeToOtherWindowsWrites();
  shellStateSavedListeners.add(listener);
  return () => {
    shellStateSavedListeners.delete(listener);
  };
}

function notifyShellStateSaved(saved: Partial<ShellState>): void {
  // Before the listeners: one that loads must not join a read begun before this write landed.
  writeEpoch += 1;
  for (const listener of shellStateSavedListeners) {
    try {
      listener(saved);
    } catch (error) {
      // A listener's fault must not read as a failed write to the caller.
      console.error("[LumaSync] shell-state saved listener failed:", error);
    }
  }
}

/** Persist a partial update. Rust merges it under its one lock, so writers in
 * different windows cannot revert each other; the queue only keeps this
 * window's writes in the order they were issued, since two invokes in flight
 * are not ordered with each other. An `undefined` value deletes the key.
 *
 * Here and in `updateShellState` a text loses any half of a character: Rust refuses the whole write for one, and the
 * writer that keeps it would be refused ever after. */
export async function saveShellState(partial: Partial<ShellState>): Promise<void> {
  const state = wellFormed(partial);
  writeEpoch += 1;
  const write = shellWriteQueue.then(async () => {
    try {
      await patchShellState(toShellStatePatch(state, WRITER_ID));
    } catch (error) {
      reportShellStateWrite(false);
      throw error;
    }
    reportShellStateWrite(true);
    notifyShellStateSaved(state);
  });

  // The queue continues past a rejection; the caller still sees it via `write`.
  // Without this a single failed write would wedge every later one forever.
  shellWriteQueue = write.catch(() => {});

  return write;
}

/** A conflict means another write landed between the read and the swap. */
const UPDATE_WRITE_ATTEMPTS = 5;

/**
 * Read-modify-write of keys whose value is derived from what is stored — a
 * nested object such as `roomMap`, where a patch of the whole key would revert
 * a field another writer (another window, or Rust) changed in between. `update`
 * returns the partial to apply, or `null` to write nothing; it is re-run on a
 * fresh read after a conflict, so it must be pure. Resolves with the state the
 * update was applied to, as written. Main window only: a window over the
 * real screen has no grant for `replace_shell_state`.
 */
export async function updateShellState(
  update: (current: ShellState) => Partial<ShellState> | null,
): Promise<ShellState> {
  writeEpoch += 1;
  const write = shellWriteQueue.then(async () => {
    for (let attempt = 1; ; attempt++) {
      const { state: saved, revision } = await getShellState();
      const current = saved ? await readSnapshot(saved) : { ...DEFAULT_SHELL_STATE };
      const partial = wellFormed(update(current));
      if (!partial) return current;

      const next: ShellState = { ...current, ...partial };
      let result: Awaited<ReturnType<typeof replaceShellState>>;
      try {
        result = await replaceShellState({ state: next, expectedRevision: revision, writerId: WRITER_ID });
      } catch (error) {
        reportShellStateWrite(false);
        throw error;
      }
      if (result.applied) {
        reportShellStateWrite(true);
        notifyShellStateSaved(partial);
        return next;
      }
      if (attempt >= UPDATE_WRITE_ATTEMPTS) {
        throw new Error(`shell-state update lost ${attempt} races to other writes`);
      }
    }
  });

  shellWriteQueue = write.then(
    () => undefined,
    () => undefined,
  );

  return write;
}

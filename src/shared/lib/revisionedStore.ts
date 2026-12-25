import { useEffect } from "react";

import { createStore, useStoreSelector, type Store } from "./store";

export interface Revisioned {
  /** Strictly increasing on Rust's side. */
  revision: number;
}

export interface Held<T> {
  /** `null` until the first answer: before it, nothing is known. */
  snapshot: T | null;
  /** The first read failed, so what waits for an answer goes on without one. */
  unread?: true;
}

export interface RevisionedDeps<T> {
  read: () => Promise<T>;
  listen: (handler: (snapshot: T) => void) => Promise<() => void>;
}

export interface RevisionedStore<T> {
  store: Store<Held<T>>;
  /** Takes `snapshot` when it is newer than what is held; `false` when it was dropped. */
  ingest: (snapshot: T) => boolean;
  /** Reads it again. After a command that changed it, so a reader never guesses. */
  refresh: () => Promise<T | null>;
  /** Starts following Rust; the returned function stops it. Counted, so several holders share one listener. */
  start: () => () => void;
}

/**
 * Something Rust owns and numbers, as this window holds it. Events are sent outside the lock they were
 * made under and can arrive out of order, so a snapshot that is not newer than the one held is dropped.
 * The listener is registered before the first read: a change landing between the two is then either in
 * the read or in an event after it, never lost.
 */
export function createRevisionedStore<T extends Revisioned>(name: string, deps: RevisionedDeps<T>): RevisionedStore<T> {
  const store = createStore<Held<T>>({ snapshot: null });
  let holders = 0;
  let unlisten: Promise<(() => void) | null> | null = null;

  const ingest = (snapshot: T): boolean => {
    const { snapshot: held } = store.get();
    if (held !== null && snapshot.revision <= held.revision) return false;
    store.set({ snapshot });
    return true;
  };

  const refresh = async (): Promise<T | null> => {
    try {
      ingest(await deps.read());
    } catch (error) {
      console.error(`[LumaSync] reading ${name} failed:`, error);
      if (store.get().snapshot === null) store.set({ snapshot: null, unread: true });
    }
    return store.get().snapshot;
  };

  const start = () => {
    holders += 1;
    if (holders === 1) {
      unlisten = deps
        .listen((snapshot) => {
          ingest(snapshot);
        })
        .catch((error: unknown) => {
          console.error(`[LumaSync] listening for changes of ${name} failed:`, error);
          return null;
        });
      void unlisten.then(() => refresh());
    }
    let stopped = false;
    return () => {
      if (stopped) return;
      stopped = true;
      holders -= 1;
      if (holders === 0 && unlisten !== null) {
        const pending = unlisten;
        unlisten = null;
        void pending.then((stop) => stop?.());
      }
    };
  };

  return { store, ingest, refresh, start };
}

/** A slice of what is held; mounting it keeps the store following Rust. */
export function useRevisioned<T, S>(
  held: RevisionedStore<T>,
  selector: (state: Held<T>) => S,
  isEqual?: (a: S, b: S) => boolean,
): S {
  useEffect(() => held.start(), [held]);
  return useStoreSelector(held.store, selector, isEqual);
}

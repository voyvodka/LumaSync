/**
 * Whether the last shell-state write this window asked for failed. A setting that could
 * not be saved used to fail in a console line only: a toggle snapped back or,
 * for the language, looked saved and reverted on the next launch. The shell
 * turns this latch into one notice; the next write that lands clears it, also
 * one of Rust's or another window's: it is the same file.
 */

import { createStore, useStoreSelector } from "@/shared/lib/store";

interface WriteHealth {
  isFailing: boolean;
  /** The settings file was not read at the launch: it takes no write until the next one. */
  isUnread: boolean;
}

const HEALTHY: WriteHealth = { isFailing: false, isUnread: false };

const store = createStore(HEALTHY);

const selectFailing = (health: WriteHealth) => health.isFailing;
const selectUnread = (health: WriteHealth) => health.isUnread;

export function reportShellStateWrite(ok: boolean): void {
  store.set(ok ? HEALTHY : { ...store.get(), isFailing: true });
}

export function reportShellStateUnread(): void {
  if (!store.get().isUnread) store.set({ ...store.get(), isUnread: true });
}

export function isShellStateWriteFailing(): boolean {
  return store.get().isFailing;
}

export function useShellStateWriteFailing(): boolean {
  return useStoreSelector(store, selectFailing);
}

export function useShellStateUnread(): boolean {
  return useStoreSelector(store, selectUnread);
}

/** Test-only: back to a healthy latch. */
export function __resetShellStateWriteHealthForTests(): void {
  store.set(HEALTHY);
}

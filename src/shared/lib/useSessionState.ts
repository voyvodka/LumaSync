import { useCallback, useState, useSyncExternalStore } from "react";

/** Lives as long as the webview: a restart starts clean, which is the point. */
const memory = new Map<string, unknown>();
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/**
 * `useState` that a remount picks up where it left off — a page of a section the user switched away
 * from and back to. Nothing is saved to disk.
 */
export function useSessionState<T>(key: string, initial: T | (() => T)): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    if (memory.has(key)) return memory.get(key) as T;
    return typeof initial === "function" ? (initial as () => T)() : initial;
  });
  const set = useCallback(
    (next: T) => {
      memory.set(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, set];
}

/** The same for a value that two pages show at once. Never set while rendering: the other page renders too. */
export function useSharedSessionState<T>(key: string, initial: T): [T, (next: T) => void] {
  const value = useSyncExternalStore(subscribe, () => (memory.has(key) ? (memory.get(key) as T) : initial));
  const set = useCallback(
    (next: T) => {
      memory.set(key, next);
      for (const listener of listeners) listener();
    },
    [key],
  );
  return [value, set];
}

/** Test-only. */
export function __resetSessionStateForTests(): void {
  memory.clear();
}

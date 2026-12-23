import { useCallback, useMemo, useSyncExternalStore } from "react";

const RECENT_KEY = "lm-recent-colors";
const RECENT_MAX = 8;

const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The stored text itself, so a snapshot compares equal until something is written. */
function readRaw(): string | null {
  try {
    return window.localStorage.getItem(RECENT_KEY);
  } catch (e) {
    console.error("[LumaSync] recent colours load failed", e);
    return null;
  }
}

function parseRecent(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((v): v is string => typeof v === "string" && /^#[0-9a-fA-F]{6}$/.test(v))
      .slice(0, RECENT_MAX);
  } catch (e) {
    console.error("[LumaSync] recent colours load failed", e);
    return [];
  }
}

/** The last colours picked, newest first, shared by the picker and a hex field standing apart from it. */
export function useRecentColors(): [recent: string[], remember: (hex: string) => void] {
  const raw = useSyncExternalStore(subscribe, readRaw);
  const recent = useMemo(() => parseRecent(raw), [raw]);
  const remember = useCallback((hex: string) => {
    const normalised = hex.toLowerCase();
    const others = parseRecent(readRaw()).filter((c) => c.toLowerCase() !== normalised);
    try {
      window.localStorage.setItem(RECENT_KEY, JSON.stringify([normalised, ...others].slice(0, RECENT_MAX)));
    } catch (e) {
      console.error("[LumaSync] recent colours save failed", e);
    }
    for (const listener of listeners) listener();
  }, []);
  return [recent, remember];
}

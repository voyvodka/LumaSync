import { useSyncExternalStore } from "react";

const QUERY = "(forced-colors: active)";

function follow(tell: () => void): () => void {
  const query = window.matchMedia?.(QUERY);
  query?.addEventListener?.("change", tell);
  return () => query?.removeEventListener?.("change", tell);
}

/** The system draws the page in its own few colours, as Windows' high contrast themes do. */
export function useForcedColors(): boolean {
  return useSyncExternalStore(follow, () => window.matchMedia?.(QUERY).matches === true);
}

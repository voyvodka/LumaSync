import { useCallback, useSyncExternalStore } from "react";

export function useMediaQuery(query: string): boolean {
  const follow = useCallback(
    (tell: () => void) => {
      const list = window.matchMedia?.(query);
      list?.addEventListener?.("change", tell);
      return () => list?.removeEventListener?.("change", tell);
    },
    [query],
  );
  return useSyncExternalStore(follow, () => window.matchMedia?.(query).matches === true);
}

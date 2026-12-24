import { useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import type { TvAnchorPlacement } from "@/shared/contracts/roomMap";

/** The room map's TV anchor, for room-aware Hue. Chosen on another page, so a return here reads it again. */
export function useTvAnchor(): TvAnchorPlacement | null {
  const [tvAnchor, setTvAnchor] = useState<TvAnchorPlacement | null>(null);
  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then((state) => {
        if (!cancelled) setTvAnchor(state.roomMap?.tvAnchor ?? null);
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading the TV's place for Lights failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return tvAnchor;
}

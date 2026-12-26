import { useEffect, useState } from "react";

import type { LatencyResult } from "@/shared/contracts/onScreen";

import { listenDelay } from "../onScreenEventsApi";

/** The newest result of the flashes, `null` before the first. */
export function useDelay(): LatencyResult | null {
  const [result, setResult] = useState<LatencyResult | null>(null);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listenDelay((next) => {
      if (alive) setResult(next);
    })
      .then((fn) => {
        if (alive) unlisten = fn;
        else fn();
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] the delay's listener failed:", error);
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  return result;
}

import { useCallback, useState } from "react";

import { flashStrip, type FlashOutcome } from "@/features/device/state/stripFlash";
import type { LightId } from "@/shared/contracts/lights";

export interface StripBlink {
  busyId: string | null;
  failure: { id: string; outcome: Exclude<FlashOutcome, "lit"> } | null;
  /** `id` is the room's: a strip's drawing, or the screen it lights. `light` is the saved strip it is. */
  blink: (id: string, light: LightId | null) => Promise<void>;
}

export function useStripBlink(): StripBlink {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [failure, setFailure] = useState<StripBlink["failure"]>(null);
  const blink = useCallback(async (id: string, light: LightId | null) => {
    setFailure(null);
    setBusyId(id);
    const outcome = light === null ? "failed" : await flashStrip(light);
    if (outcome !== "lit") setFailure({ id, outcome });
    setBusyId(null);
  }, []);
  return { busyId, failure, blink };
}

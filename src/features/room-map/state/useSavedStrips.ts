import { useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { stripsOf } from "@/features/strips/model/stripSelectors";
import { parseCommandError } from "@/shared/contracts/status";
import type { LedStrip } from "@/shared/contracts/strips";

const NONE: readonly LedStrip[] = [];

/** The saved strips, kept in step with every window's saves; null until they are read. The same array
 *  while nothing in it changed, since the 3D room is built again for a new one. */
export function useSavedStrips(): readonly LedStrip[] | null {
  const [strips, setStrips] = useState<readonly LedStrip[] | null>(null);
  useEffect(() => {
    let stopped = false;
    let heard = false;
    const take = (next: readonly LedStrip[]) => setStrips((now) => (now && JSON.stringify(now) === JSON.stringify(next) ? now : next));
    const stop = shellStore.onSaved((saved) => {
      if (!("ledStrips" in saved)) return;
      heard = true;
      take(stripsOf(saved));
    });
    shellStore.load().then(
      (state) => {
        if (!stopped && !heard) take(stripsOf(state));
      },
      (error: unknown) => {
        if (stopped) return;
        // The room is drawn all the same, its backlight without a shape.
        console.warn(`[LumaSync] Room map strips not read: ${parseCommandError(error).message}`);
        take(NONE);
      },
    );
    return () => {
      stopped = true;
      stop();
    };
  }, []);
  return strips;
}

import { useCallback } from "react";

import { useExpiringNotice } from "@/shared/lib/useExpiringNotice";

import { isHueSolidColorUnapplied, type HueSolidColorStatusCode } from "../model/hueSolidColorStatus";

const HUE_COLOR_NOTICE_MS = 5_000;

export interface HueSolidColorNotice {
  /** Set when a Solid colour was accepted by the runtime but never reached the bridge. */
  notice: HueSolidColorStatusCode | null;
  report: (code: string) => void;
}

/** Sole writer of the Hue "colour not applied" toast. */
export function useHueSolidColorNotice(): HueSolidColorNotice {
  const { notice, report: raise, clear } = useExpiringNotice<HueSolidColorStatusCode>(HUE_COLOR_NOTICE_MS);

  // Surfaces the one outcome the user cannot otherwise see: the picker moved,
  // the bulbs did not. A stream still coming up stays silent: it is sent the colour.
  const report = useCallback(
    (code: string) => {
      if (!isHueSolidColorUnapplied(code)) {
        clear();
        return;
      }
      console.warn(`[LumaSync] Hue solid color not applied: ${code}`);
      raise(code as HueSolidColorStatusCode);
    },
    [raise, clear],
  );

  return { notice, report };
}

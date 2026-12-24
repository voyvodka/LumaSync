import { useEffect, useState } from "react";

import { useStableCallback } from "@/shared/lib/useStableCallback";

import { createUpdateCheckScheduler } from "./updateCheckSchedule";
import type { BackgroundCheckOutcome } from "./useAutoUpdater";

/**
 * The launch check, then one a day while the app runs, with quicker retries
 * after a failure. A found update waits in the status bar, never over the window.
 */
export function useBackgroundUpdateChecks(check: () => Promise<BackgroundCheckOutcome>): void {
  const stableCheck = useStableCallback(check);
  const [scheduler] = useState(() => createUpdateCheckScheduler(stableCheck));
  useEffect(() => {
    scheduler.start();
    return scheduler.stop;
  }, [scheduler]);
}

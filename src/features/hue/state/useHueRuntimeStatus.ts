import type { HueRuntimeStatusReadFailure, HueRuntimeStatusView } from "../model/onboardingStatusCodes";
import { sameJson, selectHueReadFailure, selectHueRuntimeStatus, useHueHealth } from "./useHueHealth";

export interface UseHueRuntimeStatusResult {
  /** The last status the backend reported; kept through a failed read. */
  runtimeStatus: HueRuntimeStatusView | null;
  /** Set while the latest read rejected, so `runtimeStatus` may be stale. */
  runtimeStatusReadFailure: HueRuntimeStatusReadFailure | null;
}

/**
 * The Devices view's runtime status, read from the health monitor's snapshot.
 * Rust publishes every state change of the runtime, whichever surface caused
 * it, so there is no loop to wake.
 */
export function useHueRuntimeStatus(): UseHueRuntimeStatusResult {
  const runtimeStatus = useHueHealth(selectHueRuntimeStatus, sameJson);
  const runtimeStatusReadFailure = useHueHealth(selectHueReadFailure);
  return { runtimeStatus, runtimeStatusReadFailure };
}

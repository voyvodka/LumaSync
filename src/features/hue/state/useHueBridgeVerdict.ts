import { useEffect } from "react";

import type { HueBridgeVerdict } from "@/shared/contracts/hueHealth";

import { getHueHealthState } from "./hueHealthStore";
import { sameJson, selectHueBridgeHealth, useHueHealth } from "./useHueHealth";

/** Hands over what each finished probe of the saved bridge found. The probe is the health monitor's
 *  (`commands/hue/health.rs`); the page asks nothing of its own to hear it. */
export function useHueBridgeVerdict(onVerdict: (verdict: HueBridgeVerdict) => void): void {
  const bridge = useHueHealth(selectHueBridgeHealth, sameJson);

  useEffect(() => {
    if (!bridge?.verdict || bridge.probing) return;
    // A live stream stops the probe, so the verdict beside it is from before the stream.
    if (getHueHealthState().snapshot?.stream.active) return;
    onVerdict(bridge.verdict);
  }, [bridge, onVerdict]);
}

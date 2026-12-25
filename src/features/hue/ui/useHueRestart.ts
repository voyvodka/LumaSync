import { useCallback, useEffect, useState } from "react";

import type { HueBridgeCardState } from "@/features/hue/model/hueBridgeCardState";
import { LIGHT_VIEW, type LightView } from "@/features/lights/model/lightState";
import { useHeldFlag } from "@/shared/lib/useHeldFlag";

export interface HueRestart {
  /** The state to show: while a try runs the one whose button was pressed. */
  state: HueBridgeCardState | null;
  isRestarting: boolean;
  /** The request itself failed. */
  failed: boolean;
  restart: () => void;
}

/**
 * Start again and Reconnect. The answer comes before the try is over and the light's word says how it goes,
 * so the press lasts until both are done. The runtime passes through Idle on its way: the row keeps the state
 * whose button was pressed, or the button would leave under the pointer.
 */
export function useHueRestart(
  derived: HueBridgeCardState | null,
  light: LightView | null,
  tryAgain: () => Promise<void>,
  refreshRuntimeStatus: () => Promise<void>,
): HueRestart {
  const [from, setFrom] = useState<HueBridgeCardState | null>(null);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState(false);
  const pressed = from !== null;
  const isRestarting = useHeldFlag(asking || (pressed && light?.word === LIGHT_VIEW.connecting.word));

  const restart = useCallback(() => {
    setFailed(false);
    setFrom(derived);
    setAsking(true);
    tryAgain()
      .catch((error: unknown) => {
        console.error("[LumaSync] Hue restart from the Devices page failed:", error);
        setFailed(true);
      })
      .finally(() => setAsking(false));
  }, [derived, tryAgain]);

  // The row must not go back to the state it left while the event is on its way.
  useEffect(() => {
    if (!pressed || isRestarting) return;
    let left = false;
    void refreshRuntimeStatus().finally(() => {
      if (!left) setFrom(null);
    });
    return () => {
      left = true;
    };
  }, [pressed, isRestarting, refreshRuntimeStatus]);

  const over = from === null || from === "streaming" || derived === "streaming";
  return { state: over ? derived : from, isRestarting, failed, restart };
}

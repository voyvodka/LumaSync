import { useCallback, useEffect, useRef, useState } from "react";

import { giveKey, stopWaitingForKey } from "@/features/lights/state/lightCommands";
import { LIGHT_REASON, PAIR_LIGHT_STATUS, type LightId, type PairLightStatusCode } from "@/shared/contracts/lights";
import { parseCommandError } from "@/shared/contracts/status";

export interface LightPairing {
  /** Somebody is waited for at the light. */
  isWaiting: boolean;
  /** What it came to; `null` while it waits. */
  code: PairLightStatusCode | (string & {}) | null;
  /** Its app lets us in, and no button on it. */
  isByApp: boolean;
  again: () => void;
}

/** Waits at a light for its button, for as long as the page that asks is there: a minute, which Rust counts. */
export function useLightPairing(of: { foundId: string } | { id: LightId }, onPaired: () => void): LightPairing {
  const [code, setCode] = useState<LightPairing["code"]>(null);
  const [isByApp, setIsByApp] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const paired = useRef(onPaired);
  paired.current = onPaired;
  const target = useRef(of);
  target.current = of;
  const key = "id" in of ? `light:${of.id}` : of.foundId;
  // biome-ignore lint/correctness/useExhaustiveDependencies: another light, or another try, is another wait
  useEffect(() => {
    let isOver = false;
    let isLeft = false;
    setCode(null);
    giveKey(target.current).then(
      ({ code: came, details }) => {
        isOver = true;
        if (isLeft) return;
        setCode(came);
        setIsByApp(details === LIGHT_REASON.ALLOW_LOCAL_CONTROL);
        if (came === PAIR_LIGHT_STATUS.PAIRED) paired.current();
      },
      (error: unknown) => {
        isOver = true;
        console.error("[LumaSync] waiting for the light's button failed:", error);
        const parsed = parseCommandError(error);
        if (!isLeft) setCode(parsed.code ?? parsed.message);
      },
    );
    return () => {
      isLeft = true;
      if (!isOver) void stopWaitingForKey().catch((error: unknown) => console.error("[LumaSync] ending the wait for a button failed:", error));
    };
  }, [key, attempt]);
  return { isWaiting: code === null, code, isByApp, again: useCallback(() => setAttempt((count) => count + 1), []) };
}

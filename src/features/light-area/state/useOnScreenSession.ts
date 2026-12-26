import { useEffect, useState } from "react";

import type { OnScreenSession } from "@/shared/contracts/onScreen";

import { getOnScreen } from "../onScreenApi";
import { listenOnScreen } from "../onScreenEventsApi";

/**
 * The session as Rust holds it. The listener goes up before the read, so a change between the two is not missed; an
 * event that lands first is not overwritten by the older read. `null` until the first answer, and after a read that
 * failed.
 */
export function useOnScreenSession(): OnScreenSession | null {
  const [session, setSession] = useState<OnScreenSession | null>(null);

  useEffect(() => {
    let alive = true;
    let heard = false;
    let unlisten: (() => void) | null = null;
    const read = () =>
      getOnScreen().then((answer) => {
        if (alive && !heard && answer !== null) setSession(answer);
      });
    void listenOnScreen((next) => {
      heard = true;
      if (alive) setSession(next);
    })
      .then((fn) => {
        if (!alive) {
          fn();
          return;
        }
        unlisten = fn;
        return read();
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] the listener of what is set on the screen failed:", error);
        return read();
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  return session;
}

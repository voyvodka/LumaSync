import { useEffect, useEffectEvent, useRef } from "react";

import type { LightId } from "@/shared/contracts/lights";
import type { FoundStrip } from "@/shared/contracts/onScreen";
import { useStoreSelector } from "@/shared/lib/store";

import { onScreenStore } from "./onScreenStore";

/** What the setup of this strip on the screen came to, once, for the page that opened it: one from before the page is not
 *  brought back. */
export function useFoundOnScreen(stripId: LightId | undefined, onFound: (found: FoundStrip) => void): void {
  const session = useStoreSelector(onScreenStore, (copy) => copy.session);
  const isUnderWay = useRef(false);
  const take = useEffectEvent(onFound);
  useEffect(() => {
    if (session.state === "open") {
      isUnderWay.current = session.show === "strip" && session.stripId === (stripId ?? null);
      return;
    }
    if (isUnderWay.current && session.found) take(session.found);
    isUnderWay.current = false;
  }, [session, stripId]);
}

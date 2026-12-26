import { useCallback, useEffect } from "react";

import { useWindowVisible } from "@/features/shell/windowVisibility";
import { LIGHT_SEARCH_STATE, type LightSearchState } from "@/shared/contracts/lights";

import { endLightSearch, searchLights } from "./lightCommands";
import { useLightSearchState } from "./lightsStore";

/** Rust ends a search by itself 30 s after it was last asked for. */
const ASK_EVERY_MS = 20_000;

const logged = (what: string, command: Promise<void>) =>
  command.catch((error: unknown) => console.error(`[LumaSync] ${what} failed:`, error));

export interface LightSearch {
  state: LightSearchState;
  /** Asks once more, after a search that failed. */
  again: () => void;
}

/** Looks for lights on the network while `active` and on screen: in the tray the page stays mounted. What it finds
 *  is in the list, `useFoundLights`. */
export function useLightSearch(active: boolean): LightSearch {
  const state = useLightSearchState() ?? LIGHT_SEARCH_STATE.IDLE;
  const again = useCallback(() => void logged("looking for lights on the network", searchLights()), []);
  const looking = useWindowVisible() && active;
  useEffect(() => {
    if (!looking) return;
    again();
    const timer = setInterval(again, ASK_EVERY_MS);
    return () => {
      clearInterval(timer);
      void logged("ending the search for lights", endLightSearch());
    };
  }, [looking, again]);
  return { state, again };
}

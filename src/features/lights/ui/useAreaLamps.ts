import { useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { hueChannelsForArea } from "@/shared/contracts/roomMap";
import { huePaintKey } from "@/shared/lib/painting";

const NONE: ReadonlySet<string> = new Set();

/** What the lamps of the area on show are painted under, as the room has them. They are painted there, so a return here
 *  reads them again. */
export function useAreaLamps(): ReadonlySet<string> {
  const [lamps, setLamps] = useState(NONE);
  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then(({ roomMap, lastHueAreaId }) => {
        const channels = roomMap && lastHueAreaId ? hueChannelsForArea(roomMap.hueChannels ?? [], lastHueAreaId) : [];
        const keys = channels.flatMap(({ lightKey }) => huePaintKey(lightKey) ?? []);
        if (!cancelled && keys.length > 0) setLamps(new Set(keys));
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading the room's lamps for Lights failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return lamps;
}

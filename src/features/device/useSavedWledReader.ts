import { useCallback, useEffect, useRef } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { savedWledSink } from "@/features/strips/model/stripSelectors";
import type { WledUdpSinkConfig } from "@/shared/contracts/device";

/** Reads how the WLED device at an address is sent to, as it is saved: its row in the list does not say. At once and
 *  with no render of its own, for a text copied at a press. */
export function useSavedWledReader(): (ip: string) => WledUdpSinkConfig | undefined {
  const saved = useRef<Parameters<typeof savedWledSink>[0]>({});
  useEffect(() => {
    let live = true;
    shellStore
      .load()
      .then((stored) => {
        if (live) saved.current = stored;
      })
      .catch((error: unknown) => console.error("[LumaSync] reading how the WLED device is sent to failed:", error));
    const stop = shellStore.onSaved((change) => {
      if ("ledStrips" in change) saved.current = change;
    });
    return () => {
      live = false;
      stop();
    };
  }, []);
  return useCallback((ip) => savedWledSink(saved.current, ip), []);
}

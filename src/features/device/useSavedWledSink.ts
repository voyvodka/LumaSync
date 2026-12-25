import { useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { savedWledSink } from "@/features/strips/model/stripSelectors";
import type { WledUdpSinkConfig } from "@/shared/contracts/device";

/** How the WLED device at `ip` is sent to, as it is saved: its row in the list does not say. */
export function useSavedWledSink(ip: string): WledUdpSinkConfig | null {
  const [sink, setSink] = useState<WledUdpSinkConfig | null>(null);
  useEffect(() => {
    let live = true;
    shellStore
      .load()
      .then((stored) => live && setSink(savedWledSink(stored, ip) ?? null))
      .catch((error: unknown) => console.error("[LumaSync] reading how the WLED device is sent to failed:", error));
    const stop = shellStore.onSaved((saved) => {
      if ("ledStrips" in saved) setSink(savedWledSink(saved, ip) ?? null);
    });
    return () => {
      live = false;
      stop();
    };
  }, [ip]);
  return sink;
}

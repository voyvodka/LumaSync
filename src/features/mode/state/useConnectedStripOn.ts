import { useEffect, useRef } from "react";

import { connectionEvents, wledConnectionEvents } from "@/features/device/connectionEvents";
import { portOf } from "@/features/lights/model/stripRows";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightChoice } from "@/features/lights/state/useLightSwitches";
import { LIGHT_BRAND, type LightRow } from "@/shared/contracts/lights";

/**
 * Connecting a strip or a WLED device is the "use it" intent, so the light it became is switched on, which a
 * strip beside a Hue that was used alone is not by itself. Only the user's own connect is announced: one that
 * Rust brings back at launch or on a replug is on already.
 */
export function useConnectedStripOn(switchLights: (choice: LightChoice) => Promise<void>): void {
  const latest = useRef(switchLights);
  latest.current = switchLights;

  useEffect(() => {
    const switchOn = async (is: (row: LightRow) => boolean) => {
      // The connect was saved before it was announced, and the list may not have come round yet.
      const row = (await lightsStore.refresh())?.lights.find(is);
      if (row && !row.on) await latest.current({ [row.id]: true });
    };
    const connected = (is: (row: LightRow) => boolean) => {
      switchOn(is).catch((error: unknown) => {
        console.error("[LumaSync] switching the connected strip on failed:", error);
      });
    };
    const leave = [
      connectionEvents.subscribe(({ portName }) => connected((row) => portOf(row) === portName)),
      wledConnectionEvents.subscribe(({ ip }) => connected((row) => row.brand === LIGHT_BRAND.WLED && row.address === ip)),
    ];
    return () => leave.forEach((off) => off());
  }, []);
}

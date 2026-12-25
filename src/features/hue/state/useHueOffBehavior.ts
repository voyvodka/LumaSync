import { useCallback, useRef, useState } from "react";

import { changeLight } from "@/features/lights/state/lightCommands";
import { sameRows, useLightRows } from "@/features/lights/state/lightsStore";
import type { HueOffBehavior } from "@/shared/contracts/hue";
import { LIGHT_BRAND, UPDATE_LIGHT_STATUS, type LightRow } from "@/shared/contracts/lights";

const selectSaved = (rows: readonly LightRow[] | null) => {
  const hue = rows?.find(({ brand }) => brand === LIGHT_BRAND.HUE);
  return hue ? { id: hue.id, afterOff: hue.afterOff } : null;
};

/** What Off does to the Hue lights; `null` until the area is known. Rust reads the saved value when an
 *  Off runs, so a pick that was not saved goes back to the one that is. */
export function useHueOffBehavior(): [HueOffBehavior | null, (next: HueOffBehavior) => void] {
  const hue = useLightRows(selectSaved, sameRows);
  /** Shown while it is being saved. */
  const [picked, setPicked] = useState<HueOffBehavior | null>(null);
  const newestRef = useRef(0);
  const id = hue?.id;

  const choose = useCallback(
    (next: HueOffBehavior) => {
      if (id === undefined) return;
      const choice = ++newestRef.current;
      setPicked(next);
      changeLight(id, { afterOff: next })
        .then((code) => {
          if (code !== UPDATE_LIGHT_STATUS.UPDATED) console.error("[LumaSync] what Off does to the Hue lights was not saved:", code);
        })
        .catch((error: unknown) => {
          console.error("[LumaSync] saving what Off does to the Hue lights failed:", error);
        })
        .finally(() => {
          // An older pick's answer leaves the newer one's to come.
          if (choice === newestRef.current) setPicked(null);
        });
    },
    [id],
  );

  return [picked ?? hue?.afterOff ?? null, choose];
}

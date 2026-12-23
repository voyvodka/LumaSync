import { useCallback, useEffect, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { resolveHueOffBehavior, type HueOffBehavior } from "@/shared/contracts/hue";

/** What Off does to the Hue lights; `null` until the saved value is read. Rust reads it off disk
 *  when an Off runs, so a failed save puts the old choice back. Not in `preferences.ts`, which every
 *  window's entry carries: the resolver would bring the Hue contracts with it. */
export function useHueOffBehavior(): [HueOffBehavior | null, (next: HueOffBehavior) => void] {
  const [value, setValue] = useState<HueOffBehavior | null>(null);

  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then((state) => {
        if (!cancelled) setValue(resolveHueOffBehavior(state.hueOffBehavior));
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading hueOffBehavior failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const choose = useCallback(
    (next: HueOffBehavior) => {
      setValue(next);
      void shellStore.save({ hueOffBehavior: next }).catch((error: unknown) => {
        console.error("[LumaSync] saving hueOffBehavior failed:", error);
        setValue(value);
      });
    },
    [value],
  );

  return [value, choose];
}

import { useCallback, useEffect, useRef, useState } from "react";

import { shellStore } from "@/features/persistence/shellStore";
import { resolveHueOffBehavior, type HueOffBehavior } from "@/shared/contracts/hue";

/** What Off does to the Hue lights; `null` until the saved value is read. Rust reads it off disk
 *  when an Off runs, so a failed save puts the old choice back. Not in `preferences.ts`, which every
 *  window's entry carries: the resolver would bring the Hue contracts with it. */
export function useHueOffBehavior(): [HueOffBehavior | null, (next: HueOffBehavior) => void] {
  const [value, setValue] = useState<HueOffBehavior | null>(null);
  const savedRef = useRef<HueOffBehavior | null>(null);
  const newestRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then((state) => {
        if (cancelled) return;
        savedRef.current = resolveHueOffBehavior(state.hueOffBehavior);
        setValue(savedRef.current);
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading hueOffBehavior failed:", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const choose = useCallback((next: HueOffBehavior) => {
    const choice = ++newestRef.current;
    setValue(next);
    shellStore
      .save({ hueOffBehavior: next })
      .then(() => {
        savedRef.current = next;
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] saving hueOffBehavior failed:", error);
        // An older choice's failure leaves the newer one's answer to come.
        if (choice === newestRef.current) setValue(savedRef.current);
      });
  }, []);

  return [value, choose];
}

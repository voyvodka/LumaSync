import { useEffect, useState } from "react";

import { getLightBrands } from "@/features/lights/lightsApi";
import { useOfferedBrands } from "@/features/lights/state/lightsStore";
import type { LightBrand } from "@/shared/contracts/lights";
import { useSessionState } from "@/shared/lib/useSessionState";

import { isOtherBrand, offeredBrands } from "../model/brandCatalogue";

const NONE: readonly LightBrand[] = [];

/** The other brands a light can be added of. They never change while the app runs, so they are asked for once, and not
 *  at all while the list says that there are none. */
export function useLightBrands(active: boolean): readonly LightBrand[] {
  const [brands, setBrands] = useSessionState<readonly LightBrand[] | null>("setup.brands", null);
  const [asked, setAsked] = useState(false);
  const isAny = useOfferedBrands().some(isOtherBrand);
  const asks = active && isAny && brands === null && !asked;
  useEffect(() => {
    if (!asks) return;
    setAsked(true);
    getLightBrands().then(
      (offers) => setBrands(offeredBrands(offers)),
      (error: unknown) => console.error("[LumaSync] reading the brands failed:", error),
    );
  }, [asks, setBrands]);
  return brands ?? NONE;
}

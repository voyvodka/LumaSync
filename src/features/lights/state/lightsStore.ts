import type { FoundLight, LightBrand, LightRow, LightSearchState, LightsSnapshot } from "@/shared/contracts/lights";
import { createRevisionedStore, useRevisioned } from "@/shared/lib/revisionedStore";

import { getLights } from "../lightsApi";
import { listenLightsChanged } from "../lightsEventsApi";

/** Rust's list of lights as this window holds it: every page reads how a light is from here. */
export const lightsStore = createRevisionedStore<LightsSnapshot>("the lights", {
  read: getLights,
  listen: listenLightsChanged,
});

/** A slice of the list; `null` rows until the first answer, when nothing may be said of any light. */
export function useLightRows<S>(selector: (rows: readonly LightRow[] | null) => S, isEqual?: (a: S, b: S) => boolean): S {
  return useRevisioned(lightsStore, ({ snapshot }) => selector(snapshot?.lights ?? null), isEqual);
}

const NOTHING_FOUND: readonly FoundLight[] = [];

/** What a light can be made of, and those that are one already. */
export function useFoundLights(): readonly FoundLight[] {
  return useRevisioned(lightsStore, ({ snapshot }) => snapshot?.found ?? NOTHING_FOUND, sameRows);
}

export function useLightSearchState(): LightSearchState | null {
  return useRevisioned(lightsStore, ({ snapshot }) => snapshot?.search ?? null);
}

const NO_BRANDS: readonly LightBrand[] = [];

/** The brands this build adds lights of. */
export function useOfferedBrands(): readonly LightBrand[] {
  return useRevisioned(lightsStore, ({ snapshot }) => snapshot?.offered ?? NO_BRANDS, sameRows);
}

/** Two slices that say the same: every snapshot brings new objects. */
export function sameRows(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

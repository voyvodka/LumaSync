import type { AppLightsSnapshot, RefusedAppLight } from "@/shared/contracts/appLight";
import { createRevisionedStore, useRevisioned } from "@/shared/lib/revisionedStore";

import { getAppLights } from "../appLightApi";
import { listenAppLightsChanged } from "../appLightEventsApi";

/** Which row's light is on and which did not start, as Rust says it. */
const appLightsStore = createRevisionedStore<AppLightsSnapshot>("the lights of the apps", {
  read: getAppLights,
  listen: listenAppLightsChanged,
});

export function useRowIsOn(row: string): boolean {
  return useRevisioned(appLightsStore, ({ snapshot }) => snapshot?.on === row);
}

/** Why the light of `row` did not start, while that is the last thing that happened to it. */
export function useRowRefusal(row: string): RefusedAppLight | null {
  return useRevisioned(appLightsStore, ({ snapshot }) => (snapshot?.refused?.row === row ? snapshot.refused : null));
}

import { createContext, useCallback, useContext, type ReactNode } from "react";

import { useNavigationActions, type NavigationActions } from "@/features/shell/navigationStore";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { useMirroredStore, useStoreSelector, type Store } from "@/shared/lib/store";

import { LIGHT_STATE } from "../model/lightState";
import { savedStripId, type Light } from "../model/lights";

/** What `openLight` goes by. */
type LightToOpen = Pick<Light, "id" | "kind" | "state" | "page">;

const LightsContext = createContext<Store<readonly Light[]> | null>(null);

/** Two lists that say the same: the shell builds a new one per render. */
export function sameLights(a: readonly Light[], b: readonly Light[]): boolean {
  return a === b || JSON.stringify(a) === JSON.stringify(b);
}

/** The user's lights and how each is, published once by the shell (`useShellLights`). */
export function LightsProvider({ lights, children }: { lights: readonly Light[]; children: ReactNode }) {
  const store = useMirroredStore(lights, sameLights);
  return <LightsContext.Provider value={store}>{children}</LightsContext.Provider>;
}

const everyLight = (lights: readonly Light[]) => lights;

export function useLights(): readonly Light[] {
  const store = useContext(LightsContext);
  if (store === null) throw new Error("useLights used outside LightsProvider");
  return useStoreSelector(store, everyLight);
}

/** Goes where this very light is put right: its layout in LED Setup, anything else on its page. */
export function openLight(
  { goToSection, openLedSetup }: Pick<NavigationActions, "goToSection" | "openLedSetup">,
  light: LightToOpen,
): Promise<void> {
  const strip = savedStripId(light);
  if (light.state === LIGHT_STATE.NO_LEDS) return openLedSetup(strip);
  return strip === null ? goToSection(SECTION_IDS.DEVICES, light.page) : goToSection(SECTION_IDS.DEVICES, light.page, strip);
}

export function useOpenLight(): (light: LightToOpen) => void {
  const actions = useNavigationActions();
  return useCallback((light) => void openLight(actions, light), [actions]);
}

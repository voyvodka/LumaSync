import { useEffect } from "react";

import { isStrip, type Light } from "@/features/lights/model/lights";
import { openLight } from "@/features/lights/state/lights";
import { SECTION_IDS, type TrayPlace } from "@/shared/contracts/shell";
import { useStableCallback } from "@/shared/lib/useStableCallback";

import type { NavigationActions, NavigationState } from "./navigationStore";
import { listenTrayPlace } from "./trayPlaceEventsApi";

type Actions = Pick<NavigationActions, "goToSection" | "openLedSetup">;

/** Goes there as the window's own links do, so from compact it is an errand and the saved window mode stays. */
export function goToTrayPlace(place: TrayPlace, actions: Actions, lights: readonly Light[]): Promise<void> {
  switch (place.place) {
    case "light": {
      const light = lights.find(({ id }) => id === place.id);
      return light ? openLight(actions, light) : actions.goToSection(SECTION_IDS.DEVICES);
    }
    case "ledSetup":
      // Asked for a screen to be chosen. What is saved in LED Setup makes a strip where there is none.
      return lights.some(isStrip) ? actions.openLedSetup(null) : actions.goToSection(SECTION_IDS.LIGHTS);
    case "lights":
      return actions.goToSection(SECTION_IDS.LIGHTS);
    case "addLight":
      return actions.goToSection(SECTION_IDS.DEVICES);
  }
}

export function useTrayPlace(actions: Actions, lights: readonly Light[]): void {
  const go = useStableCallback((place: TrayPlace) => {
    void goToTrayPlace(place, actions, lights);
  });
  useEffect(() => {
    const listening = listenTrayPlace(go).catch((error: unknown) => {
      console.error("[LumaSync] the window cannot follow the tray to what is wrong:", error);
      return null;
    });
    return () => void listening.then((stop) => stop?.());
  }, [go]);
}

/** The light whose page, or whose LED Setup, is what the window shows; `null` for any other page. */
export function lightOnScreen(
  { uiMode, activeSection, visibleDeviceCategory, visibleStripId, ledSetup }: NavigationState,
  lights: readonly Pick<Light, "id" | "kind">[],
): string | null {
  if (uiMode !== "full" || activeSection !== SECTION_IDS.DEVICES) return null;
  if (ledSetup !== null) return ledSetup.stripId;
  if (visibleDeviceCategory === "hue") return lights.find(({ kind }) => kind === "hue")?.id ?? null;
  return visibleStripId;
}

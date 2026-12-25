import { useEffect } from "react";

import { holdAppLights } from "@/features/app-light/appLightApi";
import { useSceneEdit } from "./scenesStore";

/**
 * While a scene is being edited the lights preview it, so no app's light may take them. Told when it
 * changes and once at the start; an edit left open behind the tray holds nothing.
 */
export function useHoldAppLights(windowVisible: boolean): void {
  const held = useSceneEdit() !== null && windowVisible;
  useEffect(() => {
    void holdAppLights(held);
  }, [held]);
}

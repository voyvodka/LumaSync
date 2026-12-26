import { useEffect } from "react";

import { holdAppLights } from "@/features/app-light/appLightApi";
import { useSceneEdit } from "./scenesStore";

/**
 * While a scene is being edited the lights preview it, so no app's light may take them. Told when it
 * changes and once at the start. `onLights` is that the page with the edit is in front of the user: one left
 * open on another page, in compact or behind the tray holds nothing, or no app would have its light.
 */
export function useHoldAppLights(onLights: boolean): void {
  const held = useSceneEdit() !== null && onLights;
  useEffect(() => {
    void holdAppLights(held, "sceneEdit");
  }, [held]);
}

/** LED Setup is on screen: the same hold, and what is set on the real screen ends. A reload can leave Rust with the
 *  word of the page before it, so it is told at the start too. */
export function useHoldForLedSetup(held: boolean): void {
  useEffect(() => {
    void holdAppLights(held, "ledSetup");
  }, [held]);
}

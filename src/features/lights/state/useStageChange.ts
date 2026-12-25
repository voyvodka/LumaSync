import { useCallback } from "react";

import type { LightingControlActions } from "@/features/mode/state/lightingControl";
import { getSceneEdit } from "@/features/scenes/state/scenesStore";
import { LIGHTING_MODE_KIND, runBrightness, type LightingModeConfig } from "@/shared/contracts/mode";

/**
 * The full window's changes of what is lit, beside the bar of the edit. While a scene is made or edited each is
 * a step of that edit: it picks no light, so an app's goes on with it, and the brightness set there is the
 * scene's, so it goes as this run's level. Written as the user's, a dim scene made at night would dim every
 * mode after it. Turning the lights on or off is a choice at any time.
 */
export function useStageChange(changeMode: LightingControlActions["changeMode"], lit: boolean): (next: LightingModeConfig) => void {
  return useCallback(
    (next) => {
      if (getSceneEdit() === null || !lit || next.kind === LIGHTING_MODE_KIND.OFF) changeMode(next);
      else changeMode(next, { level: runBrightness(next) ?? null, adjusts: true });
    },
    [changeMode, lit],
  );
}

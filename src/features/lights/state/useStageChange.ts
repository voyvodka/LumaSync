import { useCallback } from "react";

import type { LightingControlActions } from "@/features/mode/state/lightingControl";
import { getSceneEdit } from "@/features/scenes/state/scenesStore";
import { runBrightness, type LightingModeConfig } from "@/shared/contracts/mode";

/**
 * The full window's stage's changes, beside the bar of the edit. While a scene is made or edited the brightness set there is the scene's, so it
 * goes as this run's level: written as the user's, a dim scene made at night would dim every mode after it.
 */
export function useStageChange(changeMode: LightingControlActions["changeMode"]): (next: LightingModeConfig) => void {
  return useCallback(
    (next) => {
      const level = getSceneEdit() === null ? undefined : runBrightness(next);
      if (level === undefined) changeMode(next);
      else changeMode(next, { level });
    },
    [changeMode],
  );
}

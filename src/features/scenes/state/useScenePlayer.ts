import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { useRunningResponse } from "@/features/mode/state/useResponse";
import { setPreference, usePreference } from "@/features/persistence/preferences";
import type { LightingSmoothingPreset } from "@/shared/contracts/lighting";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import type { StoredScene } from "@/shared/contracts/scenes";

import {
  activeScene,
  isSceneAvailable,
  sceneLevel,
  sceneName,
  sceneSmoothing,
  sceneSwatch,
  toModeConfig,
} from "../model/sceneLibrary";
import { useScenes } from "./scenesStore";

export interface SceneChipData {
  id: string;
  name: string;
  /** A CSS background: the scene's own light. */
  swatch: string;
  active: boolean;
  /** A scene this build cannot play (saved by a newer one). */
  unavailable?: boolean;
}

export interface ScenePlayer {
  scenes: readonly StoredScene[];
  chips: SceneChipData[];
  activeId: string | undefined;
  /** The response that runs: the saved one, but for an app's light. */
  smoothing: LightingSmoothingPreset;
  /** Rust reads Ambilight's smoothing from the preference, so that lands first; `wanted` is asked again
   *  after it, and one that is not any more changes no light. */
  play: (scene: StoredScene, wanted?: () => boolean) => Promise<void>;
}

/** The user's scenes against the light that runs, and playing one: the same in both windows. While
 *  the lights show something else than `mode`, none of them is the one on. */
export function useScenePlayer(
  mode: LightingModeConfig,
  onApply: (next: LightingModeConfig, scene: ScenePlay) => void,
  showsMode = true,
): ScenePlayer {
  const { t } = useTranslation();
  const scenes = useScenes();
  const saved = usePreference("lightingIntensityPreset");
  const smoothing = useRunningResponse(mode.ambilight?.lightingSmoothingPreset ?? undefined);
  const activeId = showsMode ? activeScene(scenes, mode, smoothing)?.id : undefined;
  const play = useCallback(
    async (scene: StoredScene, wanted: () => boolean = () => true) => {
      const config = toModeConfig(scene);
      if (!config) return;
      const preset = sceneSmoothing(scene);
      if (preset && preset !== saved) await setPreference("lightingIntensityPreset", preset);
      if (wanted()) onApply(config, { level: sceneLevel(scene) });
    },
    [onApply, saved],
  );
  return {
    scenes,
    chips: scenes.map((scene) => ({
      id: scene.id,
      name: sceneName(scene, t),
      swatch: sceneSwatch(scene),
      active: scene.id === activeId,
      unavailable: !isSceneAvailable(scene),
    })),
    activeId,
    smoothing,
    play,
  };
}

import type { TFunction } from "i18next";

import { sceneLevel, sceneName, sceneSmoothing, storedLook } from "@/features/scenes/model/sceneLibrary";
import type { StoredScene } from "@/shared/contracts/scenes";
import type { TrayScene } from "@/shared/contracts/shell";

/** A scene as the tray lists and plays it: what `useScenePlayer` works out for a press in a window. */
export function trayScene(scene: StoredScene, t: TFunction): TrayScene {
  const mode = storedLook(scene);
  return {
    id: scene.id,
    name: sceneName(scene, t),
    mode,
    level: sceneLevel(scene),
    smoothing: (mode && sceneSmoothing(scene)) ?? null,
  };
}

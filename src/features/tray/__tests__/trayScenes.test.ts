import type { TFunction } from "i18next";
import { describe, expect, it } from "vitest";

import { activeScene, readStoredScenes } from "@/features/scenes/model/sceneLibrary";
import type { LightingSmoothingPreset } from "@/shared/contracts/lighting";
import type { LightingModeConfig } from "@/shared/contracts/mode";

import { trayScene } from "../trayScenes";
import parity from "./fixtures/activeScene.parity.json";

const keyT = ((key: string) => key) as unknown as TFunction;

// Rust reads the same cases (`scene_look.rs`): the tray ticks the scene the windows mark.
describe.each(parity.cases)("a scene in the tray: $name", ({ scenes, tray, running, smoothing, active }) => {
  const stored = readStoredScenes(scenes);

  it("is handed over ready to play", () => {
    expect(stored.map((scene) => trayScene(scene, keyT))).toEqual(tray);
  });

  it("is marked where the light is its look", () => {
    const marked = activeScene(stored, running as LightingModeConfig, smoothing as LightingSmoothingPreset);
    expect(marked?.id ?? null).toBe(active);
  });
});

import { useEffect } from "react";
import type { TFunction } from "i18next";

import { i18next } from "@/features/i18n/i18n";
import { lightName, type Light } from "@/features/lights/model/lights";
import type { LightId } from "@/shared/contracts/lights";
import type { LightingModeKind } from "@/shared/contracts/mode";
import type { StoredScene } from "@/shared/contracts/scenes";
import { followScenes } from "@/features/scenes/state/scenesStore";
import { updateTrayLabels, updateTrayScenes } from "@/features/tray/trayApi";
import { trayScene } from "@/features/tray/trayScenes";
import { trayTexts } from "@/features/tray/trayTexts";

/** What a light's name is made of. */
type LightNaming = Pick<Light, "id" | "name" | "kind" | "called" | "ordinal">;

export interface TrayIntegrationInput {
  /** The modes the main window's own mode buttons have disabled; the tray greys the same. */
  lockedModes?: readonly LightingModeKind[];
  /** There is a light, so the preview has something to show. */
  previewAvailable?: boolean;
  /** The lights, for their names. */
  lights?: readonly LightNaming[];
  /** The light whose page is on screen. */
  openLight?: LightId | null;
}

// Module state because the boot path pushes the labels too, before a render has said any of it; that
// push must not reset what one already set.
let trayLockedModes: LightingModeKind[] = [];
let trayPreviewAvailable = true;
let trayLights: readonly LightNaming[] = [];
let trayOpenLight: LightId | null = null;

function pushTrayLabels() {
  const t = i18next.t.bind(i18next) as TFunction;
  updateTrayLabels({
    texts: trayTexts(t),
    lockedModes: trayLockedModes,
    previewAvailable: trayPreviewAvailable,
    lightNames: Object.fromEntries(trayLights.map((light) => [light.id, lightName(light, t)])),
    openLight: trayOpenLight,
  }).catch((err: unknown) => {
    console.error("[LumaSync] pushing the tray labels failed:", err);
  });
}

function pushTrayScenes(scenes: readonly StoredScene[]) {
  const t = i18next.t.bind(i18next) as TFunction;
  updateTrayScenes(scenes.map((scene) => trayScene(scene, t))).catch((err: unknown) => {
    console.error("[LumaSync] pushing the scenes to the tray failed:", err);
  });
}

/**
 * The tray's words, its scenes and what the windows call each light. Rust owns the menu: every line runs
 * there and never reaches a window, so the menu works with this one unloaded; Rust reads what runs, the
 * lights and the preview itself, and greys what this window says it has locked.
 */
export function useTrayIntegration({ lockedModes, previewAvailable, lights, openLight }: TrayIntegrationInput): void {
  const locked = lockedModes?.join(",") ?? null;
  // Their names alone: how a light is changes many times a minute, and Rust knows that itself.
  const naming = lights === undefined ? null : JSON.stringify(lights.map(({ id, name, kind, called, ordinal }): LightNaming => ({ id, name, kind, called, ordinal })));
  useEffect(() => {
    if (locked === null && previewAvailable === undefined && naming === null && openLight === undefined) return;
    if (locked !== null) {
      trayLockedModes = locked === "" ? [] : (locked.split(",") as LightingModeKind[]);
    }
    if (previewAvailable !== undefined) trayPreviewAvailable = previewAvailable;
    if (naming !== null) trayLights = JSON.parse(naming) as LightNaming[];
    if (openLight !== undefined) trayOpenLight = openLight;
    pushTrayLabels();
  }, [locked, previewAvailable, naming, openLight]);

  // Every edit, new order and deletion, and all of it again in another language.
  useEffect(() => {
    let scenes: readonly StoredScene[] | null = null;
    const stopFollowing = followScenes((next) => {
      scenes = next;
      pushTrayScenes(next);
    });
    const inAnotherLanguage = () => {
      pushTrayLabels();
      if (scenes) pushTrayScenes(scenes);
    };
    i18next.on("languageChanged", inAnotherLanguage);
    return () => {
      stopFollowing();
      i18next.off("languageChanged", inAnotherLanguage);
    };
  }, []);
}

export { pushTrayLabels };

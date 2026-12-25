import { useEffect, useRef } from "react";
import type { TFunction } from "i18next";

import { i18next } from "@/features/i18n/i18n";
import { modeKind } from "@/features/mode/model/modeKinds";
import { LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import type { StoredScene } from "@/shared/contracts/scenes";
import { openLedPreview } from "@/features/preview/openLedPreview";
import type { PreviewOpenFailure } from "@/features/preview/previewOpenFailure";
import { listenTrayShowLedPreview } from "@/features/tray/trayController";
import { followScenes } from "@/features/scenes/state/scenesStore";
import { updateTrayLabels, updateTrayScenes } from "@/features/tray/trayApi";
import { trayScene } from "@/features/tray/trayScenes";
import { trayTexts } from "@/features/tray/trayTexts";

/** An output as the tray names it: the `usb` target is WLED when a panel drives it. */
export type TrayOutput = "usb" | "wled" | "hue";

/** What the tray's status line says: the running mode and what it reaches. */
export interface TrayStatus {
  mode: LightingModeKind;
  outputs: readonly TrayOutput[];
}

const TRAY_OUTPUT_LABEL = {
  usb: "common:hotplug.targetLabel.usb",
  wled: "common:hotplug.wledLabel",
  hue: "common:hotplug.targetLabel.hue",
} as const satisfies Record<TrayOutput, string>;

/** The tray's status line, e.g. "● Ambilight · USB + Hue". Pure, for tests. */
export function trayStatusLabel(status: TrayStatus, t: TFunction): string {
  if (status.mode === LIGHTING_MODE_KIND.OFF) return t("tray:status.off");
  const mode = t(modeKind(status.mode).labelKey);
  if (status.outputs.length === 0) return t("tray:status.runningNoOutputs", { mode });
  const outputs = status.outputs.map((output) => t(TRAY_OUTPUT_LABEL[output])).join(" + ");
  return t("tray:status.running", { mode, outputs });
}

export interface TrayIntegrationInput {
  /** The popup or overlay the tray asked for did not appear. */
  onPreviewOpenFailed?: (failure: PreviewOpenFailure) => void;
  /** What the tray's status line reports; pushed whenever it changes. */
  status?: TrayStatus;
  /** The modes the main window's own mode buttons have disabled; the tray greys the same. */
  lockedModes?: readonly LightingModeKind[];
}

// Module state because the boot path pushes the labels too, before any mode
// is known; that push must not reset a status a render already set.
let trayStatus: TrayStatus = { mode: LIGHTING_MODE_KIND.OFF, outputs: [] };
let trayLockedModes: LightingModeKind[] = [];

function pushTrayLabels() {
  const t = i18next.t.bind(i18next) as TFunction;
  updateTrayLabels({
    texts: trayTexts(t),
    status: trayStatusLabel(trayStatus, t),
    lockedModes: trayLockedModes,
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
 * The tray's words, its scenes, its status line and its preview item. Rust owns the menu: every other line runs
 * there and never reaches a window, so the menu works with this one unloaded; Rust reads what runs
 * itself, and greys what this window says it has locked.
 */
export function useTrayIntegration({ onPreviewOpenFailed, status, lockedModes }: TrayIntegrationInput): void {
  const previewOpenFailedRef = useRef(onPreviewOpenFailed);
  previewOpenFailedRef.current = onPreviewOpenFailed;

  const statusMode = status?.mode ?? null;
  const statusOutputs = status?.outputs.join(",") ?? "";
  const locked = lockedModes?.join(",") ?? null;
  useEffect(() => {
    if (statusMode === null && locked === null) return;
    if (statusMode !== null) {
      trayStatus = {
        mode: statusMode,
        outputs: statusOutputs === "" ? [] : (statusOutputs.split(",") as TrayOutput[]),
      };
    }
    if (locked !== null) {
      trayLockedModes = locked === "" ? [] : (locked.split(",") as LightingModeKind[]);
    }
    pushTrayLabels();
  }, [statusMode, statusOutputs, locked]);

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

  // The tray's preview item opens the preview session, or brings its
  // popup back. Registered once.
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | null = null;
    void listenTrayShowLedPreview(() => {
      void (async () => {
        try {
          const failure = await openLedPreview();
          if (failure) previewOpenFailedRef.current?.(failure);
        } catch (err) {
          console.error("[LumaSync] tray show-led-preview handler failed:", err);
        }
      })();
    })
      .then((fn) => {
        // Unmount can win the race against listen(); without the guard the
        // handler registers after cleanup ran and never comes off — which
        // StrictMode's double-mount hits on every dev launch.
        if (alive) {
          unlisten = fn;
        } else {
          fn();
        }
      })
      .catch((err) => {
        console.error("[LumaSync] listenTrayShowLedPreview failed:", err);
      });
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);
}

export { pushTrayLabels };

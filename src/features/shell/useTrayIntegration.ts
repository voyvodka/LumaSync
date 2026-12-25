import { useEffect } from "react";
import type { TFunction } from "i18next";

import { i18next } from "@/features/i18n/i18n";
import { modeKind } from "@/features/mode/model/modeKinds";
import { LIGHTING_MODE_KIND, type LightingModeKind } from "@/shared/contracts/mode";
import { updateTrayLabels } from "@/features/tray/trayApi";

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
  /** What the tray's status line reports; pushed whenever it changes. */
  status?: TrayStatus;
  /** The modes the main window's own mode buttons have disabled; the tray greys the same. */
  lockedModes?: readonly LightingModeKind[];
  /** There is a light, so the preview has something to show. */
  previewAvailable?: boolean;
}

// Module state because the boot path pushes the labels too, before any mode
// is known; that push must not reset a status a render already set.
let trayStatus: TrayStatus = { mode: LIGHTING_MODE_KIND.OFF, outputs: [] };
let trayLockedModes: LightingModeKind[] = [];
let trayPreviewAvailable = true;

function pushTrayLabels() {
  const t = i18next.t.bind(i18next) as TFunction;
  updateTrayLabels({
    openSettings: t("tray:openSettings"),
    status: trayStatusLabel(trayStatus, t),
    lightsOff: t("tray:lightsOff"),
    ambilight: t("tray:ambilight"),
    solidColor: t("tray:solidColor"),
    effect: t("tray:effect"),
    lockedModes: trayLockedModes,
    showLedPreview: t("preview:tray.show"),
    previewAvailable: trayPreviewAvailable,
    closeOverlays: t("tray:closeOverlays"),
    quit: t("tray:quit"),
  }).catch((err: unknown) => {
    console.error("[LumaSync] pushing the tray labels failed:", err);
  });
}

/**
 * The tray's labels. Its items run in Rust and never reach a window, so they
 * work with the window unloaded; Rust checks the running mode and the preview
 * itself, and greys what this window says it has locked.
 */
export function useTrayIntegration({ status, lockedModes, previewAvailable }: TrayIntegrationInput): void {
  const statusMode = status?.mode ?? null;
  const statusOutputs = status?.outputs.join(",") ?? "";
  const locked = lockedModes?.join(",") ?? null;
  useEffect(() => {
    if (statusMode === null && locked === null && previewAvailable === undefined) return;
    if (statusMode !== null) {
      trayStatus = {
        mode: statusMode,
        outputs: statusOutputs === "" ? [] : (statusOutputs.split(",") as TrayOutput[]),
      };
    }
    if (locked !== null) {
      trayLockedModes = locked === "" ? [] : (locked.split(",") as LightingModeKind[]);
    }
    if (previewAvailable !== undefined) trayPreviewAvailable = previewAvailable;
    pushTrayLabels();
  }, [statusMode, statusOutputs, locked, previewAvailable]);

  // Register i18n languageChanged hook to re-push tray labels
  useEffect(() => {
    const handler = () => pushTrayLabels();
    i18next.on("languageChanged", handler);
    return () => { i18next.off("languageChanged", handler); };
  }, []);
}

export { pushTrayLabels };

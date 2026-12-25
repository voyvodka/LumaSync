import { useEffect, useRef, useState } from "react";
import type { TFunction } from "i18next";

import {
  normalizeLedCalibrationConfig,
  type LedCalibrationConfig,
} from "@/features/calibration/model/contracts";
import { localOutputs } from "@/features/device/state/localOutputsStore";
import { isHuePaired, toHueStartConfig, type HueStartConfig } from "@/features/hue/model/hueStartConfig";
import type { BootLightingInput } from "@/features/mode/state/useLightingModeOrchestrator";
import {
  onboardingBootFacts,
  type OnboardingBootFacts,
} from "@/features/onboarding/state/onboardingState";
import { showNotification } from "@/features/platform/platformApi";
import { markStartup } from "@/shared/lib/startupTiming";
import { SECTION_IDS, type ClosedTo, type SectionId, type UIMode } from "@/shared/contracts/shell";

import { pushTrayLabels } from "./useTrayIntegration";
import { showAtLaunch } from "./launchShow";
import { openingMode } from "./windowErrand";
import { framedUiMode, initWindowLifecycle, loadShellState, onShellStateSaved } from "./windowLifecycle";
import { primaryStripOf, stripsOf } from "@/features/strips/model/stripSelectors";
import type { LedStrip } from "@/shared/contracts/strips";

/** What the first close says, by where the app is found again. */
const TRAY_HINT_BODY = {
  taskbar: "tray:hint.body.taskbar",
  menuBar: "tray:hint.body.menuBar",
  panel: "tray:hint.body.panel",
  minimized: "tray:hint.body.minimized",
} as const satisfies Record<ClosedTo, string>;

/**
 * Every slice bootstrap writes. Passed as one bag so the ordering spine stays
 * visible in a single function instead of spreading across the shell.
 */
export interface ShellBootstrapSink {
  t: TFunction;
  /** `errand`: a reload found the full window a link in compact had opened. */
  setUIMode: (mode: UIMode, errand: boolean) => void;
  setActiveSection: (sectionId: SectionId) => void;
  setSavedCalibration: (calibration: LedCalibrationConfig | undefined) => void;
  setHasCompletedOnboarding: (completed: boolean) => void;
  setOnboardingBootFacts: (facts: OnboardingBootFacts) => void;
  setHueStartConfig: (config: HueStartConfig | null) => void;
  /** A bridge is paired, with or without an area. */
  setHuePaired: (paired: boolean) => void;
  /** The saved strips, at boot and after every save of them. */
  setStrips: (strips: readonly LedStrip[]) => void;
  /**
   * The launch restore. Rust reads the saved mode and outputs itself, waits
   * out a held Hue area once, and leaves the saved choice alone whatever runs.
   */
  restoreLighting: (saved: BootLightingInput) => Promise<void>;
}

export interface ShellBootstrapState {
  /** The saved state is read and the shell is ready; the launch restore may still run. */
  bootstrapDone: boolean;
  /**
   * The launch restore has answered, so the snapshot holds the saved output
   * selection. Whatever writes a selection from what it reads must wait for it.
   */
  lightingRestored: boolean;
}

/** Runs the shell boot sequence exactly once and reports when it has settled. */
export function useShellBootstrap(sink: ShellBootstrapSink): ShellBootstrapState {
  const [bootstrapDone, setBootstrapDone] = useState(false);
  const [lightingRestored, setLightingRestored] = useState(false);
  const bootstrapRanRef = useRef(false);

  // biome-ignore lint/correctness/useExhaustiveDependencies: one-shot boot sequence; it must not re-run when the sink's identity changes
  useEffect(() => {
    // StrictMode guard: prevent double bootstrap in dev mode.
    // React.StrictMode unmounts/remounts, running the effect twice.
    // A ref guard ensures only the first invocation proceeds.
    if (bootstrapRanRef.current) return;
    bootstrapRanRef.current = true;
    const { t } = sink;

    async function bootstrap() {
      const saved: BootLightingInput = {};
      try {
        // Before the window is sized and shown, or it appears at full size
        // still rendering the compact layout.
        markStartup("shell mounted");
        const state = await loadShellState();
        saved.lightingMode = state.lightingMode;
        const { mode, errand } = openingMode(state);
        sink.setUIMode(mode, errand);

        // What the first frame shows comes from the stored state, set before the window is shown:
        // set after, the first frames drew the defaults and then settled.

        // Map old section IDs to new ones for backward compatibility
        const sectionMap: Record<string, SectionId> = {
          // Legacy IDs from persisted state before navigation restructure
          general: SECTION_IDS.LIGHTS,
          control: SECTION_IDS.LIGHTS,
          calibration: SECTION_IDS.DEVICES,
          device: SECTION_IDS.DEVICES,
          settings: SECTION_IDS.SYSTEM,
          "startup-tray": SECTION_IDS.SYSTEM,
          language: SECTION_IDS.SYSTEM,
          "about-logs": SECTION_IDS.SYSTEM,
          telemetry: SECTION_IDS.SYSTEM,
          // Current IDs (map to themselves)
          lights: SECTION_IDS.LIGHTS,
          // LED Setup is a strip's layout, opened inside Devices, since it left the tabs.
          "led-setup": SECTION_IDS.DEVICES,
          devices: SECTION_IDS.DEVICES,
          system: SECTION_IDS.SYSTEM,
          "room-map": SECTION_IDS.ROOM_MAP,
        };
        // On first launch keep the default LIGHTS section.
        // On a page refresh (sessionStorage survives the reload) restore the last section.
        const isPageRefresh = sessionStorage.getItem("lumasync_session") === "1";
        sessionStorage.setItem("lumasync_session", "1");

        if (isPageRefresh) {
          const mappedSection = sectionMap[state.lastSection] ?? SECTION_IDS.LIGHTS;
          sink.setActiveSection(mappedSection);
        }
        const hydratedCalibration = normalizeLedCalibrationConfig(primaryStripOf(state)?.layout);
        sink.setSavedCalibration(hydratedCalibration);
        // Fresh installs land on `undefined`; treat that as "never completed" so
        // the banner mounts once for upgraders too — no destructive migration.
        sink.setHasCompletedOnboarding(state.hasCompletedOnboarding === true);

        const hueStartConfig = toHueStartConfig(state);
        sink.setOnboardingBootFacts(onboardingBootFacts(state, hueStartConfig !== null));
        sink.setHueStartConfig(hueStartConfig);
        sink.setHuePaired(isHuePaired(state));
        sink.setStrips(stripsOf(state));

        // Restore window geometry immediately — before any heavy async work —
        // so the window settles into its saved position without a visible jump.
        await initWindowLifecycle({
          state,
          // Tell the user the app is still running in the tray the first
          // time they close the window. `trayHintShown` in shellStore keeps it to
          // once per install; a denied permission is logged, never blocking.
          onFirstCloseToTray: async ({ to }) => {
            try {
              const result = await showNotification({
                title: t("tray:hint.title"),
                body: t(TRAY_HINT_BODY[to]),
                kind: "info",
              });
              if (result.status === "shown") return true;
              console.info("[LumaSync] tray hint notification not delivered:", result.code, result.message ?? "");
            } catch (err) {
              console.warn("[LumaSync] tray hint notification invoke failed:", err);
            }
            return false;
          },
        });
      } catch (err) {
        console.warn("[LumaSync] Shell lifecycle bootstrap error:", err);
        // Hidden, the app looks as if it never started; and a saved full layout must not be drawn
        // in a frame that was never grown for it.
        sink.setUIMode(framedUiMode(), false);
        await showAtLaunch().catch((showErr: unknown) => {
          console.error("[LumaSync] showing the window after a failed launch failed too:", showErr);
        });
      }

      // H3 — the restore must NOT strip "usb" from the persisted targets; cold
      // launch races the strip's reconnect. See docs/architecture/ui-and-shell.md.
      // Rust keeps it selected and runs without it while no strip is there.

      // Before boot is called done: Rust can have a strip connected by now, and until the registry
      // is read the shell would say no light is. `refresh` never throws.
      await localOutputs.refresh();

      // Deliberately no `validateHueCredentials` here — setting `hueStartConfig`
      // re-arms the reachability poll, and doing both probed the bridge twice.

      // Always asked, Off included: it is what tells Rust the saved choice.
      // Not awaited: it can wait seconds on a Hue start, and neither the
      // tray labels nor the rest of the shell depend on it.
      void sink
        .restoreLighting(saved)
        .catch((err) => {
          console.error("[LumaSync] launch lighting restore failed:", err);
        })
        .finally(() => setLightingRestored(true));

      pushTrayLabels();

      // The LED preview surfaces are never auto-opened on boot — persisted
      // visibility is deliberately not acted on here.

      setBootstrapDone(true);
      markStartup("bootstrap done");
    }

    void bootstrap();
  }, []);

  // The layout the lighting reads is the primary strip's. A strip forgotten, or the primary laid out
  // from its own page, moves it; the mode gate follows instead of keeping the one read at boot.
  const sinkRef = useRef(sink);
  sinkRef.current = sink;
  useEffect(
    () =>
      onShellStateSaved((saved) => {
        if (!("ledStrips" in saved)) return;
        sinkRef.current.setSavedCalibration(normalizeLedCalibrationConfig(primaryStripOf(saved)?.layout));
        sinkRef.current.setStrips(stripsOf(saved));
      }),
    [],
  );

  return { bootstrapDone, lightingRestored };
}

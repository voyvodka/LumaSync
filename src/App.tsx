/**
 * App.tsx — the shell. Composes the feature hooks in dependency order, owns
 * routing plus the slices with no single feature home (calibration, Hue
 * pairing config, onboarding flags), and renders the tree. Sections read what
 * they show from the lighting, navigation, updater and Hue status stores, not
 * from props; see docs/architecture/ui-and-shell.md, "Shell state reaches
 * sections through stores".
 */

import { useState, useLayoutEffect, useCallback, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { SettingsLayout } from "./features/settings/SettingsLayout";
import { SECTION_PANEL_ID, TitleBar } from "./features/shell/TitleBar";
import { useTrayIntegration } from "./features/shell/useTrayIntegration";
import { lightOnScreen, useTrayPlace } from "./features/shell/useTrayPlace";
import { useBesideIcon } from "./features/shell/useBesideIcon";
import { useTrayFailureNotification } from "./features/shell/useTrayFailureNotification";
import { useShellBootstrap } from "./features/shell/useShellBootstrap";
import { openScreenCaptureSettings } from "./features/mode/captureApi";
import { useCaptureStallNotice } from "./features/telemetry/hooks/useCaptureStallNotice";
import { usePictureBlackNotice } from "./features/telemetry/hooks/usePictureBlackNotice";
import { useMissingDisplay } from "./features/shell/notices/useMissingDisplay";
import { chooseCaptureDisplay } from "./features/calibration/calibrationApi";
import { useRuntimeHealth } from "./features/telemetry/runtimeHealthSource";
import type { RuntimeHealth } from "./shared/contracts/telemetry";
import { useHueSolidColorNotice } from "./features/mode/state/useHueSolidColorNotice";
import { useConnectedStripOn } from "./features/mode/state/useConnectedStripOn";
import { useFinishedHueOn } from "./features/mode/state/useFinishedHueOn";
import { useFollowPreviewSession, usePreviewOn } from "./features/preview/state/previewSessionStore";
import { useHoldPreview } from "./features/preview/state/useHoldPreview";
import { useHoldAppLights } from "./features/scenes/state/useHoldAppLights";
import { usePreviewOpenNotice } from "./features/preview/state/usePreviewOpenNotice";
import { ScreenSwitch } from "./features/preview/ui/ScreenSwitch";
import { useLightingModeOrchestrator } from "./features/mode/state/useLightingModeOrchestrator";
import { useHueBridgeReachability } from "./features/hue/state/useHueBridgeReachability";
import { HueShellStatusProvider, type HueShellStatus } from "./features/hue/state/hueShellStatus";
import {
  isHueSessionReconnecting,
  isHueStreamDead,
  isHueStreamFailed,
  useHueStreamHealth,
} from "./features/hue/state/useHueStreamHealth";
import { LightsProvider, openLight } from "./features/lights/state/lights";
import { LightsBar, lightsBarHeightPx } from "./features/lights/ui/LightsBar";
import { isThere } from "./features/lights/model/lightState";
import { isHueOn, isStripOnItsWay, noneIsOn, type Light } from "./features/lights/model/lights";
import { portOf, primaryStripRow, stripRows } from "./features/lights/model/stripRows";
import { useLightSwitches } from "./features/lights/state/useLightSwitches";
import { useShellLights } from "./features/lights/state/useShellLights";
import { sameRows, useLightRows } from "./features/lights/state/lightsStore";
import { normalizeLedCalibrationConfig } from "./features/calibration/model/contracts";
import { HUE_LIGHT_ID, LIGHT_BRAND, LIGHT_STATE, type LightRow } from "./shared/contracts/lights";
import { buildShellNotices, type ShellNoticeHandlers } from "./features/shell/notices/buildShellNotices";
import { currentNoticeView, saidOnView } from "./features/shell/notices/noticeModel";
import { useShellNoticeQueue } from "./features/shell/notices/useShellNoticeQueue";
import { ShellNoticeAnnouncer, ShellNoticeSlot } from "./features/shell/notices/ShellNoticeSlot";
import { useOnboardingStep } from "./features/onboarding/state/useOnboardingStep";
import {
  INITIAL_ONBOARDING_STEP,
  NO_ONBOARDING_BOOT_FACTS,
  ONBOARDING_STEPS,
  settleStep,
  type OnboardingBootFacts,
  type OnboardingGuardSnapshot,
} from "./features/onboarding/state/onboardingState";
import { SetupGuideProvider, type SetupGuideRestartResult } from "./features/onboarding/state/setupGuideControl";
import { useBackgroundUpdateChecks } from "./features/updater/useBackgroundUpdateChecks";
import { UpdateStatusItem } from "./features/updater/UpdateStatusItem";
import {
  UpdateModalHost,
  UpdaterProvider,
  useUpdaterActions,
  useUpdaterState,
  type UpdaterSnapshot,
} from "./features/updater/UpdaterProvider";
import { isUpdateModalStatus } from "./features/updater/updateModalStatus";
import { outputAvailability } from "./features/mode/model/outputAvailability";
import { useCapturePermissionRecheck } from "./features/mode/state/useCapturePermissionRecheck";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import { useHeldFlag, useLateFlag } from "@/shared/lib/useHeldFlag";
import { CAPTURE_FAILURE_BUCKET } from "./shared/contracts/capture";
import { useLedSetupPrompt } from "./features/calibration/state/useLedSetupPrompt";
import { useDeviceConnection } from "./features/device/useDeviceConnection";
import { localSinkOf, sameDriven } from "./features/device/model/localOutputs";
import { useLocalOutputs } from "./features/device/state/localOutputsStore";
import {
  canEnableLedMode,
  MODE_GUARD_REASONS,
} from "./features/mode/state/modeGuard";
import { LightingControlProvider } from "./features/mode/state/lightingControl";
import type { ScenePlay } from "@/shared/contracts/lightingRuntime";
import {
  LIGHTING_MODE_KIND,
  type LightingModeConfig,
  type LightingModeKind,
} from "@/shared/contracts/mode";
import { setPreference, usePreference } from "./features/persistence/preferences";
import { useStableHueStartConfig } from "./features/hue/state/useStableHueStartConfig";
import { useHueReadyNotice } from "@/features/hue/state/useHueReadyNotice";
import { useFollowMissingHueArea, useMissingHueArea } from "./features/hue/state/missingHueArea";
import { useHueStartConfigSync } from "./features/hue/state/useHueStartConfigSync";
import { saveShellState } from "./features/shell/windowLifecycle";
import {
  useUIMode,
  UI_MODE_FADE_DURATION_MS,
  UI_MODE_FADE_TIMING,
} from "./features/shell/useUIMode";
import { useGlobalKeybinds, type KeybindHandlers } from "./features/shell/useGlobalKeybinds";
import { useUiZoom } from "./features/shell/useUiZoom";
import { modeKeybindHandlers } from "./features/shell/modeKeybinds";
import { MODE_KIND_ORDER, modeKind } from "./features/mode/model/modeKinds";
import { useWindowVisible } from "./features/shell/windowVisibility";
import { useShellStateWriteFailing } from "./features/persistence/writeHealth";
import {
  createNavigationStore,
  NavigationProvider,
  type NavigationState,
  type NavigationStore,
} from "./features/shell/navigationStore";
import { prefersReducedMotion } from "./shared/lib/motion";
import { isModalOpen, useModalOpen } from "./shared/lib/modalOpen";
import { isWorkUnfinished } from "./shared/lib/unfinishedWork";
import { shallowEqual, useStoreSelector } from "./shared/lib/store";
import { useStableHandlers } from "./shared/lib/useStableCallback";
import {
  KEYBIND_ACTIONS,
  SECTION_IDS,
  type SectionId,
  type UIMode,
} from "./shared/contracts/shell";

const selectActiveSection = (state: NavigationState) => state.activeSection;
const selectLedSetupOpen = (state: NavigationState) => state.ledSetup !== null;
const selectNoticeView = (state: NavigationState) => currentNoticeView(state);
const selectSaidOnView = (state: NavigationState) => saidOnView(state);
const selectHueSwitch = (rows: readonly LightRow[] | null) => rows?.some(({ brand, on }) => brand === LIGHT_BRAND.HUE && on) ?? false;
const selectUpdaterStatus = (snapshot: UpdaterSnapshot) => snapshot.state.status;
const selectCalibration = (rows: readonly LightRow[] | null) =>
  normalizeLedCalibrationConfig(primaryStripRow(rows ?? [])?.layout ?? undefined);
const selectOffStrips = (rows: readonly LightRow[] | null) =>
  (rows ?? []).filter(({ on }) => !on).flatMap((row) => (portOf(row) === null ? [] : [{ id: row.id, port: portOf(row) }]));
/** There is a strip whose LEDs are set up. */
const selectMeasured = (rows: readonly LightRow[] | null) => stripRows(rows ?? []).some(({ layout }) => layout !== null);
const selectOutputHealth = (health: RuntimeHealth) => ({
  outputFailureCode: health.outputFailureCode,
  workerStopped: health.workerStopped,
});
const selectUpdateCheckFailedNotice = (snapshot: UpdaterSnapshot) => snapshot.checkFailedNotice;
const selectUpdateModalShown = (snapshot: UpdaterSnapshot) =>
  snapshot.isModalOpen && isUpdateModalStatus(snapshot.state);

/**
 * Asks the open screen's leave guard before `move`. A held move resolves at once;
 * it runs later, or never, on the user's answer.
 */
function leaveThen(navigation: NavigationStore, move: () => Promise<void>): Promise<void> {
  let pending: Promise<void> = Promise.resolve();
  navigation.requestLeave(() => {
    pending = move();
  });
  return pending;
}

/** Focus goes to the page a link in compact opened, unless something took it: a screen reader then says where it is. */
function focusOpenedPage(): void {
  const focused = document.activeElement;
  if (focused !== null && focused !== document.body) return;
  document.getElementById(SECTION_PANEL_ID)?.focus({ preventScroll: true });
}

function Shell() {
  const { t } = useTranslation();
  // Slices only: a download's progress re-renders the modal, not the shell.
  const updaterStatus = useUpdaterState(selectUpdaterStatus);
  const updateCheckFailedNotice = useUpdaterState(selectUpdateCheckFailedNotice);
  const updateModalShown = useUpdaterState(selectUpdateModalShown);
  const modalOpen = useModalOpen();
  const { checkForUpdates, checkForUpdatesInBackground } = useUpdaterActions();
  const {
    currentMode,
    onErrand,
    isContentVisible,
    contentRef,
    switchUIMode,
    applyUiZoom,
    openIn,
    beginVisit,
    endVisit,
  } = useUIMode();
  const [navigation] = useState(createNavigationStore);
  useBesideIcon({
    holdsWork: () => isModalOpen() || navigation.get().ledSetup !== null || isWorkUnfinished(),
    beginVisit,
    endVisit,
  });
  const activeSection = useStoreSelector(navigation, selectActiveSection);
  const ledSetupOpen = useStoreSelector(navigation, selectLedSetupOpen);
  const noticeView = useStoreSelector(navigation, selectNoticeView);
  const saidOnScreen = useStoreSelector(navigation, selectSaidOnView);
  const { setActiveSection } = navigation;
  useLayoutEffect(() => {
    navigation.setUIMode(currentMode);
  }, [navigation, currentMode]);
  // The layout the mode gate reads: that of the strip the lighting takes first.
  const savedCalibration = useLightRows(selectCalibration, sameRows);
  const stripMeasured = useLightRows(selectMeasured);
  const [hueStartConfig, setHueStartConfig] = useStableHueStartConfig();
  const { isConnected, ports } = useDeviceConnection();
  // The Lights screen needs to know whether *any* local output is bound, not
  // whether a serial port is. Without this a WLED-only setup reads as "no
  // strip connected" and every non-Off mode stays disabled, while Rust is
  // perfectly able to drive the panel.
  // Which output Rust drives, as the registry names it. Memoised because the lighting store compares
  // by identity: a fresh object per render would re-render every section that reads it.
  const driven = useLocalOutputs((state) => state.snapshot?.driven ?? null, sameDriven);
  const wledReachable = useLocalOutputs(
    (state) => state.snapshot?.outputs.find((output) => output.kind === "wled")?.reachable !== false,
  );
  const localSink = useMemo(
    () => localSinkOf(driven, ports, wledReachable),
    [driven, ports, wledReachable],
  );
  // Defaults to `true` so a hydrating store never flashes the banner at a user
  // who has already dismissed it; bootstrap flips it false for a fresh install.
  const [hasCompletedOnboarding, setHasCompletedOnboarding] = useState<boolean>(true);
  const [onboardingBoot, setOnboardingBootFacts] = useState<OnboardingBootFacts>(NO_ONBOARDING_BOOT_FACTS);
  const [onboardingRestartKey, setOnboardingRestartKey] = useState(0);

  const { notice: hueColorNotice, report: reportHueSolidColorStatus } =
    useHueSolidColorNotice();
  const { notice: previewOpenNotice, report: reportPreviewOpenFailure } = usePreviewOpenNotice();
  useFollowPreviewSession(reportPreviewOpenFailure);
  const previewOn = usePreviewOn();

  // Set once the handlers below exist: the orchestrator is built before them.
  const openLedSetupRef = useRef<(stripId: string | null) => Promise<void>>(() => Promise.resolve());
  const handleOpenCalibration = useCallback(() => {
    if (navigation.get().ledSetup === null) void openLedSetupRef.current(null);
  }, [navigation]);

  const mode = useLightingModeOrchestrator({
    onRequireCalibration: handleOpenCalibration,
    reportHueSolidColorStatus,
  });
  const {
    lightingMode,
    activeOutputTargets,
    missingOutputTargets,
    isModeTransitioning,
    handleLightingModeChange,
  } = mode;
  const { switchLights, switchedOff, notSaved: switchNotSaved } = useLightSwitches(mode.chooseLights);

  const lights = useShellLights({ localSink, missingTargets: missingOutputTargets, hueConfigured: hueStartConfig !== null });
  const hueIsOn = isHueOn(lights);
  // What the light's own switch says; `hueIsOn` is false as well for a Hue the session went on without.
  const hueSwitchedOn = useLightRows(selectHueSwitch);
  // Latched: a strip unplugged this session is an outage, not "never set up".
  const [stripSeen, setStripSeen] = useState(false);
  if (!stripSeen && lights.some((light) => light.kind !== "hue" && isThere(light))) setStripSeen(true);

  // Deliberately outside `bootstrap()` — behind shellStore, Hue, USB and DTLS the
  // release probe landed well past the user's first frame. A failure here is a
  // notice, never the modal: nobody asked for this check. It repeats daily, and
  // a failed one retries sooner; see `updateCheckSchedule.ts`.
  useBackgroundUpdateChecks(checkForUpdatesInBackground);

  const { runtimeState: hueRuntimeState } = useHueStreamHealth({
    hueIsOn: hueSwitchedOn,
  });

  // Membership means the app owns a Hue session, not that frames reach the
  // bridge: RECONNECTING keeps the target. Only the shown state is split; the
  // probe and the reachability fallbacks still key on the session. A stream the
  // backend reports dead is no session, whatever the snapshot still drives.
  const hueSessionActive = activeOutputTargets.includes("hue") && !isHueStreamDead(hueRuntimeState);
  const hueReconnecting = isHueSessionReconnecting(hueSessionActive, hueRuntimeState);
  const hueStreaming = hueSessionActive && !hueReconnecting;
  const hueStreamFailed = isHueStreamFailed(hueRuntimeState);
  const hueProbe = useHueBridgeReachability(hueStartConfig, hueSessionActive);
  const hueProbeChecking = useHeldFlag(hueProbe.probing);
  const hueReachable = hueProbe.reachable;
  // What the sections show about Hue, through the Hue status store.
  const hueShellStatus: HueShellStatus = {
    configured: hueStartConfig !== null,
    reachable: hueReachable || hueSessionActive,
    probeVerdict: hueProbe.verdict,
    streaming: hueStreaming,
    reconnecting: hueReconnecting,
    streamFailed: hueStreamFailed,
  };

  const { bootstrapDone, lightingRestored } = useShellBootstrap({
    t,
    setUIMode: openIn,
    setActiveSection,
    setHasCompletedOnboarding,
    setOnboardingBootFacts,
    setHueStartConfig,
    restoreLighting: mode.restoreAtBoot,
  });

  useConnectedStripOn(switchLights);
  useFinishedHueOn({
    ready: bootstrapDone && lightingRestored,
    hueConfigured: hueStartConfig !== null,
    hueSwitchedOn,
    hueStreaming,
    switchLights,
  });

  useHueStartConfigSync(setHueStartConfig);
  useFollowMissingHueArea();
  const missingHueArea = useMissingHueArea();

  // The page is set by now. The link that asked for it goes with compact, and focus with it.
  const openFullPage = useCallback(async () => {
    const fromCompact = navigation.get().uiMode === "compact";
    await switchUIMode("full", { errand: true });
    if (fromCompact) focusOpenedPage();
  }, [navigation, switchUIMode]);

  const runSectionChange = useCallback(async (sectionId: SectionId, deviceCategory?: DeviceCategory, stripId?: string) => {
    // Only a notice names a category; every other way in keeps the one open.
    // Set before the switch so the full layout mounts on the target section;
    // CompactLayout ignores it meanwhile.
    navigation.openSection(sectionId, deviceCategory, stripId);
    // CompactLayout ignores `activeSection`, so a deep-link from the banner, a
    // CTA or the tray would set it silently and leave the user staring at the
    // LIGHTS panel. Switch to full first, or the click appears to do nothing: an errand, since
    // only the window button chooses the full window for good.
    if (sectionId !== SECTION_IDS.LIGHTS) {
      await openFullPage();
    }
    try {
      await saveShellState({ lastSection: sectionId });
    } catch (err) {
      console.error("[LumaSync] saveShellState(lastSection) failed:", err);
    }
  }, [navigation, openFullPage]);

  // Every way off the open screen asks its leave guard first — LED Setup holds
  // an unsaved draft that would otherwise unmount without a word.
  const handleSectionChange = useCallback((sectionId: SectionId, deviceCategory?: DeviceCategory, stripId?: string) => {
    // A modal dialog owns the window; a move from anywhere waits until it closes.
    if (isModalOpen()) return Promise.resolve();
    const current = navigation.get();
    // The same section with LED Setup open still leaves LED Setup, and its unsaved draft asks first.
    if (sectionId === current.activeSection && current.ledSetup === null) return runSectionChange(sectionId, deviceCategory, stripId);
    return leaveThen(navigation, () => runSectionChange(sectionId, deviceCategory, stripId));
  }, [navigation, runSectionChange]);

  // LED Setup is a step inside Devices: a strip's layout, opened over its page.
  const handleOpenLedSetup = useCallback((stripId: string | null) => {
    if (isModalOpen()) return Promise.resolve();
    return leaveThen(navigation, async () => {
      navigation.openLedSetup(stripId);
      await openFullPage();
      try {
        await saveShellState({ lastSection: SECTION_IDS.DEVICES });
      } catch (err) {
        console.error("[LumaSync] saveShellState(lastSection) failed:", err);
      }
    });
  }, [navigation, openFullPage]);
  openLedSetupRef.current = handleOpenLedSetup;
  const handleCloseLedSetup = useCallback(() => {
    navigation.requestLeave(() => navigation.closeLedSetup());
  }, [navigation]);

  // Compact never shows the full-only screens, so going there is a leave too.
  const guardedSwitchUIMode = useCallback((nextMode: UIMode, opts?: { errand?: boolean }): Promise<void> => {
    if (isModalOpen()) return Promise.resolve();
    if (nextMode !== "compact") return switchUIMode(nextMode, opts);
    return leaveThen(navigation, async () => {
      // Compact has no LED Setup: leaving for it closes it, so full mode does not reopen it later.
      navigation.closeLedSetup();
      await switchUIMode(nextMode);
      if (!onErrand || navigation.get().uiMode !== "compact") return;
      // The errand is over: the full window opens on Lights next time, not where it led.
      navigation.setActiveSection(SECTION_IDS.LIGHTS);
      await saveShellState({ lastSection: SECTION_IDS.LIGHTS }).catch((err: unknown) => {
        console.error("[LumaSync] saveShellState(lastSection) failed:", err);
      });
    });
  }, [navigation, onErrand, switchUIMode]);

  // A connect the user made with no saved layout points at LED Setup; the user stays put.
  const ledSetupNextPort = useLedSetupPrompt({
    ready: bootstrapDone,
    connected: isConnected,
    hasCalibration: savedCalibration !== undefined,
    onLedSetup: ledSetupOpen,
  });

  const stripIsOn = lights.some((light) => light.kind !== "hue" && light.on);
  const modeGuard = canEnableLedMode(savedCalibration, stripIsOn && localSink !== null);

  const captureStalledNotice = useCaptureStallNotice(
    lightingMode.kind === LIGHTING_MODE_KIND.AMBILIGHT,
  );
  const missingDisplay = useMissingDisplay(lightingMode.kind === LIGHTING_MODE_KIND.AMBILIGHT, t);
  const pictureBlack = usePictureBlackNotice();
  // Sends failing and a stopped worker hold for any lit mode; both clear on the next start or stop.
  const outputHealth = useRuntimeHealth(selectOutputHealth, shallowEqual);

  // What the mode controls read, published to the sections through the
  // lighting store. Each section selects its own slice of it.
  const lightingControlState = {
    lightingMode,
    isModeTransitioning,
    modeLockReason:
      modeGuard.reason === MODE_GUARD_REASONS.CALIBRATION_REQUIRED
        ? modeGuard.reason
        : null,
    hueHeldOutReason: mode.hueHeldOutReason,
    forApp: mode.forApp,
    endedTestRun: mode.endedTestRun,
    calibration: savedCalibration,
    localSink,
    bootstrapDone,
  };
  // Fresh closures are fine: the provider hands the sections stable wrappers.
  const lightsOff = lightingMode.kind === LIGHTING_MODE_KIND.OFF;
  const lightingControlActions = {
    changeMode: (next: LightingModeConfig, scene?: ScenePlay) => {
      void handleLightingModeChange(next, scene);
    },
    switchLight: ({ id }: Pick<Light, "id">, on: boolean) => switchLights({ [id]: on }),
    // Off with nothing running, the stream is one that an Off did not end: that is asked for again, and the
    // user's own word on Hue stays.
    stopHue: () => (lightsOff ? handleLightingModeChange({ kind: LIGHTING_MODE_KIND.OFF }) : switchLights({ [HUE_LIGHT_ID]: false })),
  };
  const navigationActions = {
    goToSection: handleSectionChange,
    openLedSetup: handleOpenLedSetup,
    closeLedSetup: handleCloseLedSetup,
    switchUIMode: guardedSwitchUIMode,
  };

  // Persists the flag and unmounts the guide on the next render. Called when
  // the last step's guard holds, and by the notice's "Skip setup guide".
  const handleOnboardingComplete = useCallback(() => {
    setHasCompletedOnboarding(true);
    void saveShellState({ hasCompletedOnboarding: true }).catch((err) => {
      console.error("[LumaSync] saveShellState(hasCompletedOnboarding) failed:", err);
    });
  }, []);

  const lightingRunning = !lightsOff && lights.some(({ state }) => state === LIGHT_STATE.LIT);
  const onboardingGuards: OnboardingGuardSnapshot = {
    // One that is switched off is there: nothing has to be added.
    hasReachableOutput: localSink !== null || hueReachable || hueSessionActive || noneIsOn(lights),
    hasLocalOutput: stripSeen,
    hasSavedCalibration: stripMeasured,
    hasLightingRun: onboardingBoot.hasRunLighting || lightingRunning,
  };
  const onboarding = useOnboardingStep({
    hasCompleted: hasCompletedOnboarding,
    guards: onboardingGuards,
    // The launch restore runs the saved mode, which is the last step's guard.
    guardsLoaded: bootstrapDone && lightingRestored,
    reachabilityPending: hueStartConfig !== null && hueProbe.verdict === null && !hueSessionActive,
    outputRemembered: onboardingBoot.outputRemembered,
    restartKey: onboardingRestartKey,
    onComplete: handleOnboardingComplete,
  });

  // Nothing to bring back when every guard already holds: the guide would
  // complete again on its first render, and the button would seem dead.
  const restartSetupGuide = (): SetupGuideRestartResult => {
    if (settleStep(INITIAL_ONBOARDING_STEP, onboardingGuards) === ONBOARDING_STEPS.COMPLETE) return "alreadyDone";
    setHasCompletedOnboarding(false);
    setOnboardingRestartKey((key) => key + 1);
    void saveShellState({ hasCompletedOnboarding: false }).catch((err) => {
      console.error("[LumaSync] saveShellState(hasCompletedOnboarding=false) failed:", err);
    });
    return "shown";
  };

  // The same inputs the layouts gate the mode buttons on, so the notice that
  // explains a dim button can never disagree with it.
  const availability = outputAvailability({
    lights,
    localOutputConnected: localSink !== null,
    hueConfigured: hueStartConfig !== null,
    hueReachable: hueReachable || hueSessionActive,
    hueProbeVerdict: hueProbe.verdict,
    bootstrapDone,
  });
  // A strip that opens says so in its own row, and is there before a line about it could be read.
  const outputCheckingDue = useLateFlag(availability === "checking" && !isStripOnItsWay(lights), 800);

  // Global keyboard shortcuts — the behaviour behind every `<kbd>` badge in
  // `KEYBIND_REGISTRY`. The hook is disabled during a UI-mode fade: firing
  // ⌥1/⌥2/⌥3 mid-transition is what produced the "ghost mode flash". A mode
  // shortcut is off wherever its button is; the gate matches the mode strips.
  // Never Off: a choice can wait many seconds on a Hue bridge, and Off is what
  // ends it.
  const isModeKindDisabled = (kind: LightingModeKind) =>
    kind !== LIGHTING_MODE_KIND.OFF &&
    (isModeTransitioning ||
      availability !== "ready" ||
      modeGuard.reason === MODE_GUARD_REASONS.CALIBRATION_REQUIRED);
  useTrayFailureNotification(mode.lastOutcome, localSink?.transport ?? null);
  const ambilightDisabled = isModeKindDisabled(LIGHTING_MODE_KIND.AMBILIGHT);
  // Read at press time through the hook's ref, so fresh closures cost nothing.
  const keybindHandlers: KeybindHandlers = {
    // ⌘, / Ctrl+, is the canonical open-settings shortcut on all three
    // platforms; the section change switches compact to full itself.
    [KEYBIND_ACTIONS.OPEN_SETTINGS]: () => void handleSectionChange(SECTION_IDS.SYSTEM),
    ...modeKeybindHandlers(lightingControlActions.changeMode, isModeKindDisabled),
  };
  useGlobalKeybinds(keybindHandlers, { disabled: !isContentVisible });
  useUiZoom({ disabled: !isContentVisible, onZoom: applyUiZoom });

  useCapturePermissionRecheck(
    mode.startFailedNotice?.bucket === CAPTURE_FAILURE_BUCKET.PERMISSION,
    mode.clearCapturePermissionNotice,
  );

  // Stable, so the memoised notices below need not change identity every render
  // just because a handler closure did.
  const noticeHandlers = useStableHandlers<ShellNoticeHandlers>({
    openCaptureSettings: () => void openScreenCaptureSettings(),
    // What runs can be an app's light: chosen, its mode would be saved as the user's.
    restartLighting: () => void handleLightingModeChange({ kind: lightingMode.kind }, { level: null, adjusts: true }),
    useDisplay: (id) =>
      void chooseCaptureDisplay(id).catch((err) => {
        console.error("[LumaSync] the notice could not choose the capture display:", err);
      }),
    openDevices: (category) => void handleSectionChange(SECTION_IDS.DEVICES, category),
    openLight: (light) => void openLight(navigationActions, light),
    openLedSetup: () => void handleOpenLedSetup(null),
    openLights: () => void handleSectionChange(SECTION_IDS.LIGHTS),
    retryHueProbe: hueProbe.retry,
    retryHueStop: () => void lightingControlActions.stopHue(),
    completeOnboarding: handleOnboardingComplete,
    // The kind alone, as ⌥2 does: Rust keeps the last Ambilight settings.
    turnOnAmbilight: () => lightingControlActions.changeMode(modeKind(LIGHTING_MODE_KIND.AMBILIGHT).config({})),
    retryUpdateCheck: () => void checkForUpdates(),
    turnOnLight: (id) => void switchLights({ [id]: true }),
    hideStripOffNotice: () => void setPreference("hideStripOffNotice", true),
  });
  // Bound, not merely selected: every fresh install starts with `usb` selected.
  const localTargetConfigured = localSink !== null;
  const localTransport = localSink?.transport ?? null;
  const settingsWriteFailing = useShellStateWriteFailing();
  const stripOffHidden = usePreference("hideStripOffNotice");
  const offStrips = useLightRows(selectOffStrips, sameRows);
  // Rust says that such a port is there, and not which light it is. One left unnamed is no news.
  const stripOffLight =
    mode.stripOffNotice && !stripOffHidden
      ? (offStrips.find(({ port }) => ports.some(({ portName }) => portName === port))?.id ?? null)
      : null;
  const hasLight = lights.length > 0;
  const hueReadyNotice = useHueReadyNotice({
    lights,
    leftOut: lightsOff ? null : mode.hueHeldOutReason,
    changing: mode.isChanging,
  });
  // A strip reads as gone until its port is listed, and the event that says more comes a moment after.
  const lightFaultsDue = useLateFlag(lights.some(({ tone }) => tone === "fault"), 800);
  const noticeCandidates = useMemo(
    () =>
      buildShellNotices(
        {
          uiMode: currentMode,
          activeSection,
          ledSetupOpen,
          availability,
          outputCheckingDue,
          hueProbeGaveUp: hueProbe.gaveUp,
          hueProbeChecking,
          // Before boot the saved calibration is simply unread, not missing.
          calibrationRequired: bootstrapDone && modeGuard.reason === MODE_GUARD_REASONS.CALIBRATION_REQUIRED,
          startFailure: mode.startFailedNotice,
          captureStalled: captureStalledNotice,
          missingDisplay,
          pictureBlack,
          outputFailing: outputHealth.outputFailureCode,
          workerStopped: outputHealth.workerStopped,
          wledLengthMismatch: mode.wledLengthMismatchNotice,
          stopFailedTargets: mode.stopFailedNotice,
          previewOpenFailure: previewOpenNotice,
          hueLeftOut: mode.hueLeftOutNotice,
          hueReady: hueReadyNotice,
          hueNotStarted: mode.hueNotStartedNotice,
          usbLeftOut: mode.usbLeftOutNotice,
          hueBootRetry: mode.bootHueRetryNotice,
          usbHeldOut: mode.usbHeldOutNotice,
          stripOff: stripOffLight,
          switchedOff,
          switchNotSaved,
          noLightOn: mode.noLightOnNotice,
          hueSelected: hueIsOn,
          hueColorNotice,
          lights,
          lightFaultsDue,
          lightsOff,
          missingHueArea,
          onboardingStep: onboarding.step,
          onboardingPending: onboarding.pending,
          ambilightReady: !ambilightDisabled,
          modeTransitioning: isModeTransitioning,
          ledSetupNext: ledSetupNextPort,
          localTargetConfigured,
          localTransport,
          settingsWriteFailing,
          updateCheckFailed: updateCheckFailedNotice,
          updateChecking: updaterStatus === "checking",
        },
        noticeHandlers,
        t,
      ),
    [
      currentMode,
      activeSection,
      ledSetupOpen,
      availability,
      outputCheckingDue,
      hueProbe.gaveUp,
      hueProbeChecking,
      bootstrapDone,
      modeGuard.reason,
      mode.startFailedNotice,
      captureStalledNotice,
      missingDisplay,
      pictureBlack,
      outputHealth,
      mode.wledLengthMismatchNotice,
      mode.stopFailedNotice,
      previewOpenNotice,
      mode.hueLeftOutNotice,
      hueReadyNotice,
      mode.hueNotStartedNotice,
      mode.usbLeftOutNotice,
      mode.bootHueRetryNotice,
      mode.usbHeldOutNotice,
      stripOffLight,
      switchedOff,
      switchNotSaved,
      mode.noLightOnNotice,
      hueIsOn,
      hueColorNotice,
      lights,
      lightFaultsDue,
      lightsOff,
      missingHueArea,
      onboarding.step,
      onboarding.pending,
      ambilightDisabled,
      isModeTransitioning,
      ledSetupNextPort,
      localTargetConfigured,
      localTransport,
      settingsWriteFailing,
      updateCheckFailedNotice,
      updaterStatus,
      noticeHandlers,
      t,
    ],
  );
  // In the tray nobody can read a notice, so none may time out there: an event
  // raised or expiring while hidden is kept until the window is back.
  const windowVisible = useWindowVisible();
  // Closed to the tray, LED Setup is on no screen and draws nothing.
  useHoldPreview(ledSetupOpen && windowVisible);
  useHoldAppLights(windowVisible && currentMode === "full" && activeSection === SECTION_IDS.LIGHTS);
  const pageOfLight = useStoreSelector(navigation, (state) => lightOnScreen(state, lights));
  // The tray's mode group greys the modes these buttons hold back.
  useTrayIntegration({
    lockedModes: MODE_KIND_ORDER.filter(isModeKindDisabled),
    previewAvailable: hasLight,
    lights,
    openLight: windowVisible ? pageOfLight : null,
  });
  useTrayPlace(navigationActions, lights);
  const noticeQueue = useShellNoticeQueue(noticeCandidates, {
    suppressed: updateModalShown || !windowVisible,
    view: noticeView,
    said: saidOnScreen,
  });

  // The full window has no bar at its foot: its pages reach the edge, and Outputs says how the lights are.
  const bottomBarHeight = currentMode === "compact" ? lightsBarHeightPx(lights) : 0;
  // Read as the mode changes, which renders this; `useUIMode` skips its waits by the same answer.
  const stillModeSwitch = prefersReducedMotion();

  return (
    <NavigationProvider store={navigation} actions={navigationActions}>
      <LightingControlProvider state={lightingControlState} actions={lightingControlActions}>
        <HueShellStatusProvider status={hueShellStatus}>
        <LightsProvider lights={lights}>
        <SetupGuideProvider actions={{ restart: restartSetupGuide }}>
        {/* Custom cross-platform title bar. Sits above everything. Handles
            native drag + double-click zoom, hosts the compact-mode toggle, and
            (on Windows/Linux) draws custom min/max/close buttons since native
            decorations are disabled there. See TitleBar.tsx for details. */}
        <TitleBar
          uiMode={currentMode}
          onErrand={onErrand}
          onSwitchUIMode={guardedSwitchUIMode}
          activeSection={activeSection}
          onSectionChange={(id) => void handleSectionChange(id)}
          navLocked={modalOpen}
          extra={<UpdateStatusItem />}
          screenSwitch={
            // On, it is the way out, whatever became of the lights.
            hasLight || previewOn ? (
              <ScreenSwitch compact={currentMode === "compact"} held={ledSetupOpen} onOpenFailed={reportPreviewOpenFailure} />
            ) : undefined
          }
        />

        {/* Persistent dark backdrop so the space between the fade-out and
            fade-in phases blends with the layout background instead of
            revealing the desktop. Offset by the title bar at the top and
            compact's lights bar at the bottom so neither overlaps the content slot. */}
        <div
          className="fixed right-0 left-0 overflow-hidden"
          style={{
            top: "var(--lm-titlebar-h)",
            bottom: `${bottomBarHeight}px`,
            background: "var(--lm-bg)",
          }}
        >
          {/*
           * Single content slot — sequential fade-out → window resize →
           * fade-in, orchestrated by `useUIMode`. Running the resize while
           * the content is at opacity 0 removes the progressive-clipping
           * artifact that a parallel cross-fade produced when slot pinning
           * forced the incoming layout to overflow the still-animating
           * window. Easing matches `easeOutCubic` in `animateWindowRect`
           * so the three phases read as one continuous motion.
           */}
          {/* A flex column, not a block: the layout sizes itself to 100% of this
              box, so an in-flow banner above it pushed exactly its own height off
              the bottom, past the layout's own scroll container. See
              docs/architecture/ui-and-shell.md. */}
          <div
            ref={contentRef}
            className={`absolute inset-0 flex flex-col ${
              isContentVisible ? "" : "pointer-events-none"
            }`}
            style={{
              opacity: isContentVisible ? 1 : 0,
              // The recede-and-settle is deliberate: with a matched backdrop it
              // reads as a breathe rather than as content vanishing.
              // `scale(1)` stays at rest: it is the containing block the content's
              // fixed-position menus and dialogs are placed against.
              transform: isContentVisible || stillModeSwitch ? "scale(1)" : "scale(0.985)",
              // The filter and the layer hint only while the content is leaving or
              // arriving: held at rest they made a native resize (the zoom) redraw a
              // window-sized filtered layer on every frame, and the edges lagged.
              filter: isContentVisible || stillModeSwitch ? "none" : "blur(6px)",
              transformOrigin: "center center",
              willChange: isContentVisible ? "auto" : "opacity, transform, filter",
              transitionProperty: "opacity, transform, filter",
              transitionDuration: stillModeSwitch ? "0ms" : `${UI_MODE_FADE_DURATION_MS}ms`,
              transitionTimingFunction: UI_MODE_FADE_TIMING,
            }}
          >
            <ShellNoticeSlot
              variant={currentMode}
              queue={noticeQueue}
              suppressed={updateModalShown}
              holdSpace={onboarding.pending || !bootstrapDone}
            />
            <div className="min-h-0 flex-1">
              {/* No props: everything reaches the sections through the stores,
                  so a render of this shell stops at the memo. */}
              <SettingsLayout />
            </div>
          </div>
        </div>
        {currentMode === "compact" ? <LightsBar /> : null}
        <ShellNoticeAnnouncer queue={noticeQueue} />
        {/* After the notices, and above them: the modal owns the screen, and the
            queue waits under it, inert and outside its focus trap. */}
        <UpdateModalHost />
        </SetupGuideProvider>
        </LightsProvider>
        </HueShellStatusProvider>
      </LightingControlProvider>
    </NavigationProvider>
  );
}

/**
 * The updater sits above the shell, so a download's progress events re-render
 * the provider and the modal and stop there.
 */
function App() {
  return (
    <UpdaterProvider>
      <Shell />
    </UpdaterProvider>
  );
}

export default App;

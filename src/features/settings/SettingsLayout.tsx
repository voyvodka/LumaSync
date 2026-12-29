import { memo, useEffect, useCallback, useState, Suspense, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SECTION_IDS, SECTION_ORDER, type SectionId, type UIMode } from "@/shared/contracts/shell";
import { preloadableComponent } from "@/shared/lib/preloadableComponent";
import { shallowEqual } from "@/shared/lib/store";
import { isHueOn, kindOf } from "@/features/lights/model/lights";
import { lightViewOf } from "@/features/lights/model/lightState";
import { primaryStripRow } from "@/features/lights/model/stripRows";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { useLights, useLightsReader, useOpenLight } from "@/features/lights/state/lights";
import { useLightRows } from "@/features/lights/state/lightsStore";
import { LightsPage } from "@/features/lights/ui/LightsPage";
import type { SetupPageProps } from "@/features/setup/ui/SetupPage";
import type { LightRow } from "@/shared/contracts/lights";
import { buildDiagnostics } from "./ui/diagnostics";
import { detectOsName } from "./ui/helpLinks";
import { useSavedWledReader } from "../device/useSavedWledReader";
import { getPreference } from "../persistence/preferences";
import { APP_NAME, APP_VERSION } from "@/shared/constants/app";
import {
  useLightingActions,
  useLightingControlReader,
  useLightingControlState,
  type LightingControlState,
} from "../mode/state/lightingControl";
import {
  useNavigationActions,
  useNavigationState,
  useLedSetupCloser,
  useVisibleDeviceCategoryReporter,
  type NavigationState,
} from "../shell/navigationStore";
import { useUpdaterActions, useUpdaterState, type UpdaterSnapshot } from "../updater/UpdaterProvider";
import { useHueShellStatus, useHueShellStatusReader, type HueShellStatus } from "../hue/state/hueShellStatus";
import { LightsCompact } from "@/features/lights/ui/LightsCompact";
import { SECTION_PANEL_ID } from "../shell/TitleBar";
import { CalibrationPanel, preloadCalibrationPanel } from "../calibration/ui/CalibrationPanel";
import type { LedSetupTarget } from "@/features/device/ui/DevicesPage";
import { useCapturedDisplayName } from "../calibration/state/useCapturedDisplays";
import type { RoomMapSurfaceProps } from "@/features/room-map/ui/RoomMapSurface";

// The full-only sections are split out, all but Lights, which full mode opens on,
// so the compact window never parses them (LED Setup's is in its own panel). See
// docs/architecture/ui-and-shell.md, "Per-window bundles".
const DevicesPage = preloadableComponent("DevicesPage", () =>
  import("@/features/device/ui/DevicesPage").then((m) => m.DevicesPage),
);
/** Lights without a light. A set-up user never loads it from here. */
const SetupPage = preloadableComponent<SetupPageProps>("SetupPage", () =>
  import("@/features/setup/ui/SetupPage").then((m) => m.SetupPage),
);
const SettingsPage = preloadableComponent("SettingsPage", () => import("./ui/SettingsPage").then((m) => m.SettingsPage));
const RoomMapSurface = preloadableComponent<RoomMapSurfaceProps>("RoomMapSurface", () =>
  import("@/features/room-map/ui/RoomMapSurface").then((m) => m.RoomMapSurface),
);

/** Warms the full-only chunks once full mode has painted, so a tab switch rarely meets the fallback. */
function useFullOnlySectionPreload(uiMode: UIMode) {
  useEffect(() => {
    if (uiMode !== "full") return;
    const preloadAll = () => {
      for (const id of SECTION_ORDER) sectionEntry(id).preload?.();
    };
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(preloadAll, { timeout: 1000 });
      return () => window.cancelIdleCallback(handle);
    }
    const handle = window.setTimeout(preloadAll, 200);
    return () => window.clearTimeout(handle);
  }, [uiMode]);
}

/** Blank on purpose: a local chunk resolves in milliseconds, and a spinner would only flash. */
function SectionPlaceholder() {
  return <div className="h-full" aria-busy="true" data-testid="section-loading" />;
}

// Every panel below is memoised and reads its own slices, so a change only one
// of them shows re-renders that one alone. See docs/architecture/ui-and-shell.md,
// "Shell state reaches sections through stores".

const selectLayoutNavigation = (state: NavigationState) => ({
  uiMode: state.uiMode,
  activeSection: state.activeSection,
});

const selectLighting = (state: LightingControlState) => state;
const selectHue = (status: HueShellStatus) => ({
  configured: status.configured,
  reachable: status.reachable,
  probeVerdict: status.probeVerdict,
});

const areRowsRead = (rows: readonly LightRow[] | null) => rows !== null;

const LightsPanel = memo(function LightsPanel() {
  const lighting = useLightingControlState(selectLighting);
  const hue = useHueShellStatus(selectHue, shallowEqual);
  const { changeMode, switchLight } = useLightingActions();
  const lights = useLights();
  const openLight = useOpenLight();
  const { goToSection } = useNavigationActions();
  const addLight = useCallback(() => void goToSection(SECTION_IDS.DEVICES, "add"), [goToSection]);
  const openHue = useCallback(() => void goToSection(SECTION_IDS.DEVICES, "hue"), [goToSection]);
  const openRoom = useCallback(() => void goToSection(SECTION_IDS.ROOM_MAP), [goToSection]);
  // Without a light there is nothing to set: the page is the list that adds one. It stays while a light it
  // is adding is not done, though that is in the list by then.
  const rowsRead = useLightRows(areRowsRead);
  const [setupInHand, setSetupInHand] = useState(false);
  if (rowsRead && (lights.length === 0 || setupInHand)) return <SetupPage.Component onInHand={setSetupInHand} />;
  return (
    <div className="h-full overflow-hidden">
      <LightsPage
        lights={lights}
        mode={lighting.lightingMode}
        localOutputConnected={lighting.localSink !== null}
        hueConfigured={hue.configured}
        bootstrapDone={lighting.bootstrapDone}
        hueReachable={hue.reachable}
        hueProbeVerdict={hue.probeVerdict}
        isModeTransitioning={lighting.isModeTransitioning}
        onModeChange={changeMode}
        onSwitchLight={switchLight}
        onAddOutput={addLight}
        onOpenHue={openHue}
        onOpenLight={openLight}
        onOpenRoom={openRoom}
      />
    </div>
  );
});

const selectDeviceCategoryRequest = (state: NavigationState) => state.deviceCategoryRequest;
const selectLedSetup = (state: NavigationState) => state.ledSetup;

const DevicesPanel = memo(function DevicesPanel() {
  const categoryRequest = useNavigationState(selectDeviceCategoryRequest);
  const reportVisibleCategory = useVisibleDeviceCategoryReporter();
  const { goToSection, openLedSetup, closeLedSetup } = useNavigationActions();
  const { switchLight, stopHue } = useLightingActions();
  const openRoomMap = useCallback(() => void goToSection(SECTION_IDS.ROOM_MAP), [goToSection]);
  const ledSetup = useNavigationState(selectLedSetup);
  const closeLedSetupNow = useLedSetupCloser();
  const capturedDisplay = useCapturedDisplayName();
  const openStripLayout = useCallback((stripId: string) => void openLedSetup(stripId), [openLedSetup]);
  const renderLedSetup = useCallback(
    (target: LedSetupTarget) => <CalibrationPanel target={target} onBack={closeLedSetup} />,
    [closeLedSetup],
  );
  return (
    <div className="h-full overflow-hidden">
      <DevicesPage.Component
        onNavigateToRoomMap={openRoomMap}
        onNavigateToLedSetup={openStripLayout}
        ledSetup={ledSetup}
        renderLedSetup={renderLedSetup}
        onLedSetupStripGone={closeLedSetupNow}
        capturedDisplay={capturedDisplay}
        onSwitchLight={switchLight}
        onStopHue={stopHue}
        categoryRequest={categoryRequest}
        onVisibleCategoryChange={reportVisibleCategory}
      />
    </div>
  );
});

const selectLocalOutputConnected = (state: LightingControlState) => state.localSink !== null;
const selectHueSessionActive = (status: HueShellStatus) => status.streaming || status.reconnecting;
const selectBrandLit = (rows: readonly LightRow[] | null) => (rows ?? []).some((row) => kindOf(row) === "brand" && lightViewOf(row).tone === "lit");
const selectCheckingForUpdates = (snapshot: UpdaterSnapshot) => snapshot.state.status === "checking";
const selectUpToDateAt = (snapshot: UpdaterSnapshot) => snapshot.upToDateAt;
const selectCheckedAt = (snapshot: UpdaterSnapshot) => snapshot.checkedAt;

const SystemPanel = memo(function SystemPanel() {
  const { i18n } = useTranslation();
  const localOutputConnected = useLightingControlState(selectLocalOutputConnected);
  const hueActive = useHueShellStatus(selectHueSessionActive);
  const brandLit = useLightRows(selectBrandLit);
  // Read at the press, not subscribed to: the panel must not re-render for state it never draws.
  const readLighting = useLightingControlReader();
  const readHue = useHueShellStatusReader();
  const readLights = useLightsReader();
  const readWled = useSavedWledReader();
  const readDiagnostics = useCallback(() => {
    const lighting = readLighting();
    return buildDiagnostics({
      appName: APP_NAME,
      appVersion: APP_VERSION,
      os: detectOsName(),
      channel: getPreference("updateChannel"),
      mode: lighting.lightingMode.kind,
      lights: readLights(),
      localSink: lighting.localSink,
      wled: lighting.localSink?.transport === "wled" ? readWled(lighting.localSink.id) : undefined,
      calibration: lighting.calibration,
      tape: primaryStripRow(lightsStore.store.get().snapshot?.lights ?? [])?.tape,
      hue: readHue(),
      uiZoom: getPreference("uiZoom"),
      motion: getPreference("motion"),
      language: i18n?.language ?? "en",
    });
  }, [readLighting, readHue, readLights, readWled, i18n]);
  const isCheckingForUpdates = useUpdaterState(selectCheckingForUpdates);
  const upToDateAt = useUpdaterState(selectUpToDateAt);
  const lastCheckedAt = useUpdaterState(selectCheckedAt);
  const { checkForUpdates, devSetState } = useUpdaterActions();
  return (
    <div className="h-full overflow-hidden">
      <SettingsPage.Component
        onCheckForUpdates={checkForUpdates}
        isCheckingForUpdates={isCheckingForUpdates}
        upToDateAt={upToDateAt}
        lastCheckedAt={lastCheckedAt}
        devSetUpdaterState={devSetState}
        localOutputConnected={localOutputConnected}
        hueActive={hueActive}
        brandLit={brandLit}
        readDiagnostics={readDiagnostics}
      />
    </div>
  );
});

const selectRoomMapHue = (status: HueShellStatus) => ({
  reachable: status.reachable,
  configured: status.configured,
  probeVerdict: status.probeVerdict,
});

const RoomMapPanel = memo(function RoomMapPanel() {
  const hueIsOn = isHueOn(useLights());
  const hue = useHueShellStatus(selectRoomMapHue, shallowEqual);
  const { goToSection, openLedSetup } = useNavigationActions();
  const openDevices = useCallback(() => void goToSection(SECTION_IDS.DEVICES), [goToSection]);
  const openHue = useCallback(() => void goToSection(SECTION_IDS.DEVICES, "hue"), [goToSection]);
  const openStripLayout = useCallback((stripId: string | null) => void openLedSetup(stripId), [openLedSetup]);
  return (
    <div className="h-full overflow-hidden">
      <RoomMapSurface.Component
        onNavigateToDevices={openDevices}
        onNavigateToHue={openHue}
        onOpenLedSetup={openStripLayout}
        hueReachable={hue.reachable}
        hueIsOn={hueIsOn}
        hueConfigured={hue.configured}
        hueProbeVerdict={hue.probeVerdict}
      />
    </div>
  );
});

export interface SectionEntry {
  render: () => ReactNode;
  /** Warms a split-out chunk; set for the full-only sections that are lazy. */
  preload?: () => void;
}

/** One row per section: a new `SectionId` fails to compile until it has a panel. */
export const SECTION_REGISTRY = {
  [SECTION_IDS.LIGHTS]: {
    render: () => <LightsPanel />,
  },
  [SECTION_IDS.DEVICES]: {
    render: () => <DevicesPanel />,
    // LED Setup opens over Devices: its chunk and first reads are warmed with it.
    preload: () => {
      DevicesPage.preload();
      preloadCalibrationPanel();
    },
  },
  [SECTION_IDS.SYSTEM]: {
    render: () => <SystemPanel />,
    preload: SettingsPage.preload,
  },
  [SECTION_IDS.ROOM_MAP]: {
    render: () => <RoomMapPanel />,
    preload: RoomMapSurface.preload,
  },
} satisfies Record<SectionId, SectionEntry>;

function sectionEntry(id: SectionId): SectionEntry {
  return SECTION_REGISTRY[id];
}

export const SettingsLayout = memo(function SettingsLayout() {
  const { t } = useTranslation();
  const { uiMode, activeSection } = useNavigationState(selectLayoutNavigation, shallowEqual);
  useFullOnlySectionPreload(uiMode);

  // ── Compact mode ──────────────────────────────────────────────────────
  if (uiMode === "compact") {
    return <LightsCompact />;
  }

  // ── Full mode ─────────────────────────────────────────────────────────
  return (
    <div className="relative flex h-full w-full flex-col overflow-hidden" data-testid="full-layout" style={{ background: "var(--lm-bg)", color: "var(--lm-ink)" }}>
      {/* Main content */}
      <main
        id={SECTION_PANEL_ID}
        className="min-h-0 min-w-0 flex-1 overflow-hidden outline-none"
        role="main"
        // A link in compact puts focus here: its name says which page opened, and Tab goes on into it.
        aria-label={t(`settings:nav.sections.${activeSection}`)}
        tabIndex={-1}
      >
        <Suspense fallback={<SectionPlaceholder />}>
          {sectionEntry(activeSection).render()}
        </Suspense>
      </main>
    </div>
  );
});

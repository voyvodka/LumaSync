// The four shell stores for a test that renders SettingsLayout or a panel
// without App. Every store is driven from outside the rendered tree, so a
// test can move one and count who re-renders.

import { act, render, type RenderResult } from "@testing-library/react";
import { useState, type ReactElement, type ReactNode } from "react";
import { vi } from "vitest";

import {
  HueShellStatusProvider,
  type HueShellStatus,
} from "@/features/hue/state/hueShellStatus";
import { LightsProvider } from "@/features/lights/state/lights";
import type { Light } from "@/features/lights/model/lights";
import {
  LightingControlProvider,
  type LightingControlActions,
  type LightingControlState,
} from "@/features/mode/state/lightingControl";
import {
  createNavigationStore,
  NavigationProvider,
  type NavigationActions,
  type NavigationState,
  type NavigationStore,
} from "@/features/shell/navigationStore";
import {
  UpdaterStoreProvider,
  type UpdaterActions,
  type UpdaterSnapshot,
} from "@/features/updater/UpdaterProvider";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { createStore, type Store } from "@/shared/lib/store";

export const DEFAULT_LIGHTING_STATE: LightingControlState = {
  lightingMode: { kind: "off" },
  outputTargets: ["usb"],
  isModeTransitioning: false,
  modeLockReason: null,
  hueHeldOutReason: null,
  endedTestRun: 0,
  calibration: undefined,
  localSink: null,
  bootstrapDone: true,
  lightingRestored: true,
};

/** A paired, reachable bridge with nothing streaming. */
export const DEFAULT_HUE_STATUS: HueShellStatus = {
  configured: true,
  reachable: true,
  probeVerdict: "reachable",
  streaming: false,
  reconnecting: false,
  streamFailed: false,
};

/** The strip and the Hue area of a set-up user, both lit. */
export const DEFAULT_LIGHTS: readonly Light[] = [
  { id: "strip-1", kind: "usb", name: null, state: "lit", on: true, target: "usb", page: "strips", sink: null, leds: 164 },
  { id: "hue", kind: "hue", name: null, state: "lit", on: true, target: "hue", page: "hue", sink: null, leds: null },
];

export interface ShellTestOptions {
  navigation?: Partial<NavigationState>;
  lighting?: Partial<LightingControlState>;
  hue?: Partial<HueShellStatus>;
  lights?: readonly Light[];
  lightingActions?: Partial<LightingControlActions>;
  navigationActions?: Partial<NavigationActions>;
  updater?: Partial<UpdaterSnapshot>;
  updaterActions?: Partial<UpdaterActions>;
}

export interface ShellTestControls {
  navigation: NavigationStore;
  updater: Store<UpdaterSnapshot>;
  lightingActions: LightingControlActions;
  navigationActions: NavigationActions;
  updaterActions: UpdaterActions;
  /** A new lighting snapshot, as App publishes one after a runtime revision. */
  setLighting: (patch: Partial<LightingControlState>) => void;
  /** A new Hue status, as App publishes one after a health snapshot. */
  setHue: (patch: Partial<HueShellStatus>) => void;
  setLights: (lights: readonly Light[]) => void;
  /** New props for the tree under the stores, as App re-rendering it would pass. */
  rerenderUi: (ui: ReactElement) => void;
}

export function renderWithShellStores(
  ui: ReactElement,
  options: ShellTestOptions = {},
): RenderResult & ShellTestControls {
  const navigation = createNavigationStore();
  navigation.set({ ...navigation.get(), activeSection: SECTION_IDS.LIGHTS, ...options.navigation });
  const updater = createStore<UpdaterSnapshot>({
    state: { status: "idle" },
    isModalOpen: false,
    checkFailedNotice: null,
    upToDateAt: null,
    checkedAt: null,
    ...options.updater,
  });
  const lightingActions: LightingControlActions = {
    changeMode: vi.fn(),
    changeOutputTargets: vi.fn(),
    stopHueOutput: vi.fn(async () => {}),
    restartHueOutput: vi.fn<LightingControlActions["restartHueOutput"]>(async () => "OUTPUTS_APPLIED"),
    saveCalibration: vi.fn(),
    ...options.lightingActions,
  };
  const navigationActions: NavigationActions = {
    goToSection: vi.fn(async () => {}),
    switchUIMode: vi.fn(async () => {}),
    openLedSetup: vi.fn<NavigationActions["openLedSetup"]>(async () => {}),
    closeLedSetup: vi.fn<NavigationActions["closeLedSetup"]>(),
    ...options.navigationActions,
  };
  const updaterActions: UpdaterActions = {
    checkForUpdates: vi.fn(async () => {}),
    checkForUpdatesInBackground: vi.fn(async () => "done" as const),
    downloadAndInstall: vi.fn(async () => {}),
    dismiss: vi.fn(),
    showUpdate: vi.fn<() => void>(),
    devSetState: vi.fn(),
    ...options.updaterActions,
  };

  let setLightingState: (next: (prev: LightingControlState) => LightingControlState) => void = () => {};
  let setLightsState: (next: readonly Light[]) => void = () => {};
  let setHueState: (next: (prev: HueShellStatus) => HueShellStatus) => void = () => {};

  // `children` is created once, outside this component, so a harness render
  // reaches the tree only through the stores — the same boundary App has.
  function Harness({ children }: { children: ReactNode }) {
    const [lighting, setLighting] = useState<LightingControlState>({
      ...DEFAULT_LIGHTING_STATE,
      ...options.lighting,
    });
    setLightingState = setLighting;
    const [hue, setHue] = useState<HueShellStatus>({ ...DEFAULT_HUE_STATUS, ...options.hue });
    setHueState = setHue;
    const [lights, setLights] = useState(options.lights ?? DEFAULT_LIGHTS);
    setLightsState = setLights;
    return (
      <UpdaterStoreProvider store={updater} actions={updaterActions}>
        <NavigationProvider store={navigation} actions={navigationActions}>
          <LightingControlProvider state={lighting} actions={lightingActions}>
            <HueShellStatusProvider status={hue}>
              <LightsProvider lights={lights}>{children}</LightsProvider>
            </HueShellStatusProvider>
          </LightingControlProvider>
        </NavigationProvider>
      </UpdaterStoreProvider>
    );
  }

  const result = render(<Harness>{ui}</Harness>);
  return {
    ...result,
    navigation,
    updater,
    lightingActions,
    navigationActions,
    updaterActions,
    setLighting: (patch) => {
      act(() => setLightingState((prev) => ({ ...prev, ...patch })));
    },
    setHue: (patch) => {
      act(() => setHueState((prev) => ({ ...prev, ...patch })));
    },
    setLights: (next) => {
      act(() => setLightsState(next));
    },
    rerenderUi: (next) => {
      result.rerender(<Harness>{next}</Harness>);
    },
  };
}

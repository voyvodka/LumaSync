// Shared harness for the App.*.test.tsx files: the module mocks every one of
// them installs, the lighting backend they drive, and the fixtures. Each test
// file registers the mocks itself (`vi.mock` is hoisted per file) with a
// factory that returns the matching `mock*` export below.
//
// Nothing here may import a module those files mock: the factories import this
// file, and a mocked module reached from here would wait on its own factory.

import { act, screen, waitFor } from "@testing-library/react";
import { memo, useReducer } from "react";
import { expect, vi } from "vitest";

import {
  useLightingActions,
  useLightingControlState,
  type LightingControlActions,
} from "@/features/mode/state/lightingControl";
import { useLeaveGuardRegistrar, useNavigationActions, useNavigationState, type NavigationActions } from "@/features/shell/navigationStore";
import { useHueShellStatus } from "@/features/hue/state/hueShellStatus";
import { useLights } from "@/features/lights/state/lights";
import { useSetupGuideActions, type SetupGuideActions } from "@/features/onboarding/state/setupGuideControl";
import { runtimeStatus } from "@/features/hue/__tests__/fakeHueHealth";
import {
  DEVICE_COMMANDS,
  type DrivenOutputRef,
  type LocalOutputsSnapshot,
  type SerialCommandStatusCode,
} from "@/shared/contracts/device";
import type {
  ApplyOutputsOutcome,
  ApplyOutputsRequest,
  ApplyOutputsResult,
  LightingRuntimeSnapshot,
} from "@/shared/contracts/lightingRuntime";
import { DISPLAY_COMMANDS, type DisplayInfo } from "@/shared/contracts/display";
import { NO_RUNTIME_HEALTH_ISSUES, type RuntimeHealth } from "@/shared/contracts/telemetry";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { LIGHTS_COMMANDS, type LightRow, type LightsSnapshot } from "@/shared/contracts/lights";
import { displaySnapshot } from "@/test/displays";
import { hueRow, lightsNow, stripRow, type LightWay } from "@/test/lights";

// ---------------------------------------------------------------------------
// Per-test state. Reset by `resetAppHarness()` in every file's beforeEach.
// ---------------------------------------------------------------------------

interface SavedState {
  ledCalibration?: LedCalibrationConfig;
  lastHueBridge?: { ip: string; name: string };
  lastHueAreaId?: string;
}

export const env = {
  // Controllable isConnected for hot-plug tests
  isConnected: true,
  activeWledIp: null as string | null,
  /** The registry's `driven`; unset follows `installInvokeDispatch`'s serial flag. */
  driven: undefined as DrivenOutputRef | null | undefined,
  /** What the strip's registry entry says once it is not connected. */
  stripLossCode: "PORT_NOT_FOUND" as SerialCommandStatusCode,
  // Idle unless a test opens the update prompt on purpose.
  updaterState: { status: "idle" } as { status: string; update?: unknown; progress?: number },
  checkFailedNotice: null as { message: string } | null,
  /** Re-renders the component holding the mocked `useAutoUpdater`, as a real state change would. */
  rerenderUpdater: null as (() => void) | null,
  publishRuntime: null as ((snapshot: LightingRuntimeSnapshot) => void) | null,
  pushHealth: null as ((health: RuntimeHealth) => void) | null,
  lastLayoutProps: {} as Record<string, unknown>,
  lastLightingActions: null as LightingControlActions | null,
  navigation: null as NavigationActions | null,
  /** What Settings → Help reaches to bring the first-run guide back. */
  setupGuide: null as SetupGuideActions | null,
  /** Renders of the memoised layout itself: App handing it new props. */
  layoutRenders: 0,
  /** Renders of the store subscriber inside it. */
  layoutProbeRenders: 0,
  /** Renders of the shell: it works the mode guard out in every one. */
  appRenders: 0,
  revision: 0,
  /** What the shell read at boot, and what it says of the lights. */
  saved: {} as SavedState,
  /** How Hue is, where the runtime does not say so. */
  hueWay: null as LightWay | null,
  /** A strip that was connected once is saved from then on. */
  stripSaved: false,
  /** The lights this window holds, once something has read them. */
  lights: null as { ingest: (snapshot: LightsSnapshot) => boolean; clear: () => void } | null,
  runtime: null as unknown as LightingRuntimeSnapshot,
  /** A move the probe's leave guard is holding, as LED Setup holds one over an unsaved draft. */
  heldLeave: null as (() => void) | null,
};

export const loadShellStateMock = vi.fn();
export const saveShellStateMock = vi.fn();
export const initWindowLifecycleMock = vi.fn();
export const resizeToModeMock = vi.fn();
export const checkForUpdatesMock = vi.fn().mockResolvedValue(undefined);
export const checkForUpdatesInBackgroundMock = vi.fn().mockResolvedValue("done");
// Mock invoke for Tauri commands (used in bootstrap for USB status check)
export const invokeMock = vi.fn();
export const applyOutputsMock = vi.fn();
export const retuneLightingMock = vi.fn();
export const releaseHueOutputMock = vi.fn();
export const restartHueOutputMock = vi.fn<() => Promise<ApplyOutputsResult>>();
export const getLightingRuntimeMock = vi.fn();

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

// App renders without the I18nextProvider that providers.tsx supplies in the
// real shell, so any component reaching for `t` warns NO_I18NEXT_INSTANCE and
// silently falls back. Assertions here match stub-provided names, not
// translated copy, so returning the key is the honest substitute.
export const mockReactI18next = {
  useTranslation: () => ({ t: (key: string) => key }),
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
};

export const mockTauriCore = {
  invoke: (...args: unknown[]) => invokeMock(...args),
};

// TitleBar's win/linux branch calls `getCurrentWindow()` from
// @tauri-apps/api/window during mount to track maximize state. happy-dom has
// no Tauri internals so the call would throw — stub the bits TitleBar
// actually touches with no-op promises.
export const mockTauriWindow = {
  getCurrentWindow: () => ({
    isMaximized: () => Promise.resolve(false),
    onResized: () => Promise.resolve(() => {}),
    minimize: () => Promise.resolve(),
    toggleMaximize: () => Promise.resolve(),
    close: () => Promise.resolve(),
  }),
};

export const mockTrayController = {
};

export const mockTrayApi = {
  updateTrayLabels: () => Promise.resolve(),
  updateTrayScenes: () => Promise.resolve(),
};

// useAutoUpdater asks Rust's `check_for_update` through the global invoke
// mock, whose default answer (`{ connected: false }`) is no update response:
// every launch would raise the failed-check notice. The updater is not under
// test in most of these files — stub the hook to a state each test sets,
// re-rendered on demand.
export const mockAutoUpdater = {
  useAutoUpdater: () => {
    const [, rerender] = useReducer((n: number) => n + 1, 0);
    env.rerenderUpdater = rerender;
    return {
      state: env.updaterState,
      isModalOpen: env.updaterState.status !== "idle",
      channel: "stable",
      checkForUpdates: checkForUpdatesMock,
      checkForUpdatesInBackground: checkForUpdatesInBackgroundMock,
      checkFailedNotice: env.checkFailedNotice,
      upToDateAt: null,
      downloadAndInstall: vi.fn().mockResolvedValue(undefined),
      dismiss: vi.fn(),
      showUpdate: vi.fn<() => void>(),
      devSetState: vi.fn(),
    };
  },
};

// The store under `shellStore`; `windowLifecycle` re-exports it to App, so both mocks share it.
export const mockWindowShellState = {
  loadShellState: async () => {
    const state = (await loadShellStateMock()) as SavedState;
    env.saved = state;
    return state;
  },
  saveShellState: (patch: unknown) => saveShellStateMock(patch),
  onShellStateSaved: () => () => {},
};

export const mockWindowLifecycle = {
  ...mockWindowShellState,
  initWindowLifecycle: () => initWindowLifecycleMock(),
  resizeToMode: (mode: unknown) => resizeToModeMock(mode),
};

export const mockDeviceConnection = {
  useDeviceConnection: () => ({
    isConnected: env.isConnected,
    connectedPort: env.isConnected ? "/dev/cu.usbserial-test" : null,
    ports: [],
  }),
};

// Not a convenience stub. Both hooks read shell state through
// `shellStore.load()`, which *is* the mocked `windowShellState.loadShellState`,
// so leaving them real gives every scenario's `mockResolvedValueOnce` a second
// consumer racing App's bootstrap — the loser silently falls through to the
// beforeEach default and the persisted targets under test disappear.
export const mockWledSink = {
  useActiveWledSink: () => ({
    activeWledIp: env.activeWledIp,
    savedSink: null,
    markConnected: async () => undefined,
  }),
};

export const mockEntryFlow = {
  shouldPromptLedSetupOnConnection: () => false,
};

export const mockModeGuard = {
  MODE_GUARD_REASONS: {
    CALIBRATION_REQUIRED: "CALIBRATION_REQUIRED",
  },
  canEnableLedMode: () => {
    env.appRenders += 1;
    return { canEnable: true, reason: null };
  },
};

export const mockModeApi = {
  applyOutputs: (request: ApplyOutputsRequest) => applyOutputsMock(request),
  retuneLighting: (tuning: unknown) => retuneLightingMock(tuning),
  releaseHueOutput: (trigger: string) => releaseHueOutputMock(trigger),
  restartHueOutput: () => restartHueOutputMock(),
  getLightingRuntime: () => getLightingRuntimeMock(),
  acquireHueForTest: vi.fn(),
  releaseHueAfterTest: vi.fn(),
};

export const mockLightingRuntimeEvents = {
  listenLightingRuntime: (listener: (snapshot: LightingRuntimeSnapshot) => void) => {
    env.publishRuntime = listener;
    return Promise.resolve(() => {});
  },
};

export const mockRuntimeHealthEvents = {
  listenRuntimeHealth: (listener: (health: RuntimeHealth) => void) => {
    env.pushHealth = listener;
    return Promise.resolve(() => {});
  },
};

const selectEverything = <T,>(state: T) => state;

/** Reads the stores as the real sections do, and exposes the actions as buttons. */
function LayoutProbe() {
  env.layoutProbeRenders += 1;
  const lighting = useLightingControlState(selectEverything);
  const hueLight = useLights().find((light) => light.kind === "hue");
  const hueStreaming = useHueShellStatus((status) => status.streaming);
  const hueReconnecting = useHueShellStatus((status) => status.reconnecting);
  const actions = useLightingActions();
  const activeSection = useNavigationState((state) => state.activeSection);
  const uiMode = useNavigationState((state) => state.uiMode);
  const deviceCategory = useNavigationState((state) => state.deviceCategoryRequest?.category ?? "");
  const ledSetup = useNavigationState((state) => (state.ledSetup === null ? "closed" : (state.ledSetup.stripId ?? "primary")));
  const navigationActions = useNavigationActions();
  const registerLeaveGuard = useLeaveGuardRegistrar();
  env.lastLightingActions = actions;
  env.navigation = navigationActions;
  env.setupGuide = useSetupGuideActions();
  return (
    // The full window's panel; its id is the title bar's `SECTION_PANEL_ID`.
    <div id={uiMode === "full" ? "lm-section-panel" : undefined} tabIndex={-1}>
      <p data-testid="active-mode">{lighting.lightingMode.kind}</p>
      <p data-testid="active-section">{activeSection}</p>
      <p data-testid="ui-mode">{uiMode}</p>
      <p data-testid="device-category">{deviceCategory}</p>
      <p data-testid="led-setup">{ledSetup}</p>
      {/* A strip's Layout row. */}
      <button type="button" onClick={() => void navigationActions.openLedSetup("strip-1")}>
        open-led-setup
      </button>
      <button type="button" onClick={() => navigationActions.closeLedSetup()}>
        close-led-setup
      </button>
      <p data-testid="light-state-hue">{hueLight?.word}</p>
      <p data-testid="hue-shown-state">
        {hueReconnecting ? "reconnecting" : hueStreaming ? "streaming" : "none"}
      </p>
      <p data-testid="output-targets">{lighting.outputTargets.join(",")}</p>
      <p data-testid="ended-test-run">{lighting.endedTestRun}</p>
      <p data-testid="transitioning">{String(lighting.isModeTransitioning)}</p>
      <p data-testid="local-sink">
        {lighting.localSink ? `${lighting.localSink.transport}:${lighting.localSink.id}` : "none"}
      </p>
      <p data-testid="calibration-leds">{lighting.calibration?.totalLeds ?? ""}</p>
      <button type="button" onClick={() => actions.changeOutputTargets(["hue"])}>
        set-hue-target
      </button>
      <button
        type="button"
        onClick={() =>
          registerLeaveGuard((proceed) => {
            env.heldLeave = proceed;
            return true;
          })
        }
      >
        hold-leave
      </button>
      <button type="button" onClick={() => actions.changeOutputTargets(["usb", "hue"])}>
        set-both-targets
      </button>
      {/* The Devices Hue card's Stop retrying / Retry stop. */}
      <button type="button" onClick={() => void actions.stopHueOutput("device_surface")}>
        device-stop-hue
      </button>
      <button
        type="button"
        onClick={() =>
          actions.changeMode({
            kind: "solid",
            solid: { r: 10, g: 20, b: 30, brightness: 0.8 },
          })
        }
      >
        set-solid
      </button>
      <button type="button" onClick={() => actions.changeMode({ kind: "off" })}>
        set-off
      </button>
      <button
        type="button"
        onClick={() =>
          actions.changeMode({
            kind: "ambilight",
            ambilight: { brightness: 0.8, saturation: 1, blackBorderDetection: false },
          })
        }
      >
        set-ambilight
      </button>
      {/* The same payload with its keys in another order, as a re-render rebuilds it. */}
      <button
        type="button"
        onClick={() =>
          actions.changeMode({
            kind: "ambilight",
            ambilight: { saturation: 1, blackBorderDetection: false, brightness: 0.8 },
          })
        }
      >
        set-ambilight-reordered
      </button>
    </div>
  );
}

// Memoised like the real one, so a render of it after mount means App handed
// it props, which it no longer takes.
export const mockSettingsLayout = {
  SettingsLayout: memo(function SettingsLayout(props: Record<string, unknown>) {
    env.layoutRenders += 1;
    env.lastLayoutProps = props;
    return <LayoutProbe />;
  }),
};

// ---------------------------------------------------------------------------
// The lighting backend: the runtime snapshot Rust publishes, and the replies of
// the transaction commands. Each test says what the next reply runs.
// ---------------------------------------------------------------------------

/** Serial status is the only per-test variable; every other command keeps the
 * shape its contract declares. Overriding invokeMock wholesale used to discard
 * those shapes, so callers reading `.status.code` fell into their own catch. */
export function installInvokeDispatch(serialConnected: boolean): void {
  invokeMock.mockImplementation((command: string) => {
    switch (command) {
      case DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY:
        return Promise.resolve({
          usb: {
            captureFps: 0,
            sendFps: 0,
            queueHealth: "Idle",
            frameLatencyMs: 0,
            linkConstrained: false,
            linkMaxFps: 0,
            lastCaptureErrorCode: null,
            lastCaptureErrorAtSecs: null,
            captureTargetFps: 30,
          },
          hue: null,
          health: NO_RUNTIME_HEALTH_ISSUES,
        });
      // A fresh revision per read: the registry store keeps the newest it has seen, across tests.
      case DEVICE_COMMANDS.GET_LOCAL_OUTPUTS:
        return Promise.resolve(localOutputsSnapshot(serialConnected));
      case DISPLAY_COMMANDS.GET_DISPLAYS:
        return Promise.resolve(displaySnapshot([DISPLAY]));
      case LIGHTS_COMMANDS.GET_LIGHTS:
        return readLights();
      default:
        return Promise.resolve({ connected: serialConnected });
    }
  });
}

const DISPLAY: DisplayInfo = {
  id: "display-1",
  label: "",
  builtIn: false,
  width: 1920,
  height: 1080,
  x: 0,
  y: 0,
  scaleFactor: 1,
  isPrimary: true,
};

let localOutputsRevision = 0;

const TEST_PORT = "/dev/cu.usbserial-test";

/** The registry as `env` says it now: the strip, then any WLED device. */
function localOutputsSnapshot(serialConnected: boolean): LocalOutputsSnapshot {
  localOutputsRevision += 1;
  const connected = env.isConnected && serialConnected;
  const outputs: LocalOutputsSnapshot["outputs"] = [
    {
      kind: "serial",
      portName: TEST_PORT,
      connected,
      status: { code: connected ? "CONNECT_OK" : env.stripLossCode, message: "m", details: null },
      firmware: null,
      updatedAtUnixMs: 0,
    },
  ];
  if (env.activeWledIp) outputs.push({ kind: "wled", ip: env.activeWledIp, ledCount: 60, connected: true, reachable: true });
  return {
    revision: localOutputsRevision,
    outputs,
    wledRestore: null,
    // What Rust drives, as the test says; never a rule worked out here.
    driven: env.driven !== undefined ? env.driven : connected ? { kind: "serial", portName: TEST_PORT } : null,
  };
}

/** Left out as unreachable it is ready again: the health these tests start from has the bridge answering. */
const HUE_LEFT_OUT_WAY: Partial<Record<NonNullable<LightingRuntimeSnapshot["hueHeldOutReason"]>, LightWay>> = {
  auth: "repair",
  noLights: "noLights",
  inUse: "usedElsewhere",
  busyGaveUp: "usedElsewhere",
};

/** The lights as `env` and the runtime say they are now. */
function lightRows(): LightRow[] {
  const { activeTargets, selectedTargets, hueHeldOutReason, bootHueRetry } = env.runtime;
  const { ledCalibration: layout = null, lastHueBridge, lastHueAreaId } = env.saved;
  const wled = env.activeWledIp !== null;
  const connected = env.isConnected || wled;
  if (connected) env.stripSaved = true;
  const strips: LightRow[] = [];
  if (env.stripSaved || layout !== null) {
    const on = selectedTargets.includes("usb") || !connected;
    const way: LightWay = !connected
      ? env.stripLossCode === "PORT_NOT_FOUND"
        ? "notConnected"
        : "openFailed"
      : !on
        ? "off"
        : layout === null
          ? "noLeds"
          : activeTargets.includes("usb")
            ? "lit"
            : "ready";
    strips.push(stripRow(way, { on, layout, brand: wled ? "wled" : "lumasync", address: env.activeWledIp ?? TEST_PORT }));
  }
  if (lastHueBridge === undefined || lastHueAreaId === undefined) return strips;
  const hue: LightWay =
    env.hueWay ??
    (bootHueRetry === "waiting"
      ? "waiting"
      : activeTargets.includes("hue")
        ? "lit"
        : !selectedTargets.includes("hue")
          ? "off"
          : ((hueHeldOutReason && HUE_LEFT_OUT_WAY[hueHeldOutReason]) ?? "ready"));
  return [...strips, hueRow(hue, { on: hue !== "off" })];
}

/** Imported late, as the registry's store is: it is loaded by whoever asked. */
async function readLights(): Promise<LightsSnapshot> {
  const { lightsStore } = await import("@/features/lights/state/lightsStore");
  env.lights = { ingest: lightsStore.ingest, clear: () => lightsStore.store.set({ snapshot: null }) };
  // Rust reads the same file the shell is reading.
  await loadShellStateSettled();
  return lightsNow(...lightRows());
}

async function loadShellStateSettled(): Promise<void> {
  await Promise.allSettled(loadShellStateMock.mock.results.map(({ value }) => value as unknown));
}

/** Rust's event after a light changed. */
export function syncLights(): void {
  act(() => void env.lights?.ingest(lightsNow(...lightRows())));
}

/**
 * Reads the registry again, as Rust's event after a change would bring it. Imported late: the mock
 * factories import this module, and a static import of the store would wait on them.
 */
export async function syncLocalOutputs(): Promise<void> {
  const { localOutputs } = await import("@/features/device/state/localOutputsStore");
  await localOutputs.refresh();
  env.lights?.ingest(lightsNow(...lightRows()));
}

/** A fresh revision every time, whatever `overrides` carries over. */
export function snapshot(overrides: Partial<LightingRuntimeSnapshot> = {}): LightingRuntimeSnapshot {
  env.revision += 1;
  return {
    mode: { kind: "off" },
    brightness: 1,
    active: false,
    activeTargets: [],
    selectedTargets: ["usb"],
    missingTargets: [],
    lightsOn: 0,
    lightsLit: 0,
    phase: "idle",
    requestId: null,
    hueHeldOutReason: null,
    usbHeldOutReason: null,
    bootHueRetry: null,
    lastOutcome: null,
    endedTestRun: 0,
    ...overrides,
    revision: env.revision,
  };
}

/** Rust publishes a new snapshot to every window. */
export function publish(overrides: Partial<LightingRuntimeSnapshot>): LightingRuntimeSnapshot {
  env.runtime = snapshot({ ...env.runtime, ...overrides });
  act(() => {
    env.publishRuntime?.(env.runtime);
    env.lights?.ingest(lightsNow(...lightRows()));
  });
  return env.runtime;
}

export function reply(
  code: string,
  snap: LightingRuntimeSnapshot,
  outcome: Partial<ApplyOutputsOutcome> = {},
): ApplyOutputsResult {
  return {
    status: { code: code as ApplyOutputsResult["status"]["code"], message: "", details: null },
    requestId: 1,
    snapshot: snap,
    outcome: {
      hueStartCode: null,
      hueLeftOut: null,
      hueNotStarted: null,
      applyStatus: null,
      stopFailed: [],
      droppedTargets: [],
      modeEnded: false,
      wledAdvisory: null,
      ...outcome,
    },
  };
}

/** The next `apply_outputs` runs `overrides` and answers `code`. */
export function nextApplyRuns(
  overrides: Partial<LightingRuntimeSnapshot>,
  code = "OUTPUTS_APPLIED",
  outcome: Partial<ApplyOutputsOutcome> = {},
) {
  applyOutputsMock.mockImplementationOnce(() => {
    env.runtime = snapshot({ ...env.runtime, ...overrides });
    env.lights?.ingest(lightsNow(...lightRows()));
    return Promise.resolve(reply(code, env.runtime, outcome));
  });
}

export const choices = () => applyOutputsMock.mock.calls.map(([request]) => request as ApplyOutputsRequest);
export const telemetryPolls = () =>
  invokeMock.mock.calls.filter(([command]) => command === DEVICE_COMMANDS.GET_RUNTIME_TELEMETRY).length;
export const hueState = () => screen.getByTestId("light-state-hue");
export const bootDone = () =>
  waitFor(() => expect(choices().some((request) => request.origin === "boot")).toBe(true));

/** Sets the mocked updater's state and re-renders its holder, as a progress event would. */
export function setUpdaterState(next: typeof env.updaterState): void {
  env.updaterState = next;
  act(() => {
    env.rerenderUpdater?.();
  });
}

export const CALIBRATION = {
  templateId: "monitor-27-16-9",
  counts: { top: 10, right: 10, bottom: 10, left: 10 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "subtle",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 40,
};

export const PAIRED = {
  lastHueBridge: { id: "bridge-1", ip: "192.168.1.10", name: "Bridge" },
  hueAppKey: "app-user",
  hueClientKey: "AABBCCDD11223344",
  lastHueAreaId: "area-1",
};

/** The stream as the Hue health monitor reports it. */
export const hueStream = (state: "Running" | "Reconnecting" | "Failed" | "Idle") => ({
  stream: { active: state === "Running" || state === "Reconnecting", status: runtimeStatus(state) },
});

/** The shared beforeEach, after `vi.clearAllMocks()`. */
export function resetAppHarness(): void {
  sessionStorage.removeItem("lumasync:errand");
  vi.useRealTimers();
  env.isConnected = true;
  env.activeWledIp = null;
  env.driven = undefined;
  env.stripLossCode = "PORT_NOT_FOUND";
  env.updaterState = { status: "idle" };
  env.checkFailedNotice = null;
  env.rerenderUpdater = null;
  env.publishRuntime = null;
  env.pushHealth = null;
  env.lastLayoutProps = {};
  env.lastLightingActions = null;
  env.setupGuide = null;
  env.navigation = null;
  env.layoutRenders = 0;
  env.layoutProbeRenders = 0;
  env.appRenders = 0;
  env.revision = 0;
  env.heldLeave = null;
  env.saved = {};
  env.hueWay = null;
  env.stripSaved = false;
  env.lights?.clear();
  env.runtime = snapshot();
  installInvokeDispatch(true);
  getLightingRuntimeMock.mockImplementation(() => Promise.resolve(env.runtime));
  applyOutputsMock.mockImplementation(() => Promise.resolve(reply("OUTPUTS_APPLIED", env.runtime)));
  retuneLightingMock.mockResolvedValue({ status: { code: "RETUNE_APPLIED", message: "", details: null } });
  releaseHueOutputMock.mockImplementation(() => Promise.resolve(reply("OUTPUTS_APPLIED", env.runtime)));
  loadShellStateMock.mockResolvedValue({
    lastSection: "general",
    ledCalibration: CALIBRATION,
    lightingMode: {
      kind: "solid",
      solid: { r: 1, g: 2, b: 3, brightness: 0.5 },
    },
  });
  initWindowLifecycleMock.mockResolvedValue(undefined);
  resizeToModeMock.mockResolvedValue(undefined);
  saveShellStateMock.mockResolvedValue(undefined);
}

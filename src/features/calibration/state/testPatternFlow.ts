import { LED_TEST_STATUS, type LedTestPatternResult, type LedTestStatusCode } from "@/shared/contracts/preview";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { LIGHT_BRAND, type LightId } from "@/shared/contracts/lights";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { acquireHueForTest, releaseHueAfterTest } from "@/features/mode/modeApi";
import { shellStore } from "@/features/persistence/shellStore";

import { startLedTestPattern, stopLedTestPattern } from "../../preview/previewApi";
import type { LedCalibrationConfig } from "../model/contracts";

export type TestPatternMode = "sending" | "preview-only";

export interface TestPatternSnapshot {
  isEnabled: boolean;
  mode: TestPatternMode;
  /** Coded outcome of the last start/stop, so the page can explain a refusal
   * instead of showing an enabled test that never reached a strip. */
  lastStatus: LedTestStatusCode | null;
  /** The layout the running test was started with — the strip shows this one,
   * whatever the editor holds now. `null` while nothing runs. */
  layout: LedCalibrationConfig | null;
  /** The run Rust gave this test; `null` while nothing runs. */
  runId: number | null;
}

interface CreateTestPatternFlowDeps {
  startPattern: () => Promise<LedTestPatternResult>;
  stopPattern: () => Promise<LedTestPatternResult>;
  /** The test ended without a stop of this flow's. */
  onEnded?: () => void;
  onConfigChange?: (config: LedCalibrationConfig) => void;
}

export interface TestPatternFlow {
  getSnapshot: () => TestPatternSnapshot;
  setConfig: (config: LedCalibrationConfig) => void;
  toggle: (enabled: boolean) => Promise<TestPatternSnapshot>;
  /**
   * Restarts a running test with the current config, in place: Rust keeps the
   * prior mode and the chase phase for a start over a running test. A refused
   * restart stops the test, so nothing is left running a layout nobody sees.
   * So does one that came back as another run: the test had ended, and the
   * restart lit it again over whatever ended it.
   */
  retune: () => Promise<TestPatternSnapshot>;
  /** Rust ended every run up to `endedRun`. `true` when this flow's test was one of them. */
  noteEnded: (endedRun: number) => boolean;
  dispose: () => Promise<void>;
}

const IDLE: TestPatternSnapshot = { isEnabled: false, mode: "preview-only", lastStatus: null, layout: null, runId: null };

/** Brightness the LED Setup chase runs at. Bright enough to read the ordering
 * across a room, short of the eye-watering full scale. */
const TEST_BRIGHTNESS = 0.5;

export function createTestPatternFlow(deps: CreateTestPatternFlowDeps): TestPatternFlow {
  let snapshot: TestPatternSnapshot = IDLE;
  let config: LedCalibrationConfig | null = null;

  const start = async (): Promise<TestPatternSnapshot> => {
    const layout = config;
    const result = await deps.startPattern();
    snapshot = {
      // The backend owns this verdict. Reporting "sending" from a cached
      // connection flag is exactly how the previous no-op stayed hidden.
      isEnabled: result.active,
      mode: result.previewOnly ? "preview-only" : "sending",
      lastStatus: result.status.code,
      layout: result.active ? layout : null,
      runId: result.active ? (result.runId ?? null) : null,
    };
    return snapshot;
  };

  return {
    getSnapshot: () => snapshot,
    setConfig: (next) => {
      config = next;
      deps.onConfigChange?.(next);
    },
    toggle: async (enabled) => {
      if (!enabled) {
        const result = await deps.stopPattern();
        snapshot = { ...IDLE, lastStatus: result.status.code };
        return snapshot;
      }

      return start();
    },
    retune: async () => {
      if (!snapshot.isEnabled) return snapshot;
      const held = snapshot.runId;
      const next = await start();
      const sameRun = held === null || next.runId === held;
      if (next.isEnabled && sameRun) return next;
      // An early refusal leaves the old test running in Rust; stop it.
      await deps.stopPattern();
      snapshot = { ...IDLE, lastStatus: next.isEnabled ? null : next.lastStatus };
      return snapshot;
    },
    noteEnded: (endedRun) => {
      if (snapshot.runId === null || endedRun < snapshot.runId) return false;
      snapshot = IDLE;
      deps.onEnded?.();
      return true;
    },
    dispose: async () => {
      if (snapshot.isEnabled) {
        await deps.stopPattern();
      }
      snapshot = IDLE;
    },
  };
}

/** True when a start refused outright — nothing is running and the user needs
 * to be told why, as opposed to a preview-only run that is merely limited. */
export function isTestPatternFailure(status: LedTestStatusCode | null): boolean {
  return (
    status === LED_TEST_STATUS.PATTERN_NO_CALIBRATION ||
    status === LED_TEST_STATUS.PATTERN_INVALID_PARAMS ||
    status === LED_TEST_STATUS.PATTERN_RUNTIME_ERROR ||
    status === LED_TEST_STATUS.PATTERN_SCENE_ACTIVE
  );
}

/** What the test runs on: the strip being laid out, switched on or not, and Hue where it is on. */
function namedLights(stripId: LightId): LightId[] {
  const hue = lightsStore.store.get().snapshot?.lights.find(({ brand, on }) => brand === LIGHT_BRAND.HUE && on);
  return hue ? [stripId, hue.id] : [stripId];
}

/** With no strip saved yet: the outputs the user last lit. Hardcoding `["usb"]` here meant a Hue-only
 * setup could never get anything but a preview out of LED Setup's test. */
async function resolveTestTargets(): Promise<HueRuntimeTarget[]> {
  try {
    const state = await shellStore.load();
    if (state.lastOutputTargets && state.lastOutputTargets.length > 0) {
      return [...state.lastOutputTargets];
    }
  } catch (error) {
    console.error("[LumaSync] testPatternFlow could not read the output targets:", error);
  }
  return ["usb"];
}

export function createDefaultTestPatternFlow(initialConfig?: LedCalibrationConfig, stripId?: LightId): TestPatternFlow {
  let currentConfig: LedCalibrationConfig | undefined;
  let handedBack: Promise<void> = Promise.resolve();

  const flow = createTestPatternFlow({
    onConfigChange: (config) => {
      currentConfig = config;
    },
    // The guide: LED #1, the corners and the stand gap marked, and a light
    // walking the strip in calibrated order — what LED Setup exists to verify.
    // `ledCalibration` carries the *unsaved* editor layout so the test matches
    // what is on screen, not the last save.
    startPattern: async () => {
      const lights = stripId === undefined ? null : namedLights(stripId);
      const targets: HueRuntimeTarget[] = lights === null ? await resolveTestTargets() : lights.length > 1 ? ["usb", "hue"] : ["usb"];
      // Behind it, the release would take away the stream this start opens.
      await handedBack;
      await acquireHueForTest(targets);
      const result = await startLedTestPattern({
        pattern: { kind: "guide" },
        brightness: TEST_BRIGHTNESS,
        speed: "med",
        ...(lights === null ? { targets } : { lights }),
        ledCalibration: currentConfig,
      });
      // A refused start leaves nothing for `dispose` to stop, so the stream we
      // just opened would stay up with no test behind it.
      if (!result.active) await releaseHueAfterTest();
      return result;
    },
    stopPattern: async () => {
      try {
        return await stopLedTestPattern();
      } finally {
        await releaseHueAfterTest();
      }
    },
    // Rust hands the stream back itself behind a lock, but not after an unplug or a mode without Hue.
    onEnded: () => {
      handedBack = releaseHueAfterTest();
    },
  });
  if (initialConfig) flow.setConfig(initialConfig);
  return flow;
}

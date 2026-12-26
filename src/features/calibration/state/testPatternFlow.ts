import { LED_TEST_STATUS, type LedTestPatternResult, type LedTestStatusCode } from "@/shared/contracts/preview";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { LIGHT_BRAND, LIGHT_REASON, LIGHT_STATE, type LightId } from "@/shared/contracts/lights";
import type { StripTape } from "@/shared/contracts/strips";
import { isThere } from "@/features/lights/model/lightState";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { acquireHueForTest, releaseHueAfterTest } from "@/features/mode/modeApi";

import { startLedTestPattern, stopLedTestPattern } from "../../preview/previewApi";
import type { LedCalibrationConfig } from "../model/contracts";

/** Where a running test goes. By the strip that is laid out: with Hue on, the test can light Hue and leave that
 *  strip dark, `strip-off` or `strip-away`. */
export type TestPatternMode = "sending" | "preview-only" | "strip-off" | "strip-away";

export interface TestPatternSnapshot {
  isEnabled: boolean;
  mode: TestPatternMode;
  /** Coded outcome of the last start/stop, so the page can explain a refusal
   * instead of showing an enabled test that never reached a strip. */
  lastStatus: LedTestStatusCode | null;
  /** The layout the running test was started with — the strip shows this one,
   * whatever the editor holds now. `null` while nothing runs. */
  layout: LedCalibrationConfig | null;
  /** The tape it was started with, whose length its frames have. */
  tape: StripTape;
  /** The run Rust gave this test; `null` while nothing runs. */
  runId: number | null;
}

interface CreateTestPatternFlowDeps {
  startPattern: () => Promise<LedTestPatternResult>;
  /** The strip that is laid out, as the test finds it. */
  strip?: () => "there" | "off" | "away";
  stopPattern: () => Promise<LedTestPatternResult>;
  /** The test ended without a stop of this flow's. */
  onEnded?: () => void;
  onConfigChange?: (config: LedCalibrationConfig, tape: StripTape) => void;
}

export interface TestPatternFlow {
  getSnapshot: () => TestPatternSnapshot;
  setConfig: (config: LedCalibrationConfig, tape?: StripTape) => void;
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

const IDLE: TestPatternSnapshot = { isEnabled: false, mode: "preview-only", lastStatus: null, layout: null, tape: {}, runId: null };

/** Brightness the LED Setup chase runs at. Bright enough to read the ordering
 * across a room, short of the eye-watering full scale. */
const TEST_BRIGHTNESS = 0.5;

export function createTestPatternFlow(deps: CreateTestPatternFlowDeps): TestPatternFlow {
  let snapshot: TestPatternSnapshot = IDLE;
  let config: LedCalibrationConfig | null = null;
  let tape: StripTape = {};

  const start = async (): Promise<TestPatternSnapshot> => {
    const layout = config;
    const startedOn = tape;
    const strip = deps.strip?.() ?? "there";
    const result = await deps.startPattern();
    snapshot = {
      // The backend owns the verdict that something gets light. Reporting "sending" from a cached
      // connection flag is exactly how the previous no-op stayed hidden.
      isEnabled: result.active,
      mode: strip === "off" ? "strip-off" : result.previewOnly ? "preview-only" : strip === "away" ? "strip-away" : "sending",
      lastStatus: result.status.code,
      layout: result.active ? layout : null,
      tape: result.active ? startedOn : {},
      runId: result.active ? (result.runId ?? null) : null,
    };
    return snapshot;
  };

  return {
    getSnapshot: () => snapshot,
    setConfig: (next, nextTape = {}) => {
      config = next;
      tape = nextTape;
      deps.onConfigChange?.(next, nextTape);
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
    status === LED_TEST_STATUS.PATTERN_RUNTIME_ERROR
  );
}

const hueThatIsOn = () => lightsStore.store.get().snapshot?.lights.find(({ brand, on }) => brand === LIGHT_BRAND.HUE && on);

/** `there` for one the list does not have: a strip that is connected and not saved. */
function stripNow(stripId: LightId | undefined): "there" | "off" | "away" {
  const row = lightsStore.store.get().snapshot?.lights.find(({ id }) => id === stripId);
  if (row === undefined) return "there";
  if (!row.on) return "off";
  // One that is written to and does not take it, or did not start last time, is connected all the same.
  const there = isThere(row) || row.state === LIGHT_STATE.SILENT || row.reason === LIGHT_REASON.FAULT;
  return there ? "there" : "away";
}

/** What the test runs on: the strip being laid out, and Hue where it is on. A strip that is switched off is
 *  not lit for it, and the page says so. */
function namedLights(stripId: LightId): LightId[] {
  const hue = hueThatIsOn();
  return hue ? [stripId, hue.id] : [stripId];
}

export function createDefaultTestPatternFlow(initialConfig?: LedCalibrationConfig, stripId?: LightId, initialTape: StripTape = {}): TestPatternFlow {
  let currentConfig: LedCalibrationConfig | undefined;
  let currentTape: StripTape = {};
  let handedBack: Promise<void> = Promise.resolve();

  const flow = createTestPatternFlow({
    strip: () => stripNow(stripId),
    onConfigChange: (config, tape) => {
      currentConfig = config;
      currentTape = tape;
    },
    // The guide: LED #1, the corners and the stand gap marked, and a light
    // walking the strip in calibrated order — what LED Setup exists to verify.
    // `ledCalibration` carries the *unsaved* editor layout so the test matches
    // what is on screen, not the last save.
    startPattern: async () => {
      const lights = stripId === undefined ? null : namedLights(stripId);
      // With no strip saved yet there is no id for the one that is connected: the outputs name it.
      const targets: HueRuntimeTarget[] = hueThatIsOn() ? ["usb", "hue"] : ["usb"];
      // Behind it, the release would take away the stream this start opens.
      await handedBack;
      await acquireHueForTest(targets);
      const result = await startLedTestPattern({
        pattern: { kind: "guide" },
        brightness: TEST_BRIGHTNESS,
        speed: "med",
        ...(lights === null ? { targets } : { lights }),
        ledCalibration: currentConfig,
        // Said even when it is empty: left out, the saved one would count.
        tape: currentTape,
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
  if (initialConfig) flow.setConfig(initialConfig, initialTape);
  return flow;
}

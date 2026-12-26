import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";
import { LED_TEST_STATUS, type LedTestPatternResult } from "@/shared/contracts/ledTest";
import { hueRow, lightsNow } from "@/test/lights";

import { createDefaultTestPatternFlow, createTestPatternFlow } from "../testPatternFlow";
import type * as ledTestApiModule from "@/features/calibration/ledTestApi";
import type * as modeApiModule from "@/features/mode/modeApi";

vi.mock("@/features/calibration/ledTestApi", () => ({
  startLedTestPattern: vi.fn<typeof ledTestApiModule.startLedTestPattern>(),
  stopLedTestPattern: vi.fn<typeof ledTestApiModule.stopLedTestPattern>(),
}));

const listed = (...rows: LightRow[]) => void lightsStore.ingest(lightsNow(...rows));

vi.mock("@/features/mode/modeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mode/modeApi")>()),
  acquireHueForTest: vi.fn<typeof modeApiModule.acquireHueForTest>().mockResolvedValue(undefined),
  releaseHueAfterTest: vi.fn<typeof modeApiModule.releaseHueAfterTest>().mockResolvedValue(undefined),
}));

const ledTestApi = await import("@/features/calibration/ledTestApi");
const startLedTestPatternMock = vi.mocked(ledTestApi.startLedTestPattern);
const stopLedTestPatternMock = vi.mocked(ledTestApi.stopLedTestPattern);
const hueTestLease = await import("@/features/mode/modeApi");
const acquireHueForTestMock = vi.mocked(hueTestLease.acquireHueForTest);
const releaseHueAfterTestMock = vi.mocked(hueTestLease.releaseHueAfterTest);

const BASE_COUNTS = { top: 4, right: 3, bottom: 4, left: 3 } as const;

function createConfig(overrides?: Partial<LedCalibrationConfig>): LedCalibrationConfig {
  return {
    counts: { ...BASE_COUNTS },
    bottomMissing: 0,
    cornerOwnership: "horizontal",
    visualPreset: "vivid",
    startAnchor: "left-end",
    direction: "cw",
    totalLeds: BASE_COUNTS.top + BASE_COUNTS.right + BASE_COUNTS.bottom + BASE_COUNTS.left,
    ...overrides,
  };
}

function result(overrides?: Partial<LedTestPatternResult>): LedTestPatternResult {
  return {
    active: true,
    previewOnly: false,
    runId: 1,
    status: { code: LED_TEST_STATUS.PATTERN_STARTED, message: "started", details: null },
    ...overrides,
  };
}

describe("createDefaultTestPatternFlow", () => {
  beforeEach(() => {
    listed();
    startLedTestPatternMock.mockClear();
    acquireHueForTestMock.mockClear();
    releaseHueAfterTestMock.mockClear();
  });

  it("hands the stream back when the test is switched off", async () => {
    listed(hueRow("ready"));
    startLedTestPatternMock.mockResolvedValue(result());
    stopLedTestPatternMock.mockResolvedValue(result({ active: false }));

    const flow = createDefaultTestPatternFlow(createConfig());
    await flow.toggle(true);
    expect(releaseHueAfterTestMock).not.toHaveBeenCalled();

    await flow.toggle(false);
    expect(releaseHueAfterTestMock).toHaveBeenCalledTimes(1);
  });
});

describe("createTestPatternFlow — the layout a running test shows", () => {
  it("restarts a running test with the current layout", async () => {
    const startPattern = vi.fn<() => Promise<LedTestPatternResult>>(async () => result());
    const flow = createTestPatternFlow({
      startPattern,
      stopPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result({ active: false })),
    });
    flow.setConfig(createConfig());
    await flow.toggle(true);
    const edited = createConfig({ direction: "ccw" });
    flow.setConfig(edited);

    const next = await flow.retune();

    expect(startPattern).toHaveBeenCalledTimes(2);
    expect(next.isEnabled).toBe(true);
    expect(next.layout).toEqual(edited);
  });
});

// Rust ends a test by itself: a lock, an unplug, a mode chosen in the tray. The page went on saying
// that it runs, and its next press was a stop.
describe("createTestPatternFlow — a test Rust ended", () => {
  function flowOf(runs: number[]) {
    const deps = {
      startPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result({ runId: runs.shift() ?? null })),
      stopPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result({ active: false, runId: null })),
      onEnded: vi.fn<() => void>(),
    };
    return { deps, flow: createTestPatternFlow(deps) };
  }

  it("is over once its own run has ended, and sends no stop", async () => {
    const { deps, flow } = flowOf([2]);
    await flow.toggle(true);

    expect(flow.noteEnded(2)).toBe(true);

    expect(flow.getSnapshot()).toEqual({ isEnabled: false, mode: "preview-only", lastStatus: null, layout: null, tape: {}, runId: null });
    expect(deps.onEnded).toHaveBeenCalledTimes(1);
    expect(deps.stopPattern).not.toHaveBeenCalled();
    await flow.dispose();
    expect(deps.stopPattern).not.toHaveBeenCalled();
  });
});

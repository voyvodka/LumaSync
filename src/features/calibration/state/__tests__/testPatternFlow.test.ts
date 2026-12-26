import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { lightsStore } from "@/features/lights/state/lightsStore";
import type { LightRow } from "@/shared/contracts/lights";
import { LED_TEST_STATUS, type LedTestPatternResult } from "@/shared/contracts/ledTest";
import { hueRow, lightsNow, stripRow } from "@/test/lights";

import {
  createDefaultTestPatternFlow,
  createTestPatternFlow,
  isTestPatternFailure,
} from "../testPatternFlow";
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

describe("createTestPatternFlow", () => {
  it("reports sending when the backend confirms a sink received the pattern", async () => {
    const flow = createTestPatternFlow({
      startPattern: vi.fn(async () => result()),
      stopPattern: vi.fn(async () => result({ active: false })),
    });

    const snapshot = await flow.toggle(true);

    expect(snapshot.isEnabled).toBe(true);
    expect(snapshot.mode).toBe("sending");
    expect(snapshot.lastStatus).toBe(LED_TEST_STATUS.PATTERN_STARTED);
  });

  it("reports preview-only from the backend verdict rather than a local guess", async () => {
    const flow = createTestPatternFlow({
      startPattern: vi.fn(async () =>
        result({
          previewOnly: true,
          status: { code: LED_TEST_STATUS.PATTERN_PREVIEW_ONLY, message: "no sink", details: null },
        }),
      ),
      stopPattern: vi.fn(async () => result({ active: false })),
    });

    const snapshot = await flow.toggle(true);

    expect(snapshot.isEnabled).toBe(true);
    expect(snapshot.mode).toBe("preview-only");
  });

  // The defect this whole path was rewritten for: the old flow set
  // `isEnabled` before asking anything, so a start that never happened still
  // lit an "Output active" badge.
  it("stays disabled when the backend refuses to start", async () => {
    const flow = createTestPatternFlow({
      startPattern: vi.fn(async () =>
        result({
          active: false,
          status: { code: LED_TEST_STATUS.PATTERN_NO_CALIBRATION, message: "no calibration", details: null },
        }),
      ),
      stopPattern: vi.fn(async () => result({ active: false })),
    });

    const snapshot = await flow.toggle(true);

    expect(snapshot.isEnabled).toBe(false);
    expect(snapshot.lastStatus).toBe(LED_TEST_STATUS.PATTERN_NO_CALIBRATION);
  });

  it("stops the backend pattern on dispose only while one is running", async () => {
    const stopPattern = vi.fn(async () => result({ active: false }));
    const flow = createTestPatternFlow({
      startPattern: vi.fn(async () => result()),
      stopPattern,
    });

    await flow.dispose();
    expect(stopPattern).not.toHaveBeenCalled();

    await flow.toggle(true);
    await flow.dispose();
    expect(stopPattern).toHaveBeenCalledTimes(1);
    expect(flow.getSnapshot().isEnabled).toBe(false);
  });
});

describe("isTestPatternFailure", () => {
  it("separates a refusal from a preview-only run", () => {
    expect(isTestPatternFailure(LED_TEST_STATUS.PATTERN_NO_CALIBRATION)).toBe(true);
    expect(isTestPatternFailure(LED_TEST_STATUS.PATTERN_RUNTIME_ERROR)).toBe(true);
    expect(isTestPatternFailure(LED_TEST_STATUS.PATTERN_INVALID_PARAMS)).toBe(true);
    expect(isTestPatternFailure(LED_TEST_STATUS.PATTERN_PREVIEW_ONLY)).toBe(false);
    expect(isTestPatternFailure(LED_TEST_STATUS.PATTERN_STARTED)).toBe(false);
    expect(isTestPatternFailure(null)).toBe(false);
  });
});

describe("createDefaultTestPatternFlow", () => {
  beforeEach(() => {
    listed();
    startLedTestPatternMock.mockClear();
    acquireHueForTestMock.mockClear();
    releaseHueAfterTestMock.mockClear();
  });

  it("sends the edited layout, not the last saved one", async () => {
    startLedTestPatternMock.mockResolvedValue(result());
    stopLedTestPatternMock.mockResolvedValue(result({ active: false }));

    const saved = createConfig();
    const flow = createDefaultTestPatternFlow(saved);
    const edited = createConfig({ counts: { top: 9, right: 9, bottom: 9, left: 9 }, totalLeds: 36 });
    flow.setConfig(edited);

    await flow.toggle(true);

    const payload = startLedTestPatternMock.mock.calls[0][0];
    expect(payload.ledCalibration).toEqual(edited);
    // Nothing said of the strip itself is said too, or the saved one would count.
    expect(payload.tape).toEqual({});
    expect(payload.pattern.kind).toBe("guide");
  });

  it("sends the draft's tape, and remembers the one it started with", async () => {
    startLedTestPatternMock.mockResolvedValue(result());
    const flow = createDefaultTestPatternFlow(createConfig(), undefined, { leds: 30 });
    expect((await flow.toggle(true)).tape).toEqual({ leds: 30 });
    flow.setConfig(createConfig(), { leds: 40 });
    expect(flow.getSnapshot().tape).toEqual({ leds: 30 });
    expect((await flow.retune()).tape).toEqual({ leds: 40 });
    expect(startLedTestPatternMock.mock.calls.map(([payload]) => payload.tape)).toEqual([{ leds: 30 }, { leds: 40 }]);
  });

  // Hardcoding `["usb"]` meant a Hue-only setup could never get anything but a preview out of the test.
  it("borrows Hue beside the strip nobody saved yet, where Hue is on", async () => {
    startLedTestPatternMock.mockResolvedValue(result());
    listed(hueRow("off"));
    await createDefaultTestPatternFlow(createConfig()).toggle(true);
    expect(startLedTestPatternMock.mock.lastCall?.[0]).toMatchObject({ targets: ["usb"] });

    listed(hueRow("ready"));
    await createDefaultTestPatternFlow(createConfig()).toggle(true);
    expect(startLedTestPatternMock.mock.lastCall?.[0]).toMatchObject({ targets: ["usb", "hue"] });
    expect(acquireHueForTestMock).toHaveBeenLastCalledWith(["usb", "hue"]);
  });

  // Hue took the test, the strip stayed dark, and the page said "On the strip": a fault to look for in the wiring.
  it.each([
    ["off", "off", false, "strip-off"],
    ["off, with no light left", "off", true, "strip-off"],
    ["unplugged", "notConnected", false, "strip-away"],
    ["unplugged, with no light left", "notConnected", true, "preview-only"],
    ["connected", "ready", false, "sending"],
    ["connected and not laid out", "oneColour", false, "sending"],
  ] as const)("says where the test goes by the strip that is laid out: %s", async (_name, way, previewOnly, mode) => {
    listed(stripRow(way, { id: "shelf" }), stripRow("lit", { id: "tv" }), hueRow("ready"));
    startLedTestPatternMock.mockResolvedValue(result({ previewOnly }));
    expect((await createDefaultTestPatternFlow(createConfig(), "shelf").toggle(true)).mode).toBe(mode);
  });

  it("hands the stream back when the start is refused, since no stop will follow", async () => {
    listed(hueRow("ready"));
    startLedTestPatternMock.mockResolvedValue(
      result({ active: false, status: { code: LED_TEST_STATUS.PATTERN_NO_CALIBRATION, message: "", details: null } }),
    );

    await createDefaultTestPatternFlow(createConfig()).toggle(true);

    expect(releaseHueAfterTestMock).toHaveBeenCalledTimes(1);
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
  it("records the layout the test started with, and none after a refusal", async () => {
    const flow = createTestPatternFlow({
      startPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result()),
      stopPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result({ active: false })),
    });
    const started = createConfig();
    flow.setConfig(started);
    expect((await flow.toggle(true)).layout).toEqual(started);

    flow.setConfig(createConfig({ direction: "ccw" }));
    // An edit alone does not reach the strip; only a (re)start does.
    expect(flow.getSnapshot().layout).toEqual(started);
    expect((await flow.toggle(false)).layout).toBeNull();
  });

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

  it("does nothing while no test runs", async () => {
    const startPattern = vi.fn<() => Promise<LedTestPatternResult>>(async () => result());
    const flow = createTestPatternFlow({ startPattern, stopPattern: vi.fn<() => Promise<LedTestPatternResult>>(async () => result()) });
    await flow.retune();
    expect(startPattern).not.toHaveBeenCalled();
  });

  // An early refusal leaves the old run going in Rust; left alone it would keep
  // driving a layout the page no longer shows, with no Stop button to end it.
  it("stops the test when the restart is refused", async () => {
    const stopPattern = vi.fn<() => Promise<LedTestPatternResult>>(async () => result({ active: false }));
    const startPattern = vi
      .fn<() => Promise<LedTestPatternResult>>()
      .mockResolvedValueOnce(result())
      .mockResolvedValueOnce(
        result({ active: false, status: { code: LED_TEST_STATUS.PATTERN_INVALID_PARAMS, message: "", details: null } }),
      );
    const flow = createTestPatternFlow({ startPattern, stopPattern });
    flow.setConfig(createConfig());
    await flow.toggle(true);

    const next = await flow.retune();

    expect(stopPattern).toHaveBeenCalledTimes(1);
    expect(next.isEnabled).toBe(false);
    expect(next.lastStatus).toBe(LED_TEST_STATUS.PATTERN_INVALID_PARAMS);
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

  it("goes on when an older run ended, and hears nothing with none running", async () => {
    const { deps, flow } = flowOf([2]);
    expect(flow.noteEnded(1)).toBe(false);
    await flow.toggle(true);
    expect(flow.noteEnded(1)).toBe(false);
    expect(flow.getSnapshot().isEnabled).toBe(true);
    expect(deps.onEnded).not.toHaveBeenCalled();
  });

  // The restart queued behind the mode that ended the test, so it lit a new one over that mode.
  it("stops a restart that came back as another run", async () => {
    const { deps, flow } = flowOf([1, 2]);
    await flow.toggle(true);

    const next = await flow.retune();

    expect(deps.stopPattern).toHaveBeenCalledTimes(1);
    expect(next.isEnabled).toBe(false);
    expect(next.lastStatus).toBeNull();
  });

  it("hands the Hue stream back without a stop, and before the next start asks for it", async () => {
    listed(hueRow("ready"));
    startLedTestPatternMock.mockClear().mockResolvedValue(result());
    stopLedTestPatternMock.mockClear();
    acquireHueForTestMock.mockClear();
    let handedBack: () => void = () => {};
    releaseHueAfterTestMock.mockClear().mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          handedBack = resolve;
        }),
    );
    const flow = createDefaultTestPatternFlow(createConfig());
    await flow.toggle(true);

    flow.noteEnded(1);
    const next = flow.toggle(true);

    expect(releaseHueAfterTestMock).toHaveBeenCalledTimes(1);
    // Everything the start does before it waits is microtasks, so all of it has run by the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(acquireHueForTestMock).toHaveBeenCalledTimes(1);
    handedBack();
    await next;
    expect(acquireHueForTestMock).toHaveBeenCalledTimes(2);
    expect(stopLedTestPatternMock).not.toHaveBeenCalled();
  });
});

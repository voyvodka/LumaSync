// Rust ends LED Setup's test by itself: a lock, a blanked display, an unplug, a mode chosen in the
// tray. The page went on saying that it runs, with its overlay up, and the next press was a stop.

import { act, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as modeApiModule from "@/features/mode/modeApi";
import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import { DISPLAY_OVERLAY_STATUS, type DisplayOverlayCommandResult } from "@/shared/contracts/display";
import { LED_TEST_STATUS, type LedTestPatternResult } from "@/shared/contracts/preview";
import { displaySnapshot } from "@/test/displays";
import { invokeFromCommands } from "@/test/mockCommands";
import { renderWithShellStores } from "@/test/shellProviders";

import { CalibrationPage } from "../CalibrationPage";
import { __resetLedSetupSourceForTests } from "../../state/ledSetupSource";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn<typeof invoke>(),
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ setFocus: () => Promise.resolve() }),
}));

vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: { load: () => Promise.resolve({}) },
}));

vi.mock("@/features/mode/modeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mode/modeApi")>()),
  acquireHueForTest: vi.fn<typeof modeApiModule.acquireHueForTest>(async () => {}),
  releaseHueAfterTest: vi.fn<typeof modeApiModule.releaseHueAfterTest>(async () => {}),
}));

const SAVED: LedCalibrationConfig = {
  counts: { top: 40, right: 20, bottom: 40, left: 20 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 120,
};

const OVERLAY_OPENED: DisplayOverlayCommandResult = { ok: true, code: DISPLAY_OVERLAY_STATUS.OPENED, message: "" };

const started = (runId: number): LedTestPatternResult => ({
  active: true,
  previewOnly: false,
  runId,
  status: { code: LED_TEST_STATUS.PATTERN_STARTED, message: "", details: null },
});

const calls: string[] = [];
/** Each start waits here for the test to answer it. */
const starts: Array<(answer: LedTestPatternResult) => void> = [];

beforeEach(() => {
  __resetLedSetupSourceForTests();
  calls.length = 0;
  starts.length = 0;
  vi.mocked(invoke).mockImplementation(
    invokeFromCommands({
      get_displays: displaySnapshot([
        { id: "display-1", label: "Display 1", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true },
      ]),
      open_display_overlay: () => {
        calls.push("open");
        return OVERLAY_OPENED;
      },
      close_display_overlay: () => {
        calls.push("close");
        return { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.CLOSED };
      },
      update_display_overlay_preview: { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED },
      start_led_test_pattern: () => {
        calls.push("start");
        return new Promise<LedTestPatternResult>((resolve) => starts.push(resolve));
      },
      stop_led_test_pattern: () => {
        calls.push("stop");
        return {
          active: false,
          previewOnly: false,
          runId: null,
          status: { code: LED_TEST_STATUS.PATTERN_STOPPED, message: "", details: null },
        };
      },
    }),
  );
});

const testButton = () => screen.findByRole("button", { name: "calibration:setup.test" });
const stopButton = () => screen.findByRole("button", { name: "calibration:setup.stop" });

async function answerStart(runId: number) {
  await waitFor(() => expect(starts).toHaveLength(1));
  await act(async () => starts.shift()?.(started(runId)));
}

async function pressTest() {
  const user = userEvent.setup();
  const page = renderWithShellStores(
    <CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />,
  );
  await screen.findByText("Display 1");
  await user.click(await testButton());
  return { user, page };
}

/** The page is back to Test, takes a press, and shows no error. */
async function expectIdle() {
  await waitFor(async () => expect(await testButton()).not.toHaveAttribute("aria-disabled"));
  expect(screen.queryByRole("alert")).toBeNull();
}

describe("CalibrationPage — a test Rust ended", () => {
  it("goes back to Test with its overlay closed, and the next press starts", async () => {
    const { user, page } = await pressTest();
    await answerStart(3);
    await stopButton();

    page.setLighting({ endedTestRun: 2 });
    await stopButton();
    page.setLighting({ endedTestRun: 3 });

    await expectIdle();
    expect(calls).toEqual(["open", "start", "close"]);

    await user.click(await testButton());
    await answerStart(4);
    await stopButton();
    expect(calls).toEqual(["open", "start", "close", "open", "start"]);
  });

  it("hears an end that arrives while the start is still on its way", async () => {
    const { page } = await pressTest();
    await waitFor(() => expect(starts).toHaveLength(1));

    page.setLighting({ endedTestRun: 3 });
    await answerStart(3);

    await expectIdle();
    expect(calls).toEqual(["open", "start", "close"]);
  });

  it("leaves a run of its own that started after the end alone", async () => {
    const { page } = await pressTest();
    await waitFor(() => expect(starts).toHaveLength(1));

    page.setLighting({ endedTestRun: 3 });
    await answerStart(4);

    await stopButton();
    expect(calls).toEqual(["open", "start"]);
  });

  it("hears an end that arrives while an edited layout restarts the test", async () => {
    const { user, page } = await pressTest();
    await answerStart(1);
    await stopButton();
    const [increaseTop] = screen.getAllByRole("button", { name: "calibration:page.aria.countIncrease" });
    await user.click(increaseTop as HTMLElement);
    await waitFor(() => expect(starts).toHaveLength(1), { timeout: 5000 });

    // The restart was answered before the end, and its reply comes after the news of it.
    page.setLighting({ endedTestRun: 1 });
    await answerStart(1);

    await expectIdle();
    expect(calls).toEqual(["open", "start", "start", "close"]);
  });

  it("takes back a restart that lit the test again over the mode that ended it", async () => {
    const { user, page } = await pressTest();
    await answerStart(1);
    await stopButton();
    const [increaseTop] = screen.getAllByRole("button", { name: "calibration:page.aria.countIncrease" });
    await user.click(increaseTop as HTMLElement);
    await waitFor(() => expect(starts).toHaveLength(1), { timeout: 5000 });

    page.setLighting({ endedTestRun: 1 });
    await answerStart(2);

    await expectIdle();
    expect(calls).toEqual(["open", "start", "start", "stop", "close"]);
  });
});

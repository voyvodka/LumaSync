// LED Setup's draft: when it counts as unsaved, what happens to it on the way
// out, how a failed save is reported, and whether a running test follows it.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";

import type * as modeApiModule from "@/features/mode/modeApi";
import type { shellStore as shellStoreType } from "@/features/persistence/shellStore";
import type { LeaveGuard } from "@/features/shell/navigationStore";
import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
import {
  DISPLAY_OVERLAY_STATUS,
  type DisplayInfo,
  type DisplayOverlayCommandResult,
} from "@/shared/contracts/display";
import { LED_TEST_STATUS, type LedTestStatusCode } from "@/shared/contracts/ledTest";
import { displaySnapshot } from "@/test/displays";
import { lightsStore } from "@/features/lights/state/lightsStore";
import { lightsNow, stripRow } from "@/test/lights";
import { invokeFromCommands } from "@/test/mockCommands";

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

const saveMock = vi.fn<typeof shellStoreType.save>();
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({}),
    save: (partial: Parameters<typeof shellStoreType.save>[0]) => saveMock(partial),
    // The layout is written as a strips update; it fails or lands through the same mock.
    update: async (update: Parameters<typeof shellStoreType.update>[0]) => {
      const partial = update({} as never) ?? {};
      await saveMock(partial);
      return partial as never;
    },
  },
}));

vi.mock("@/features/mode/modeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mode/modeApi")>()),
  acquireHueForTest: vi.fn<typeof modeApiModule.acquireHueForTest>(),
  releaseHueAfterTest: vi.fn<typeof modeApiModule.releaseHueAfterTest>(),
}));

const DISPLAYS: DisplayInfo[] = [
  { id: "display-1", label: "Display 1", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true },
];

const OVERLAY_OPENED: DisplayOverlayCommandResult = { ok: true, code: DISPLAY_OVERLAY_STATUS.OPENED, message: "" };

const SAVED: LedCalibrationConfig = {
  counts: { top: 40, right: 20, bottom: 40, left: 20 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "top-start",
  direction: "cw",
  totalLeds: 120,
};

/** Layouts each `start_led_test_pattern` call carried, in order. */
let startedWith: Array<LedCalibrationConfig | undefined> = [];
/** Status the next start answers with; a started test by default. */
let startStatus: LedTestStatusCode = LED_TEST_STATUS.PATTERN_STARTED;
/** Holds the next start's answer until released, for a press that lands mid-start. */
let startGate: Promise<void> | null = null;

beforeEach(() => {
  __resetLedSetupSourceForTests();
  startedWith = [];
  startStatus = LED_TEST_STATUS.PATTERN_STARTED;
  startGate = null;
  saveMock.mockReset().mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(
    invokeFromCommands({
      get_displays: displaySnapshot(DISPLAYS),
      open_display_overlay: OVERLAY_OPENED,
      close_display_overlay: { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.CLOSED },
      update_display_overlay_preview: { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED },
      start_led_test_pattern: ({ payload }) => {
        startedWith.push(payload.ledCalibration ?? undefined);
        const answer = () => {
          const active = startStatus === LED_TEST_STATUS.PATTERN_STARTED;
          return { active, previewOnly: false, runId: active ? 1 : null, status: { code: startStatus, message: "", details: null } };
        };
        return startGate !== null ? startGate.then(answer) : answer();
      },
      stop_led_test_pattern: {
        active: false,
        previewOnly: false,
        runId: null,
        status: { code: LED_TEST_STATUS.PATTERN_STOPPED, message: "", details: null },
      },
    }),
  );
});

interface Rendered {
  onNavigateBack: Mock<() => void>;
  onSaved: Mock<(config: LedCalibrationConfig) => void>;
  guard: () => LeaveGuard;
}

async function renderPage(props: Partial<Parameters<typeof CalibrationPage>[0]> = {}): Promise<Rendered> {
  const onNavigateBack = vi.fn<() => void>();
  const onSaved = vi.fn<(config: LedCalibrationConfig) => void>();
  let guard: LeaveGuard | null = null;
  render(
    <CalibrationPage
      onNavigateBack={onNavigateBack}
      onSaved={onSaved}
      registerLeaveGuard={(next) => {
        guard = next;
      }}
      {...props}
    />,
  );
  await screen.findByText("Display 1");
  return {
    onNavigateBack,
    onSaved,
    guard: () => {
      if (!guard) throw new Error("no leave guard registered");
      return guard;
    },
  };
}

const increaseTop = () => screen.getAllByRole("button", { name: "calibration:page.aria.countIncrease" });

describe("CalibrationPage — a saved strip", () => {
  const desk = (layout: LedCalibrationConfig) => stripRow("lit", { id: "desk", layout });

  // Rust sends the list again whenever any light changes, and the panel hands the page what it holds.
  it("keeps an unsaved edit through new lists, and saves it on the strip by its id", async () => {
    const user = userEvent.setup();
    const asked: unknown[] = [];
    const commands = vi.mocked(invoke).getMockImplementation()!;
    vi.mocked(invoke).mockImplementation((command, args) => {
      if (command === "get_lights") return Promise.resolve(lightsNow(desk(SAVED)));
      if (command !== "update_light") return commands(command, args);
      asked.push(args);
      return Promise.resolve({ status: { code: "LIGHT_NOT_SAVED", message: "", details: null }, snapshot: lightsNow(desk(SAVED)) });
    });
    const page = (saved: LedCalibrationConfig) => (
      <CalibrationPage stripId="desk" initialConfig={saved} onNavigateBack={() => {}} onSaved={() => {}} />
    );
    const { rerender } = render(page(SAVED));
    await screen.findByText("Display 1");
    await user.click(increaseTop()[0]);
    const save = () => screen.getByRole("button", { name: "calibration:overlay.save" });
    expect(save()).toHaveAttribute("title", "calibration:setup.unsaved");

    act(() => void lightsStore.ingest(lightsNow({ ...desk(SAVED), state: "silent" })));
    rerender(page({ ...SAVED }));
    expect(save()).toHaveAttribute("title", "calibration:setup.unsaved");

    await user.click(save());
    expect(asked).toEqual([{ id: "desk", change: { layout: expect.objectContaining({ totalLeds: 122 }) } }]);
    // Not saved: the draft is still there to try again.
    expect(save()).toHaveAttribute("title", "calibration:setup.unsaved");
    expect(saveMock).not.toHaveBeenCalled();
  });
});

describe("CalibrationPage — a failed save", () => {
  it("says so, keeps the draft, and Retry saves it", async () => {
    const user = userEvent.setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    saveMock.mockRejectedValueOnce(new Error("disk full"));
    const page = await renderPage({ initialConfig: SAVED });
    await user.click(increaseTop()[0]);

    await user.click(screen.getByRole("button", { name: "calibration:overlay.save" }));

    expect(await screen.findByText("calibration:overlay.errors.saveFailed")).toBeInTheDocument();
    expect(screen.getByText("disk full")).toBeInTheDocument();
    expect(consoleError).toHaveBeenCalledWith(
      "[LumaSync] LED Setup could not save the layout:",
      expect.any(Error),
    );
    expect(page.onSaved).not.toHaveBeenCalled();
    expect(page.onNavigateBack).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "calibration:overlay.retrySave" }));

    await waitFor(() => expect(page.onSaved).toHaveBeenCalledTimes(1));
    expect(page.onSaved.mock.calls[0][0].counts.top).toBe(41);
    consoleError.mockRestore();
  });
});


// While the calibration overlay moves between displays, LED Setup's monitor
// picker and its test-pattern button hold still (#244). The store marked the
// switch from the start, but only the settled snapshot ever reached React —
// by then the flag was already cleared — so neither control ever held still:
// a monitor picked mid-open was saved as the capture source while the overlay
// landed on the other screen, and a second press started a second test. The
// start itself (seconds on Hue) held nothing, so a press after the overlay had
// landed but before the start answered started a second test too.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type * as modeApiModule from "@/features/mode/modeApi";
import type { shellStore as shellStoreType } from "@/features/persistence/shellStore";
import { __resetShellStateWriteHealthForTests, isShellStateWriteFailing } from "@/features/persistence/writeHealth";
import {
  CAPTURE_DISPLAY_STATE,
  CHOOSE_CAPTURE_DISPLAY_STATUS,
  DISPLAY_OVERLAY_STATUS,
  type CaptureDisplayState,
  type ChooseCaptureDisplayResult,
  type DisplayInfo,
  type DisplayOverlayCommandResult,
  type DisplaySnapshot,
} from "@/shared/contracts/display";
import { LED_TEST_STATUS } from "@/shared/contracts/preview";
import { displaySnapshot } from "@/test/displays";
import { invokeFromCommands } from "@/test/mockCommands";

import type { LedCalibrationConfig } from "@/features/calibration/model/contracts";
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

/** Rust telling the page of a change of the displays. */
let announce: (snapshot: DisplaySnapshot) => void = () => {};
vi.mock("../../displayEventsApi", () => ({
  listenDisplaysChanged: (handler: (snapshot: DisplaySnapshot) => void) => {
    announce = handler;
    return Promise.resolve(() => {});
  },
}));

const saveMock = vi.fn<typeof shellStoreType.save>();
vi.mock("@/features/persistence/shellStore", () => ({
  shellStore: {
    load: () => Promise.resolve({}),
    save: (partial: Parameters<typeof shellStoreType.save>[0]) => saveMock(partial),
  },
}));

vi.mock("@/features/mode/modeApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/mode/modeApi")>()),
  acquireHueForTest: vi.fn<typeof modeApiModule.acquireHueForTest>(),
  releaseHueAfterTest: vi.fn<typeof modeApiModule.releaseHueAfterTest>(),
}));

const DISPLAYS: DisplayInfo[] = [
  { id: "display-1", label: "Display 1", builtIn: false, width: 1920, height: 1080, x: 0, y: 0, scaleFactor: 1, isPrimary: true },
  { id: "display-2", label: "Display 2", builtIn: false, width: 2560, height: 1440, x: 1920, y: 0, scaleFactor: 1, isPrimary: false },
];

const SAVED: LedCalibrationConfig = {
  counts: { top: 40, right: 20, bottom: 40, left: 20 },
  bottomMissing: 0,
  cornerOwnership: "horizontal",
  visualPreset: "vivid",
  startAnchor: "left-start",
  direction: "cw",
  totalLeds: 120,
};

const OVERLAY_OPENED: DisplayOverlayCommandResult = {
  ok: true,
  code: DISPLAY_OVERLAY_STATUS.OPENED,
  message: "",
};

/** Displays the lights were asked to follow, in order. */
let chosen: Array<string | null> = [];
/** What Rust answers a choice with; by default it saves it. */
let answerChoice: (displayId: string | null) => ChooseCaptureDisplayResult | Promise<ChooseCaptureDisplayResult> = saveChoice;
function saveChoice(displayId: string | null): ChooseCaptureDisplayResult {
  return {
    status: { code: CHOOSE_CAPTURE_DISPLAY_STATUS.SAVED, message: "", details: null },
    snapshot: displaySnapshot(DISPLAYS, displayId, chosen.length + 1),
  };
}
/** The displays as the page reads them. */
let shown: DisplaySnapshot = displaySnapshot(DISPLAYS);
/** Displays the overlay was asked to open on, in order. */
let openedOn: string[] = [];
let startCount = 0;
/** Settles every overlay open still waiting. */
let finishOpening: () => void = () => {};
/** When set, `start_led_test_pattern` waits for `finishStarting`. */
let holdStart = false;
let finishStarting: () => void = () => {};

beforeEach(() => {
  __resetLedSetupSourceForTests();
  __resetShellStateWriteHealthForTests();
  openedOn = [];
  chosen = [];
  answerChoice = saveChoice;
  shown = displaySnapshot(DISPLAYS);
  startCount = 0;
  holdStart = false;
  const pending: Array<() => void> = [];
  finishOpening = () => {
    for (const settle of pending.splice(0)) settle();
  };
  const pendingStarts: Array<() => void> = [];
  finishStarting = () => {
    for (const settle of pendingStarts.splice(0)) settle();
  };
  saveMock.mockReset().mockResolvedValue(undefined);
  vi.mocked(invoke).mockImplementation(
    invokeFromCommands({
      get_displays: () => shown,
      choose_capture_display: ({ displayId }) => {
        chosen.push(displayId);
        return answerChoice(displayId);
      },
      open_display_overlay: ({ displayId }) => {
        openedOn.push(displayId);
        return new Promise<DisplayOverlayCommandResult>((resolve) => {
          pending.push(() => resolve(OVERLAY_OPENED));
        });
      },
      close_display_overlay: { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.CLOSED },
      update_display_overlay_preview: { ...OVERLAY_OPENED, code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED },
      start_led_test_pattern: () => {
        startCount += 1;
        const started = {
          active: true,
          previewOnly: true,
          runId: 1,
          status: { code: LED_TEST_STATUS.PATTERN_PREVIEW_ONLY, message: "", details: null },
        };
        if (!holdStart) return started;
        return new Promise<typeof started>((resolve) => {
          pendingStarts.push(() => resolve(started));
        });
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

function monitorMenu(): HTMLElement {
  return screen.getByRole("button", { name: "calibration:setup.displayLabel" });
}

async function pickMonitor(user: ReturnType<typeof userEvent.setup>, label: string) {
  await user.click(monitorMenu());
  await user.click(screen.getByRole("option", { name: new RegExp(label) }));
  // A pick is handed over once its tint lands, and the list then settles out.
  await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
}

function runButton(): HTMLElement {
  return screen.getByRole("button", { name: "calibration:setup.test" });
}

/** Renders the page with both monitors listed and starts the test pattern,
 * leaving the overlay open in flight. */
async function startTestWithOverlayOpening() {
  const user = userEvent.setup();
  render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
  await screen.findByText("Display 1");
  await user.click(runButton());
  await waitFor(() => expect(openedOn).toEqual(["display-1"]));
  return user;
}

describe("CalibrationPage — while the overlay switches display", () => {
  it("marks the monitor picker and the test button busy, and clears it once the overlay lands", async () => {
    await startTestWithOverlayOpening();

    expect(monitorMenu()).toHaveAttribute("aria-busy", "true");
    expect(runButton()).toHaveAttribute("aria-disabled", "true");

    await act(async () => finishOpening());

    await waitFor(() => expect(monitorMenu()).not.toHaveAttribute("aria-busy"));
  });

  it("keeps the busy controls focusable, so a keyboard user is not dropped to the page", async () => {
    await startTestWithOverlayOpening();

    // A natively disabled button loses focus the moment it is disabled.
    expect(monitorMenu()).not.toBeDisabled();
    expect(runButton()).not.toBeDisabled();
  });

  it("does not save a monitor picked mid-switch over the one the overlay lands on", async () => {
    const user = await startTestWithOverlayOpening();

    await pickMonitor(user, "Display 2");
    await act(async () => finishOpening());

    await waitFor(() => expect(screen.getByRole("button", { name: "calibration:setup.stop" })).toBeInTheDocument());
    expect(chosen).toEqual([]);
    expect(openedOn).toEqual(["display-1"]);
  });

  it("starts one test pattern, not two, when the button is pressed again mid-switch", async () => {
    const user = await startTestWithOverlayOpening();

    await user.click(runButton());
    await act(async () => finishOpening());

    await waitFor(() => expect(screen.getByRole("button", { name: "calibration:setup.stop" })).toBeInTheDocument());
    // Let a second toggle, had one been queued, reach the backend.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(startCount).toBe(1);
  });
});

describe("CalibrationPage — while the test pattern starts", () => {
  it("starts one test pattern, not two, when the button is pressed again after the overlay landed", async () => {
    holdStart = true;
    const user = await startTestWithOverlayOpening();
    await act(async () => finishOpening());
    await waitFor(() => expect(startCount).toBe(1));

    await user.click(runButton());
    // Had the press begun a second run, its overlay open would be waiting here.
    await act(async () => finishOpening());
    await act(async () => finishStarting());
    await act(async () => finishOpening());
    await act(async () => finishStarting());

    await waitFor(() => expect(screen.getByRole("button", { name: "calibration:setup.stop" })).toBeInTheDocument());
    expect(startCount).toBe(1);
    expect(openedOn).toEqual(["display-1"]);
  });

  it("marks the test button busy until the start answers", async () => {
    holdStart = true;
    await startTestWithOverlayOpening();
    await act(async () => finishOpening());
    await waitFor(() => expect(startCount).toBe(1));

    expect(runButton()).toHaveAttribute("aria-disabled", "true");
    expect(runButton()).not.toBeDisabled();

    await act(async () => finishStarting());
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "calibration:setup.stop" })).not.toHaveAttribute("aria-disabled"),
    );
  });
});

describe("CalibrationPage — a display that comes and goes while the page is open", () => {
  const third: DisplayInfo = { ...DISPLAYS[1]!, id: "display-3", label: "Display 3" };

  it("lists it, and leaves the picker where the light comes from", async () => {
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");

    act(() => announce(displaySnapshot([...DISPLAYS, third], null, 2)));
    await user.click(monitorMenu());
    // The main display's own row leads the connected ones.
    expect(screen.getAllByRole("option")).toHaveLength(4);
    expect(screen.getByRole("option", { name: "calibration:setup.displayFollowMain" })).toHaveAttribute("aria-selected", "true");
    expect(monitorMenu()).toHaveTextContent("Display 1");
  });

  it("follows the light to the display that stands in, and back to the chosen one, with the test", async () => {
    shown = displaySnapshot(DISPLAYS, "display-2");
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await waitFor(() => expect(monitorMenu()).toHaveTextContent("Display 2"));
    await user.click(runButton());
    await waitFor(() => expect(openedOn).toEqual(["display-2"]));
    await act(async () => finishOpening());
    await waitFor(() => expect(monitorMenu()).not.toHaveAttribute("aria-busy"));

    act(() => announce(displaySnapshot([DISPLAYS[0]!], "display-2", 2)));
    expect(screen.getByText("Display 1")).toBeInTheDocument();
    await waitFor(() => expect(openedOn).toEqual(["display-2", "display-1"]));
    await act(async () => finishOpening());

    act(() => announce(displaySnapshot(DISPLAYS, "display-2", 3)));
    expect(monitorMenu()).toHaveTextContent("Display 2");
    await waitFor(() => expect(openedOn).toEqual(["display-2", "display-1", "display-2"]));
    expect(chosen).toEqual([]);
  });

  it("keeps a pick that a change announced before it was heard does not know of", async () => {
    let answer: () => void = () => {};
    answerChoice = (displayId) =>
      new Promise((resolve) => {
        answer = () => resolve({ ...saveChoice(displayId), snapshot: displaySnapshot([...DISPLAYS, third], displayId, 3) });
      });
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");
    await pickMonitor(user, "Display 2");
    await waitFor(() => expect(chosen).toEqual(["display-2"]));

    act(() => announce(displaySnapshot([...DISPLAYS, third], null, 2)));
    expect(monitorMenu()).toHaveTextContent("Display 2");
    await act(async () => answer());
    expect(monitorMenu()).toHaveTextContent("Display 2");
  });

  it("does not go back to an older answer", async () => {
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");
    act(() => announce(displaySnapshot(DISPLAYS, "display-2", 5)));
    expect(monitorMenu()).toHaveTextContent("Display 2");
    act(() => announce(displaySnapshot(DISPLAYS, null, 4)));
    expect(monitorMenu()).toHaveTextContent("Display 2");
  });
});

describe("CalibrationPage — while the chosen display is not there", () => {
  /** Rust's answer with an ultrawide TV chosen and not connected. */
  function without(
    state: CaptureDisplayState,
    displays: DisplayInfo[] = [DISPLAYS[0]!],
    revision = 1,
  ): DisplaySnapshot {
    const standIn = state === CAPTURE_DISPLAY_STATE.MISSING ? (displays[0]?.id ?? null) : null;
    return { revision, displays, capture: { state, displayId: standIn, name: "TV", width: 3440, height: 1440 }, saveFailed: false };
  }

  it.each([
    [CAPTURE_DISPLAY_STATE.WAITING, [], "calibration:setup.displayMissing"],
    [CAPTURE_DISPLAY_STATE.WAITING, DISPLAYS, "calibration:setup.displayMissing"],
    [CAPTURE_DISPLAY_STATE.MISSING, [DISPLAYS[0]!], "calibration:setup.displayMissing"],
    [CAPTURE_DISPLAY_STATE.UNSURE, DISPLAYS, "calibration:setup.displayUnsure"],
  ])("keeps its name as the title (%s)", async (state, displays, says) => {
    shown = without(state, displays);
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    expect(await screen.findByText("TV")).toBeInTheDocument();
    expect(screen.getByText(says)).toBeInTheDocument();
  });

  it("offers the one that is connected, and nothing in the list is marked", async () => {
    shown = without(CAPTURE_DISPLAY_STATE.MISSING);
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("TV");
    await user.click(monitorMenu());
    for (const option of screen.getAllByRole("option")) expect(option).toHaveAttribute("aria-selected", "false");

    await user.click(screen.getByRole("option", { name: /Display 1/ }));

    await waitFor(() => expect(chosen).toEqual(["display-1"]));
    await waitFor(() => expect(screen.queryByText("TV")).toBeNull());
  });

  it("tries the strip without the overlay, and opens that once the display is back", async () => {
    shown = without(CAPTURE_DISPLAY_STATE.MISSING);
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("TV");

    await user.click(runButton());
    await waitFor(() => expect(startCount).toBe(1));
    expect(openedOn).toEqual([]);
    await screen.findByRole("button", { name: "calibration:setup.stop" });

    const tv = { ...DISPLAYS[1]!, id: "tv", label: "TV", width: 3440 };
    act(() => announce(displaySnapshot([DISPLAYS[0]!, tv], "tv", 2)));
    await waitFor(() => expect(openedOn).toEqual(["tv"]));
    await act(async () => finishOpening());
    expect(startCount).toBe(1);
  });

  it("takes the overlay of a running test down with its display and leaves the test running", async () => {
    await startTestWithOverlayOpening();
    await act(async () => finishOpening());
    await screen.findByRole("button", { name: "calibration:setup.stop" });

    act(() => announce(without(CAPTURE_DISPLAY_STATE.WAITING, [DISPLAYS[1]!], 2)));

    await waitFor(() => expect(invoke).toHaveBeenCalledWith("close_display_overlay", { displayId: "display-1" }));
    expect(screen.getByRole("button", { name: "calibration:setup.stop" })).toBeInTheDocument();
    expect(openedOn).toEqual(["display-1"]);
  });
});

describe("CalibrationPage — the monitor picker", () => {
  it("is a listbox whose selected option is the selected monitor, and a pick is saved once it lands", async () => {
    shown = displaySnapshot(DISPLAYS, "display-1");
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");

    await user.click(monitorMenu());
    expect(screen.getByRole("listbox", { name: "calibration:setup.displayLabel" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: /Display 1/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("option", { name: /Display 2/ })).toHaveAttribute("aria-selected", "false");

    await user.click(screen.getByRole("option", { name: /Display 2/ }));

    // The tint lands on the pick first, then it is handed over and the list settles out.
    await waitFor(() => expect(chosen).toEqual(["display-2"]));
    expect(saveMock).not.toHaveBeenCalled();
    expect(monitorMenu()).toHaveTextContent("Display 2");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("opens on the display the light comes from, chosen or standing in", async () => {
    shown = displaySnapshot(DISPLAYS, "display-2");
    const page = render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await waitFor(() => expect(monitorMenu()).toHaveTextContent("Display 2"));
    page.unmount();

    __resetLedSetupSourceForTests();
    shown = displaySnapshot(DISPLAYS, "gone");
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await waitFor(() => expect(monitorMenu()).toHaveTextContent("Display 1"));
  });

  it("follows the main display again when its row is picked", async () => {
    shown = displaySnapshot(DISPLAYS, "display-2");
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await waitFor(() => expect(monitorMenu()).toHaveTextContent("Display 2"));

    await pickMonitor(user, "calibration:setup.displayFollowMain");

    await waitFor(() => expect(chosen).toEqual([null]));
    expect(monitorMenu()).toHaveTextContent("Display 1");
    await user.click(monitorMenu());
    expect(screen.getByRole("option", { name: "calibration:setup.displayFollowMain" })).toHaveAttribute("aria-selected", "true");
  });

  it("goes back to what is connected when the pick was unplugged meanwhile", async () => {
    answerChoice = (displayId) => ({
      status: { code: CHOOSE_CAPTURE_DISPLAY_STATUS.NOT_FOUND, message: "", details: displayId },
      snapshot: displaySnapshot([DISPLAYS[0]!], null, 2),
    });
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");

    await pickMonitor(user, "Display 2");

    await waitFor(() => expect(chosen).toEqual(["display-2"]));
    await waitFor(() => expect(screen.queryByText("Display 2")).toBeNull());
    expect(screen.getByText("Display 1")).toBeInTheDocument();
  });

  // The lights stay on the display they were on, so a picker left on the pick would name another.
  it("goes back to the captured display, says so and takes the test along when the pick could not be saved", async () => {
    const user = await startTestWithOverlayOpening();
    await act(async () => finishOpening());
    await waitFor(() => expect(monitorMenu()).not.toHaveAttribute("aria-busy"));
    let refuse: () => void = () => {};
    answerChoice = () =>
      new Promise((_, reject) => {
        refuse = () => reject(new Error("SHELL_STATE_WRITE_FAILED: disk full"));
      });

    await pickMonitor(user, "Display 2");
    await waitFor(() => expect(openedOn).toEqual(["display-1", "display-2"]));
    await act(async () => finishOpening());
    expect(monitorMenu()).toHaveTextContent("Display 2");
    expect(isShellStateWriteFailing()).toBe(false);

    await act(async () => refuse());

    await waitFor(() => expect(monitorMenu()).toHaveTextContent("Display 1"));
    expect(isShellStateWriteFailing()).toBe(true);
    await waitFor(() => expect(openedOn).toEqual(["display-1", "display-2", "display-1"]));
    await act(async () => finishOpening());
  });

  it("leaves a newer pick alone when an older one could not be saved", async () => {
    const user = userEvent.setup();
    let refuse: () => void = () => {};
    answerChoice = (displayId) =>
      displayId === "display-1"
        ? new Promise((_, reject) => {
            refuse = () => reject(new Error("SHELL_STATE_WRITE_FAILED: disk full"));
          })
        : saveChoice(displayId);
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");

    await pickMonitor(user, "Display 1");
    await waitFor(() => expect(chosen).toEqual(["display-1"]));
    await pickMonitor(user, "Display 2");
    await act(async () => refuse());

    await waitFor(() => expect(chosen).toEqual(["display-1", "display-2"]));
    expect(monitorMenu()).toHaveTextContent("Display 2");
  });

  // Rust restarts a capture that died on this choice; a live one is left alone.
  it("saves the selected monitor picked again, and moves nothing", async () => {
    const user = userEvent.setup();
    render(<CalibrationPage initialConfig={SAVED} onNavigateBack={() => {}} onSaved={() => {}} />);
    await screen.findByText("Display 1");

    await pickMonitor(user, "Display 1");

    await waitFor(() => expect(chosen).toEqual(["display-1"]));
    expect(monitorMenu()).toHaveTextContent("Display 1");
    expect(openedOn).toEqual([]);
  });
});

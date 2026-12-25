// App's navigation: which section the sections see, the compact → full switch a
// deep link makes, and what is persisted. The navigation store is what the
// sections read, so these go through it rather than through layout props.

import { StrictMode } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CALIBRATION,
  PAIRED,
  applyOutputsMock,
  bootDone,
  env,
  invokeMock,
  loadShellStateMock,
  nextApplyRuns,
  resetAppHarness,
  resizeToModeMock,
  saveShellStateMock,
} from "./support/appHarness";

// Every App.*.test.tsx registers the same mocks; see ./support/appHarness.tsx.
vi.mock("react-i18next", async () => (await import("./support/appHarness")).mockReactI18next);
vi.mock("@tauri-apps/api/core", async () => (await import("./support/appHarness")).mockTauriCore);
vi.mock("@tauri-apps/api/window", async () => (await import("./support/appHarness")).mockTauriWindow);
vi.mock("../features/tray/trayController", async () => (await import("./support/appHarness")).mockTrayController);
vi.mock("../features/tray/trayApi", async () => (await import("./support/appHarness")).mockTrayApi);
vi.mock("../features/updater/useAutoUpdater", async () => (await import("./support/appHarness")).mockAutoUpdater);
vi.mock("../features/persistence/windowShellState", async () => (await import("./support/appHarness")).mockWindowShellState);
vi.mock("../features/shell/windowLifecycle", async () => (await import("./support/appHarness")).mockWindowLifecycle);
vi.mock("../features/device/useDeviceConnection", async () => (await import("./support/appHarness")).mockDeviceConnection);
vi.mock("../features/device/useWledSink", async () => (await import("./support/appHarness")).mockWledSink);
vi.mock("../features/calibration/state/entryFlow", async () => (await import("./support/appHarness")).mockEntryFlow);
vi.mock("../features/mode/state/modeGuard", async () => (await import("./support/appHarness")).mockModeGuard);
vi.mock("../features/mode/modeApi", async () => (await import("./support/appHarness")).mockModeApi);
vi.mock("../features/mode/lightingRuntimeEventsApi", async () => (await import("./support/appHarness")).mockLightingRuntimeEvents);
vi.mock("../features/telemetry/runtimeHealthEventsApi", async () => (await import("./support/appHarness")).mockRuntimeHealthEvents);
vi.mock("../features/settings/SettingsLayout", async () => (await import("./support/appHarness")).mockSettingsLayout);
vi.mock("../features/hue/hueHealthApi", async () => (await import("../features/hue/__tests__/fakeHueHealth")).fakeHueHealthApi);

import App from "../App";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { resetHealth } from "../features/hue/__tests__/fakeHueHealth";
import { setSceneEdit } from "../features/scenes/state/scenesStore";
import { SHELL_COMMANDS } from "../shared/contracts/shell";
import { ConfirmDialog } from "../shared/ui/ConfirmDialog/ConfirmDialog";

beforeEach(() => {
  vi.clearAllMocks();
  // Module-level store: without this a prior test's snapshot leaks into the next one.
  __resetHueHealthStoreForTests();
  resetHealth();
  resetAppHarness();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("App navigation", () => {
  it("routes a calibration refusal to LED Setup, over Devices", async () => {
    render(<App />);
    await bootDone();
    nextApplyRuns({}, "OUTPUTS_CALIBRATION_REQUIRED");

    await act(async () => {
      screen.getByText("set-ambilight").click();
    });

    await waitFor(() => expect(screen.getByTestId("led-setup")).toHaveTextContent("primary"));
    expect(screen.getByTestId("active-section")).toHaveTextContent("devices");
    // From compact too: the page it needs is in the full window.
    await waitFor(() => expect(screen.getByTestId("ui-mode")).toHaveTextContent("full"));
  });

  it("opens LED Setup on the strip asked for, and back lands on Devices", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ uiMode: "full", ledCalibration: CALIBRATION });
    render(<App />);
    await bootDone();

    await user.click(screen.getByText("open-led-setup"));
    expect(screen.getByTestId("led-setup")).toHaveTextContent("strip-1");
    expect(screen.getByTestId("active-section")).toHaveTextContent("devices");
    expect(saveShellStateMock).toHaveBeenCalledWith(expect.objectContaining({ lastSection: "devices" }));

    await user.click(screen.getByText("close-led-setup"));
    expect(screen.getByTestId("led-setup")).toHaveTextContent("closed");
    expect(screen.getByTestId("active-section")).toHaveTextContent("devices");
  });

  it("opens the saved section at boot and persists a tab change", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ lastSection: "system", uiMode: "full", ledCalibration: CALIBRATION });

    render(<App />);

    await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
    expect(screen.getByTestId("ui-mode")).toHaveTextContent("full");

    await user.click(screen.getByTestId("section-tab-devices"));

    await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
    await waitFor(() => expect(saveShellStateMock).toHaveBeenCalledWith({ lastSection: "devices" }));
    // Already full: a tab change never resizes the window.
    expect(resizeToModeMock).not.toHaveBeenCalled();
    // Only a notice names a Devices category.
    expect(screen.getByTestId("device-category")).toHaveTextContent("");
  });

  // Left open on another page or behind compact, the edit kept every listed app's light from starting.
  it("holds the apps' lights off for an edit only while its page is in front of the user", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ lastSection: "lights", uiMode: "full", ledCalibration: CALIBRATION });
    const rest = invokeMock.getMockImplementation()!;
    invokeMock.mockImplementation((command: string) =>
      command === SHELL_COMMANDS.GET_MAIN_WINDOW_VISIBILITY ? Promise.resolve({ visible: true }) : rest(command),
    );
    render(<App />);
    await bootDone();
    const told = () => invokeMock.mock.calls.filter(([command]) => command === "hold_app_lights").map(([, args]) => args.held);
    expect(told()).toEqual([false]);

    const before = { mode: { kind: "off" as const }, smoothing: "moderate" as const, forApp: false };
    act(() => setSceneEdit({ sceneId: null, name: "", before }));
    expect(told()).toEqual([false, true]);
    await user.click(screen.getByTestId("section-tab-devices"));
    await waitFor(() => expect(told()).toEqual([false, true, false]));
    await user.click(screen.getByTestId("section-tab-lights"));
    await waitFor(() => expect(told()).toEqual([false, true, false, true]));
    act(() => screen.getByTestId("ui-mode-toggle").click());
    await waitFor(() => expect(screen.getByTestId("ui-mode")).toHaveTextContent("compact"));
    expect(told()).toEqual([false, true, false, true, false]);
    act(() => setSceneEdit(null));
  });

  it("takes a notice's Devices link from compact to full, on the category it names", async () => {
    loadShellStateMock.mockResolvedValue({
      lastSection: "lights",
      uiMode: "compact",
      hasCompletedOnboarding: true,
      ledCalibration: CALIBRATION,
      ...PAIRED,
      lastOutputTargets: ["usb", "hue"],
    });
    nextApplyRuns({
      mode: { kind: "ambilight", targets: ["usb"] },
      active: true,
      activeTargets: ["usb"],
      selectedTargets: ["usb"],
      hueHeldOutReason: "unreachable",
    });

    render(<App />);

    const link = await screen.findByRole("button", { name: /shell:notices\.actions\.devices/ });
    expect(screen.getByTestId("ui-mode")).toHaveTextContent("compact");

    await act(async () => {
      link.click();
    });

    await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
    expect(screen.getByTestId("device-category")).toHaveTextContent("hue");
    await waitFor(() => expect(screen.getByTestId("ui-mode")).toHaveTextContent("full"));
    expect(resizeToModeMock).toHaveBeenCalledTimes(1);
    expect(resizeToModeMock).toHaveBeenCalledWith("full");
    await waitFor(() => expect(saveShellStateMock).toHaveBeenCalledWith({ lastSection: "devices" }));
  });

  describe("an errand from compact", () => {
    const COMPACT = { lastSection: "lights", uiMode: "compact", hasCompletedOnboarding: true, ledCalibration: CALIBRATION };
    const mode = () => screen.getByTestId("ui-mode").textContent;
    /** Pressed until it takes: a press while the last switch still fades in joins that one. */
    const pressToggleTo = (target: "compact" | "full") =>
      waitFor(() => {
        if (mode() !== target) act(() => screen.getByTestId("ui-mode-toggle").click());
        expect(mode()).toBe(target);
      });

    it("leads back by name, and the full window opens on Lights next time", async () => {
      const user = userEvent.setup();
      loadShellStateMock.mockResolvedValue(COMPACT);
      render(<App />);
      await bootDone();
      expect(screen.getByTestId("ui-mode-toggle")).toHaveAccessibleName("settings:nav.switchToFull");

      await user.click(screen.getByText("open-led-setup"));
      await waitFor(() => expect(mode()).toBe("full"));
      const back = screen.getByTestId("ui-mode-toggle");
      expect(back).toHaveAccessibleName("settings:nav.backToCompact");
      expect(back).toHaveTextContent("settings:nav.compact");

      // Another page on the way is still the same errand.
      await user.click(screen.getByTestId("section-tab-system"));
      await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
      expect(screen.getByTestId("ui-mode-toggle")).toHaveTextContent("settings:nav.compact");

      await pressToggleTo("compact");
      await waitFor(() => expect(saveShellStateMock).toHaveBeenLastCalledWith({ lastSection: "lights" }));
      expect(screen.getByTestId("ui-mode-toggle")).toHaveAccessibleName("settings:nav.switchToFull");

      await pressToggleTo("full");
      expect(screen.getByTestId("active-section")).toHaveTextContent("lights");
      // Chosen with the window button, so the button is the plain one.
      expect(screen.getByTestId("ui-mode-toggle")).toHaveAccessibleName("settings:nav.switchToCompact");
    });

    // The link went with compact: the first Tab landed on nothing, and nobody heard which page opened.
    it("puts focus on the page it opened, and leaves it where a press in the full window had it", async () => {
      const user = userEvent.setup();
      loadShellStateMock.mockResolvedValue(COMPACT);
      render(<App />);
      await bootDone();
      act(() => (document.activeElement as HTMLElement | null)?.blur());

      await act(async () => {
        void env.navigation?.goToSection("devices", "hue");
      });
      await waitFor(() => expect(mode()).toBe("full"));
      await waitFor(() => expect(document.getElementById("lm-section-panel")).toHaveFocus());

      await user.click(screen.getByTestId("section-tab-system"));
      await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
      expect(screen.getByTestId("section-tab-system")).toHaveFocus();
    });

    it("is none in the full window the user chose, whose page is kept for the next time", async () => {
      const user = userEvent.setup();
      loadShellStateMock.mockResolvedValue({ ...COMPACT, uiMode: "full" });
      render(<App />);
      await bootDone();
      await user.click(screen.getByTestId("section-tab-system"));
      await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
      expect(screen.getByTestId("ui-mode-toggle")).toHaveAccessibleName("settings:nav.switchToCompact");

      await pressToggleTo("compact");
      await pressToggleTo("full");
      expect(screen.getByTestId("active-section")).toHaveTextContent("system");
    });

    it("stays where it is while an unsaved draft is asked about, and goes back on the answer", async () => {
      const user = userEvent.setup();
      loadShellStateMock.mockResolvedValue(COMPACT);
      render(<App />);
      await bootDone();
      await user.click(screen.getByText("open-led-setup"));
      await waitFor(() => expect(mode()).toBe("full"));
      await user.click(screen.getByText("hold-leave"));

      await user.click(screen.getByTestId("ui-mode-toggle"));
      expect(mode()).toBe("full");
      expect(screen.getByTestId("led-setup")).toHaveTextContent("strip-1");

      await waitFor(() => {
        if (mode() === "full") act(() => env.heldLeave?.());
        expect(mode()).toBe("compact");
      });
      await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("lights"));
    });
  });

  // LED Setup's draft used to vanish on a tab click or the compact toggle: the
  // page unmounted and only its own Cancel ever asked.
  it("asks the open screen's leave guard before a tab change or the compact switch", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ uiMode: "full", ledCalibration: CALIBRATION });
    render(<App />);
    await bootDone();
    await user.click(screen.getByText("open-led-setup"));

    await user.click(screen.getByText("hold-leave"));
    await user.click(screen.getByTestId("section-tab-lights"));
    expect(screen.getByTestId("led-setup")).toHaveTextContent("strip-1");

    await user.click(screen.getByTestId("ui-mode-toggle"));
    // Longer than the fade-out, after which an unguarded switch would resize.
    await act(() => new Promise((resolve) => setTimeout(resolve, 500)));
    expect(screen.getByTestId("ui-mode")).toHaveTextContent("full");
    expect(resizeToModeMock).not.toHaveBeenCalled();

    // The user agreed to leave: the last move asked for goes ahead.
    await act(async () => env.heldLeave?.());
    await waitFor(() => expect(screen.getByTestId("ui-mode")).toHaveTextContent("compact"));
    // Compact has no LED Setup: it was left, and full mode does not bring it back.
    expect(screen.getByTestId("led-setup")).toHaveTextContent("closed");
  });

  // LED Setup is a step inside Devices: the Devices tab itself leaves it, and asks first.
  it("asks before the Devices tab leaves LED Setup for the Devices page", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ uiMode: "full", ledCalibration: CALIBRATION });
    render(<App />);
    await bootDone();
    await user.click(screen.getByText("open-led-setup"));

    await user.click(screen.getByText("hold-leave"));
    await user.click(screen.getByTestId("section-tab-devices"));
    expect(env.heldLeave).not.toBeNull();
    expect(screen.getByTestId("led-setup")).toHaveTextContent("strip-1");

    await act(async () => env.heldLeave?.());
    await waitFor(() => expect(screen.getByTestId("led-setup")).toHaveTextContent("closed"));
    expect(screen.getByTestId("active-section")).toHaveTextContent("devices");
  });

  it("does not ask when the tab is the one already open", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ uiMode: "full", ledCalibration: CALIBRATION });
    render(<App />);
    await bootDone();
    await user.click(screen.getByTestId("section-tab-devices"));

    await user.click(screen.getByText("hold-leave"));
    await user.click(screen.getByTestId("section-tab-devices"));

    expect(env.heldLeave).toBeNull();
  });

  it("holds the settings shortcut behind the leave guard too", async () => {
    const user = userEvent.setup();
    loadShellStateMock.mockResolvedValue({ uiMode: "full", ledCalibration: CALIBRATION });
    render(<App />);
    await bootDone();
    await user.click(screen.getByText("open-led-setup"));

    await user.click(screen.getByText("hold-leave"));
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) {
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, cancelable: true, code: "Comma", key: ",", ...modifier }),
        );
      });
    }

    expect(env.heldLeave).not.toBeNull();
    expect(screen.getByTestId("led-setup")).toHaveTextContent("strip-1");
    await act(async () => env.heldLeave?.());
    await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("system"));
    expect(screen.getByTestId("led-setup")).toHaveTextContent("closed");
  });
});

// "Leave without saving?" is modal, yet ⌥1 turned the lights off behind it, and ⌘, or a tab quietly
// changed where its answer would lead.
describe("App behind a confirm dialog", () => {
  const press = (init: KeyboardEventInit) =>
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }));
    });

  function tree(asking: boolean) {
    return (
      <>
        <App />
        {asking && (
          <ConfirmDialog title="Leave?" body="Unsaved" confirmLabel="Leave" cancelLabel="Stay" onConfirm={() => {}} onCancel={() => {}} />
        )}
      </>
    );
  }

  it("holds the shortcuts, the tabs and the mode toggle until it is answered", async () => {
    loadShellStateMock.mockResolvedValue({ uiMode: "full", lastSection: "lights", ledCalibration: CALIBRATION });
    const { rerender } = render(tree(true));
    await bootDone();
    const before = applyOutputsMock.mock.calls.length;
    const devices = screen.getByTestId("section-tab-devices");

    press({ code: "Digit1", key: "1", altKey: true });
    for (const modifier of [{ metaKey: true }, { ctrlKey: true }]) press({ code: "Comma", key: ",", ...modifier });
    act(() => devices.click());
    act(() => screen.getByText("open-led-setup").click());

    expect(devices.closest("[role=tablist]")).toHaveAttribute("data-locked");
    expect(screen.getByTestId("ui-mode-toggle")).toHaveAttribute("data-locked");
    expect(applyOutputsMock.mock.calls.length).toBe(before);
    expect(screen.getByTestId("active-section")).toHaveTextContent("lights");

    rerender(tree(false));
    press({ code: "Digit1", key: "1", altKey: true });
    await waitFor(() => expect(applyOutputsMock.mock.calls.length).toBe(before + 1));
    act(() => devices.click());
    await waitFor(() => expect(screen.getByTestId("active-section")).toHaveTextContent("devices"));
  });

  // The tabs and the toggle are what usually raise the question, and they are inert until it is gone.
  it.each(["section-tab-devices", "ui-mode-toggle"])("gives focus back to %s once it is answered", async (opener) => {
    const focus = HTMLElement.prototype.focus;
    // A browser ignores focus() inside an inert subtree; the test DOM does not.
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (this: HTMLElement) {
      if (this.closest("[inert]") === null) focus.call(this);
    });
    loadShellStateMock.mockResolvedValue({ uiMode: "full", lastSection: "lights", ledCalibration: CALIBRATION });
    const { rerender } = render(<StrictMode>{tree(false)}</StrictMode>);
    await bootDone();
    screen.getByTestId(opener).focus();

    rerender(<StrictMode>{tree(true)}</StrictMode>);
    expect(screen.getByRole("dialog")).toContainElement(document.activeElement as HTMLElement);
    expect(screen.getByTestId(opener).closest("[inert]")).not.toBeNull();
    rerender(<StrictMode>{tree(false)}</StrictMode>);

    await waitFor(() => expect(screen.getByTestId(opener)).toHaveFocus());
  });
});

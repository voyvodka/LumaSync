// App's launch: the lighting restore it asks Rust for, and the window a first start opens in.

import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  bootDone,
  hueState,
  CALIBRATION,
  choices,
  env,
  installInvokeDispatch,
  loadShellStateMock,
  nextApplyRuns,
  PAIRED,
  publish,
  resetAppHarness,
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
vi.mock("../features/device/useSerialPorts", async () => (await import("./support/appHarness")).mockSerialPorts);
vi.mock("../features/mode/state/modeGuard", async () => (await import("./support/appHarness")).mockModeGuard);
vi.mock("../features/mode/modeApi", async () => (await import("./support/appHarness")).mockModeApi);
vi.mock("../features/mode/lightingRuntimeEventsApi", async () => (await import("./support/appHarness")).mockLightingRuntimeEvents);
vi.mock("../features/telemetry/runtimeHealthEventsApi", async () => (await import("./support/appHarness")).mockRuntimeHealthEvents);
vi.mock("../features/settings/SettingsLayout", async () => (await import("./support/appHarness")).mockSettingsLayout);
vi.mock("../features/hue/hueHealthApi", async () => (await import("../features/hue/__tests__/fakeHueHealth")).fakeHueHealthApi);

import App from "../App";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { resetHealth } from "../features/hue/__tests__/fakeHueHealth";

beforeEach(() => {
  vi.clearAllMocks();
  // Module-level store: without this a prior test's snapshot leaks into the next one.
  __resetHueHealthStoreForTests();
  resetHealth();
  resetAppHarness();
});

describe("App boot", () => {
  describe("the launch restore", () => {
    it("asks Rust once, and shows what it says runs", async () => {
      nextApplyRuns({
        mode: { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.5 } },
        active: true,
        activeTargets: ["usb"],
      });

      render(<App />);

      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("solid"));
      expect(choices()).toEqual([{ origin: "boot" }]);
    });

    it("shows Off when Rust ran nothing, with the lights still switched on", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ledCalibration: CALIBRATION, ...PAIRED });
      nextApplyRuns({ selectedTargets: ["usb", "hue"] });

      render(<App />);

      await bootDone();
      await waitFor(() => expect(screen.getByTestId("lights-on")).toHaveTextContent("strip-1,hue"));
      expect(screen.getByTestId("active-mode")).toHaveTextContent("off");
    });

    // The wait is Hue's own word, "Waiting"; only giving up raises a notice.
    it("raises no notice while it waits for a bridge that still holds the last session", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", uiMode: "full", ledCalibration: CALIBRATION, ...PAIRED });
      render(<App />);
      await bootDone();

      publish({ bootHueRetry: "waiting" });
      await waitFor(() => expect(hueState()).toHaveTextContent("waiting"));
      expect(screen.queryByTestId("shell-notice-slot")?.getAttribute("data-queue") ?? "").not.toContain(
        "hue-boot-retry",
      );

      publish({ bootHueRetry: "gaveUp" });
      await waitFor(() =>
        expect(screen.getByTestId("shell-notice-slot").getAttribute("data-queue")).toContain("hue-boot-retry"),
      );
    });
  });

  describe("a first start", () => {
    const nothing = () => {
      env.isConnected = false;
      installInvokeDispatch(false);
    };
    const wentFull = { uiMode: "full", hasCompletedOnboarding: true };

    it("opens the full window, keeps it, and says nothing over the list", async () => {
      nothing();
      loadShellStateMock.mockResolvedValue({ lastSection: "general" });
      render(<App />);
      await bootDone();
      expect(screen.getByTestId("ui-mode")).toHaveTextContent("full");
      expect(saveShellStateMock).toHaveBeenCalledWith(wentFull);
      expect(screen.queryByTestId("shell-notice-slot")?.getAttribute("data-queue") ?? "").toBe("");
    });

    // An update keeps the window the user had, and what they have is no first start.
    it("is none for an install with a light, a chosen window or the first steps behind it", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ledCalibration: CALIBRATION });
      const { unmount } = render(<App />);
      await bootDone();
      expect(screen.getByTestId("ui-mode")).toHaveTextContent("compact");
      unmount();
      nothing();
      loadShellStateMock.mockResolvedValue({ lastSection: "general", hasCompletedOnboarding: true });
      render(<App />);
      await bootDone();
      expect(screen.getByTestId("ui-mode")).toHaveTextContent("compact");
      expect(saveShellStateMock).not.toHaveBeenCalledWith(wentFull);
    });
  });
});

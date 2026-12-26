// App's lighting wiring: every choice goes to the Rust transaction, the Hue
// chip reads the snapshot and the stream's health, the strip coming and going,
// and the local sink the Lights screen is handed.

import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { applyOutputsMock, bootDone, choices, nextApplyRuns, publish, resetAppHarness, retuneLightingMock, saveShellStateMock } from "./support/appHarness";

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
vi.mock("../features/mode/modeApi", async () => (await import("./support/appHarness")).mockModeApi);
vi.mock("../features/mode/lightingRuntimeEventsApi", async () => (await import("./support/appHarness")).mockLightingRuntimeEvents);
vi.mock("../features/telemetry/runtimeHealthEventsApi", async () => (await import("./support/appHarness")).mockRuntimeHealthEvents);
vi.mock("../features/settings/SettingsLayout", async () => (await import("./support/appHarness")).mockSettingsLayout);
vi.mock("../features/hue/hueHealthApi", async () => (await import("../features/hue/__tests__/fakeHueHealth")).fakeHueHealthApi);

import App from "../App";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { resetHealth } from "../features/hue/__tests__/fakeHueHealth";
import { __resetRuntimeHealthForTests } from "../features/telemetry/runtimeHealthSource";

beforeEach(() => {
  vi.clearAllMocks();
  // Module-level store: without this a prior test's snapshot leaks into the next one.
  __resetHueHealthStoreForTests();
  resetHealth();
  // Module-level too: the runtime-health listener is attached once, by the first App mount.
  __resetRuntimeHealthForTests();
  resetAppHarness();
});

describe("App lighting", () => {
  describe("choices go to the transaction, and nothing else", () => {
    it("sends a mode click as one apply_outputs and saves nothing itself", async () => {
      render(<App />);
      await bootDone();

      await act(async () => {
        screen.getByText("set-off").click();
      });

      await waitFor(() =>
        expect(choices()).toContainEqual({ mode: { kind: "off" }, origin: "user" }),
      );
      expect(saveShellStateMock).not.toHaveBeenCalledWith(expect.objectContaining({ lightingMode: expect.anything() }));
    });

    it("takes the Off shortcut while a choice waits on the bridge, and no other mode's", async () => {
      render(<App />);
      await bootDone();
      const press = (code: string) =>
        act(async () => {
          document.dispatchEvent(new KeyboardEvent("keydown", { code, altKey: true, bubbles: true }));
        });
      applyOutputsMock.mockImplementationOnce(() => new Promise(() => {}));
      await press("Digit3");
      await waitFor(() => expect(screen.getByTestId("transitioning").textContent).toBe("true"));
      const sent = choices().length;

      await press("Digit4");
      expect(choices()).toHaveLength(sent);
      await press("Digit1");
      await waitFor(() => expect(choices().slice(sent)).toEqual([{ mode: { kind: "off" }, origin: "user" }]));
    });

    it("switches a light by its id, and writes nothing itself", async () => {
      render(<App />);
      await bootDone();

      await act(async () => {
        screen.getByText("switch-hue-on").click();
      });

      await waitFor(() => expect(choices()).toContainEqual({ lights: { hue: true }, origin: "user" }));
      expect(saveShellStateMock).not.toHaveBeenCalledWith(
        expect.objectContaining({ lastOutputTargets: expect.anything() }),
      );
    });

    // With nothing running it is a stop the bridge did not confirm: asked for again, and Hue stays the user's.
    it("switches Hue off for the Hue page's stop, and repeats the Off while the lights are off", async () => {
      nextApplyRuns({ mode: { kind: "ambilight" }, active: true, activeTargets: ["usb", "hue"], selectedTargets: ["usb", "hue"] });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));
      const stop = () => act(async () => screen.getByText("device-stop-hue").click());

      await stop();
      await waitFor(() => expect(choices()).toContainEqual({ lights: { hue: false }, origin: "user" }));

      publish({ mode: { kind: "off" }, active: false, activeTargets: ["hue"] });
      await stop();
      await waitFor(() => expect(applyOutputsMock).toHaveBeenLastCalledWith({ mode: { kind: "off" }, origin: "user" }));
    });
  });

  /**
   * On hardware the old orchestrator sent `set_lighting_mode` 68 times in a
   * session, twenty of them in one second. A nudge within the running kind is
   * now a retune — coalesced and deduped — and never a mode apply.
   */
  describe("no storm", () => {
    it("turns repeated identical updates into one retune and no apply", async () => {
      nextApplyRuns({
        mode: { kind: "ambilight", ambilight: { brightness: 1 } },
        active: true,
        activeTargets: ["usb"],
      });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));

      for (const label of ["set-ambilight", "set-ambilight-reordered", "set-ambilight", "set-ambilight-reordered"]) {
        await act(async () => {
          screen.getByText(label).click();
        });
      }

      await waitFor(() => expect(retuneLightingMock).toHaveBeenCalledTimes(1));
      expect(choices()).toEqual([{ origin: "boot" }]);
    });
  });
});

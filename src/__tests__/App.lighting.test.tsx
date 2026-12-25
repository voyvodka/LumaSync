// App's lighting wiring: every choice goes to the Rust transaction, the Hue
// chip reads the snapshot and the stream's health, the strip coming and going,
// and the local sink the Lights screen is handed.

import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  CALIBRATION,
  PAIRED,
  applyOutputsMock,
  bootDone,
  choices,
  env,
  hueState,
  hueStream,
  installInvokeDispatch,
  invokeMock,
  loadShellStateMock,
  nextApplyRuns,
  publish,
  resetAppHarness,
  retuneLightingMock,
  saveShellStateMock,
  syncLocalOutputs,
  telemetryPolls,
  TEST_PORT,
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
import { connectionEvents, wledConnectionEvents } from "../features/device/connectionEvents";
import { hueCredentialEvents } from "../features/hue/hueCredentialEvents";
import { __resetHueHealthStoreForTests } from "../features/hue/state/hueHealthStore";
import { fakeHueHealthApi, resetHealth, setHealth } from "../features/hue/__tests__/fakeHueHealth";
import { LIGHTS_COMMANDS } from "@/shared/contracts/lights";
import { NO_RUNTIME_HEALTH_ISSUES } from "@/shared/contracts/telemetry";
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

    it("restarts the light that runs without choosing it, since it can be an app's", async () => {
      render(<App />);
      await bootDone();
      act(() => {
        publish({ mode: { kind: "ambilight", ambilight: { brightness: 0.6 } }, active: true, forApp: true });
        env.pushHealth?.({ ...NO_RUNTIME_HEALTH_ISSUES, workerStopped: true });
      });
      const restart = await screen.findByTestId("worker-stopped-restart");
      const sent = choices().length;

      await act(async () => restart.click());

      await waitFor(() =>
        expect(choices().slice(sent)).toEqual([
          { mode: { kind: "ambilight" }, origin: "user", scene: { level: null, adjusts: true } },
        ]),
      );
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

    it("hands no settings re-dispatch to the layout: Rust re-applies a saved setting itself", async () => {
      render(<App />);
      await bootDone();

      const actions = Object.keys(env.lastLightingActions ?? {});
      for (const handler of [
        "onColorCorrectionChange",
        "onFirmwareProfileChange",
        "onChipTypeChange",
        "onColorOrderChange",
        "onSelectedDisplayIdChange",
        "onHueIntensityPresetChange",
      ]) {
        expect(env.lastLayoutProps[handler], handler).toBeUndefined();
      }
      // Nor through the lighting store the sections read instead of props.
      expect(actions.sort()).toEqual(["changeMode", "stopHue", "switchLight"]);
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

  describe("Hue's word reads the snapshot and the stream's health", () => {
    it("calls a driven, running stream streaming", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["hue"] });
      setHealth(hueStream("Running"));
      nextApplyRuns({
        mode: { kind: "ambilight", targets: ["hue"] },
        active: true,
        activeTargets: ["hue"],
        selectedTargets: ["hue"],
      });

      render(<App />);

      await waitFor(() => expect(screen.getByTestId("hue-shown-state")).toHaveTextContent("streaming"));
    });

    it("reads a retrying bridge as reconnecting, not streaming", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["hue"] });
      setHealth(hueStream("Reconnecting"));
      nextApplyRuns({
        mode: { kind: "ambilight", targets: ["hue"] },
        active: true,
        activeTargets: ["hue"],
        selectedTargets: ["hue"],
      });

      render(<App />);

      await waitFor(() => expect(screen.getByTestId("hue-shown-state")).toHaveTextContent("reconnecting"));
    });

    it("does not call a stream the backend reports dead a session", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["hue"] });
      setHealth(hueStream("Failed"));
      nextApplyRuns({
        mode: { kind: "ambilight", targets: ["hue"] },
        active: true,
        activeTargets: ["hue"],
        selectedTargets: ["hue"],
      });

      render(<App />);

      await waitFor(() => expect(fakeHueHealthApi.watchHueHealth).toHaveBeenCalled());
      await waitFor(() => expect(screen.getByTestId("hue-shown-state")).toHaveTextContent("none"));
      // The health poll only reads: the re-apply it used to force was redundant.
      expect(choices()).toEqual([{ origin: "boot" }]);
    });

    it("shows Hue held out of a running mode in its word", async () => {
      loadShellStateMock.mockResolvedValue({
        lastSection: "general",
        uiMode: "full",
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

      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));
      expect(hueState().textContent).not.toBe("");
      await waitFor(() =>
        expect(screen.getByTestId("shell-notice-slot").getAttribute("data-queue")).toContain("hue-left-out"),
      );
    });

    // Rust takes the new key before it looks at the light again, so the row can still ask for a pairing.
    it.each(["repair", "ready"] as const)("brings a Hue into the running mode that is paired again while its row says %s", async (way) => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["usb", "hue"] });
      env.hueWay = way;
      nextApplyRuns({
        mode: { kind: "solid", targets: ["usb"] },
        active: true,
        activeTargets: ["usb"],
        selectedTargets: ["usb"],
        missingTargets: ["hue"],
        hueHeldOutReason: "auth",
      });
      render(<App />);
      await bootDone();
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("solid"));

      act(() => hueCredentialEvents.emit({ reason: "paired" }));

      const tried = () => invokeMock.mock.calls.filter(([command]) => command === LIGHTS_COMMANDS.RETRY_LIGHT).map(([, args]) => args);
      await waitFor(() => expect(tried()).toEqual([{ id: "hue" }]));
      expect(choices(), "its switch is on already").toEqual([{ origin: "boot" }]);
    });
  });

  describe("the strip coming and going", () => {
    it.each([
      ["strip", null, () => connectionEvents.emit({ portName: TEST_PORT })],
      ["WLED device", "192.168.1.42", () => wledConnectionEvents.emit({ ip: "192.168.1.42" })],
    ])("switches the %s on that the user connected", async (_device, wled, connect) => {
      env.activeWledIp = wled;
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["hue"] });
      nextApplyRuns({ selectedTargets: ["hue"] });

      render(<App />);
      await waitFor(() => expect(screen.getByTestId("lights-on")).toHaveTextContent(/^hue$/));
      await act(async () => connect());

      await waitFor(() => expect(choices()).toContainEqual({ lights: { "strip-1": true }, origin: "user" }));
    });

    it("says a strip that came back is off, turns that one on from there, and stops saying so when told", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", ...PAIRED, lastOutputTargets: ["hue"] });
      nextApplyRuns({ selectedTargets: ["hue"] });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("lights-on")).toHaveTextContent(/^hue$/));
      const queue = () => screen.queryByTestId("shell-notice-slot")?.getAttribute("data-queue") ?? "";

      publish({ usbHeldOutReason: "deselected" });
      await userEvent.click(await screen.findByTestId("strip-off-turn-on"));
      await waitFor(() => expect(choices()).toContainEqual({ lights: { "strip-1": true }, origin: "user" }));

      publish({ usbHeldOutReason: null });
      await waitFor(() => expect(queue()).not.toContain("strip-off"));
      publish({ usbHeldOutReason: "deselected" });
      await waitFor(() => expect(queue()).toContain("strip-off"));
      // Compact holds the second action behind the toggle.
      if (screen.queryByTestId("strip-off-hide") === null) await userEvent.click(screen.getByTestId("notice-toggle"));
      await userEvent.click(screen.getByTestId("strip-off-hide"));

      await waitFor(() => expect(queue()).not.toContain("strip-off"));
      expect(saveShellStateMock).toHaveBeenCalledWith({ hideStripOffNotice: true });
    });

    it("tells the sections which test Rust ended", async () => {
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("ended-test-run")).toHaveTextContent("0"));

      publish({ endedTestRun: 4 });

      expect(screen.getByTestId("ended-test-run")).toHaveTextContent("4");
    });

    // Rust drops and restores the strip itself: two sides acting on one cable is one too many.
    it("asks nothing of a strip that comes or goes by itself, and says what Rust did", async () => {
      loadShellStateMock.mockResolvedValue({ lastSection: "general", uiMode: "full", ...PAIRED, lastOutputTargets: ["usb", "hue"] });
      nextApplyRuns({ selectedTargets: ["usb", "hue"] });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("lights-on")).toHaveTextContent("strip-1,hue"));
      const asked = choices().length;

      env.isConnected = false;
      await act(async () => {
        await syncLocalOutputs();
        publish({ selectedTargets: ["hue"], usbHeldOutReason: "unplugged" });
      });
      // The list says it on Lights; on a page without the lights the line does.
      expect(screen.queryByTestId("shell-notice-slot")).toBeNull();
      act(() => screen.getByTestId("section-tab-system").click());
      await waitFor(() =>
        expect(screen.getByTestId("shell-notice-slot").getAttribute("data-queue")).toContain("usb-disconnected"),
      );
      env.isConnected = true;
      await act(async () => {
        await syncLocalOutputs();
      });

      expect(choices()).toHaveLength(asked);
    });
  });

  // ---------------------------------------------------------------------
  // The defect this covers: the Lights screen asked whether a *serial port*
  // was connected, so a WLED-only setup was told "no strip connected" and
  // every non-Off mode stayed disabled — while Rust was perfectly able to
  // drive the panel. App is where the two transports are folded into one
  // signal, so this is the only level at which the wiring is observable.
  // ---------------------------------------------------------------------
  describe("local output sink wiring", () => {
    it("hands the Lights screen a WLED sink when no serial port is connected", async () => {
      env.isConnected = false;
      env.activeWledIp = "192.168.1.42";
      env.driven = { kind: "wled", ip: "192.168.1.42" };
      installInvokeDispatch(false);

      render(<App />);

      await waitFor(() => {
        expect(screen.getByTestId("local-sink")).toHaveTextContent("wled:192.168.1.42");
      });
    });

    it("names the output the registry says it drives, the serial strip here", async () => {
      env.isConnected = true;
      env.activeWledIp = "192.168.1.42";
      env.driven = { kind: "serial", portName: "/dev/cu.usbserial-test" };
      installInvokeDispatch(true);

      render(<App />);

      await waitFor(() => {
        expect(screen.getByTestId("local-sink")).toHaveTextContent(
          "serial:/dev/cu.usbserial-test",
        );
      });
    });

    it("reports nothing bound when neither transport is present", async () => {
      env.isConnected = false;
      env.activeWledIp = null;
      installInvokeDispatch(false);

      render(<App />);

      await waitFor(() => {
        expect(screen.getByTestId("local-sink")).toHaveTextContent("none");
      });
    });
  });

  // The layout used to take every lighting value as a prop, two of them fresh
  // closures, so its memo never held and each App render re-rendered the page.
  describe("render boundary", () => {
    it("carries a runtime revision to the sections through the store, not by re-rendering the layout", async () => {
      nextApplyRuns({
        mode: { kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.5 } },
        active: true,
        activeTargets: ["usb"],
      });
      loadShellStateMock.mockResolvedValue({ lastSection: "general", uiMode: "full" });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("solid"));
      // Let boot's own renders settle before counting.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      const layoutBefore = env.layoutRenders;
      const probeBefore = env.layoutProbeRenders;
      const appBefore = env.appRenders;

      publish({ mode: { kind: "ambilight", ambilight: { brightness: 0.6 } }, active: true });

      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));
      // App itself re-renders…
      expect(env.appRenders).toBeGreaterThan(appBefore);
      // …the store subscriber sees it…
      expect(env.layoutProbeRenders).toBeGreaterThan(probeBefore);
      // …and the layout, which takes no props, is not re-rendered.
      expect(env.layoutRenders).toBe(layoutBefore);
    });

    it("does not re-render the shell for a pushed runtime health that changes nothing it shows", async () => {
      nextApplyRuns({
        mode: { kind: "ambilight", ambilight: { brightness: 1 } },
        active: true,
        activeTargets: ["usb"],
      });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));
      await waitFor(() => expect(env.pushHealth).not.toBeNull());
      const appBefore = env.appRenders;
      const layoutBefore = env.layoutRenders;
      const probeBefore = env.layoutProbeRenders;

      // A link budget moves the Lights note, not the shell's stall notice.
      act(() => {
        env.pushHealth?.({ ...NO_RUNTIME_HEALTH_ISSUES, linkConstrained: true, linkMaxFps: 23, linkBaud: 115200 });
      });

      expect(env.appRenders).toBe(appBefore);
      expect(env.layoutRenders).toBe(layoutBefore);
      expect(env.layoutProbeRenders).toBe(probeBefore);
    });
  });

  describe("capture stall notice", () => {
    const stallQueue = () => screen.queryByTestId("shell-notice-slot")?.getAttribute("data-queue") ?? "";

    it("raises the stall from the worker's push and polls no telemetry for it", async () => {
      nextApplyRuns({
        mode: { kind: "ambilight", ambilight: { brightness: 1 } },
        active: true,
        activeTargets: ["usb"],
      });
      render(<App />);
      await waitFor(() => expect(screen.getByTestId("active-mode")).toHaveTextContent("ambilight"));
      await waitFor(() => expect(env.pushHealth).not.toBeNull());
      // Only the one read that seeds the listener.
      await waitFor(() => expect(telemetryPolls()).toBe(1));

      act(() => {
        env.pushHealth?.({ ...NO_RUNTIME_HEALTH_ISSUES, captureFailureCode: "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND" });
      });
      await waitFor(() => expect(stallQueue()).toContain("capture-stalled"));

      act(() => {
        env.pushHealth?.(NO_RUNTIME_HEALTH_ISSUES);
      });
      await waitFor(() => expect(stallQueue()).not.toContain("capture-stalled"));

      // The old stall check polled at 1 Hz; two of its ticks would land in this.
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 2_200));
      });
      expect(telemetryPolls()).toBe(1);
    });
  });
});

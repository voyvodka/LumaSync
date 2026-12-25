import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AMBILIGHT_CAPTURE_REASON, CAPTURE_FAILURE_BUCKET } from "@/shared/contracts/capture";
import type {
  ApplyOutputsOutcome,
  ApplyOutputsResult,
  LightingOrigin,
  LightingOutcome,
  LightingRuntimeSnapshot,
} from "@/shared/contracts/lightingRuntime";
import type { LightingModeConfig } from "@/shared/contracts/mode";
import type { PreviewSession } from "@/shared/contracts/preview";
import { NO_RUNTIME_HEALTH_ISSUES, type RuntimeHealth } from "@/shared/contracts/telemetry";

const applyOutputsMock = vi.fn<typeof modeApiModule.applyOutputs>();
const retuneLightingMock = vi.fn<typeof modeApiModule.retuneLighting>();
const releaseHueOutputMock = vi.fn<typeof modeApiModule.releaseHueOutput>();
const restartHueOutputMock = vi.fn<typeof modeApiModule.restartHueOutput>();
const getLightingRuntimeMock = vi.fn<typeof modeApiModule.getLightingRuntime>();
const getScreenCapturePermissionMock = vi.fn<typeof captureApiModule.getScreenCapturePermission>();
let pushSnapshot: ((snapshot: LightingRuntimeSnapshot) => void) | null = null;

vi.mock("../../modeApi", () => ({
  applyOutputs: (...args: Parameters<typeof applyOutputsMock>) => applyOutputsMock(...args),
  retuneLighting: (...args: Parameters<typeof retuneLightingMock>) => retuneLightingMock(...args),
  releaseHueOutput: (...args: Parameters<typeof releaseHueOutputMock>) => releaseHueOutputMock(...args),
  restartHueOutput: () => restartHueOutputMock(),
  getLightingRuntime: () => getLightingRuntimeMock(),
}));

vi.mock("../../lightingRuntimeEventsApi", () => ({
  listenLightingRuntime: (cb: (snapshot: LightingRuntimeSnapshot) => void) => {
    pushSnapshot = cb;
    return Promise.resolve(() => {});
  },
}));

let health: RuntimeHealth = NO_RUNTIME_HEALTH_ISSUES;
vi.mock("@/features/telemetry/runtimeHealthSource", () => ({ readRuntimeHealth: () => health }));

let windowVisible = true;
vi.mock("@/features/shell/windowVisibility", () => ({
  isWindowVisible: () => windowVisible,
  subscribeWindowVisible: () => () => {},
}));

vi.mock("../../captureApi", () => ({
  getScreenCapturePermission: () => getScreenCapturePermissionMock(),
}));

import { BOOT_HUE_RETRY_GAVE_UP_NOTICE_MS, useLightingModeOrchestrator } from "../useLightingModeOrchestrator";
import { adoptPreviewSession } from "@/features/preview/state/previewSessionStore";
import type * as modeApiModule from "../../modeApi";
import type * as captureApiModule from "../../captureApi";

const PLAYING: PreviewSession = {
  state: "scene",
  displayId: "display-1",
  bar: { open: true, opensUp: false, side: "center", narrow: false },
  ledsHeldForCapture: false,
  lights: { strip: "lit", hue: "notSetUp" },
  scene: "spiral",
  sceneBrightness: 1,
  sceneBlackBorders: false,
};

let revision = 0;

function snapshot(overrides: Partial<LightingRuntimeSnapshot> = {}): LightingRuntimeSnapshot {
  revision += 1;
  // As Rust publishes it: a lit mode's own payload is the shared brightness.
  const mode = overrides.mode;
  const chosen =
    mode?.kind === "solid"
      ? mode.solid?.brightness
      : mode?.kind === "ambilight"
        ? mode.ambilight?.brightness
        : mode?.kind === "effect"
          ? mode.effect?.brightness
          : undefined;
  return {
    revision,
    mode: { kind: "off" },
    brightness: chosen ?? 1,
    active: false,
    activeTargets: [],
    selectedTargets: ["usb"],
    missingTargets: [],
    phase: "idle",
    requestId: null,
    hueHeldOutReason: null,
    usbHeldOutReason: null,
    bootHueRetry: null,
    lastOutcome: null,
    forApp: false,
    endedTestRun: 0,
    ...overrides,
  };
}

function reply(
  code: string,
  snap: LightingRuntimeSnapshot = snapshot(),
  outcome: Partial<ApplyOutputsOutcome> = {},
): ApplyOutputsResult {
  return {
    status: { code: code as ApplyOutputsResult["status"]["code"], message: "", details: null },
    requestId: 1,
    snapshot: snap,
    outcome: {
      hueStartCode: null,
      hueLeftOut: null,
      hueNotStarted: null,
      applyStatus: null,
      stopFailed: [],
      droppedTargets: [],
      modeEnded: false,
      wledAdvisory: null,
      ...outcome,
    },
  };
}

const running = (mode: LightingModeConfig, extra: Partial<LightingRuntimeSnapshot> = {}) =>
  snapshot({ mode, active: true, activeTargets: ["usb"], ...extra });

function mount() {
  const onRequireCalibration = vi.fn();
  const reportHueSolidColorStatus = vi.fn();
  const view = renderHook(() => useLightingModeOrchestrator({ onRequireCalibration, reportHueSolidColorStatus }));
  return { view, onRequireCalibration, reportHueSolidColorStatus };
}

async function settle(view: ReturnType<typeof mount>["view"]) {
  await waitFor(() => expect(pushSnapshot).not.toBeNull());
  await waitFor(() => expect(view.result.current).toBeDefined());
}

function publish(next: LightingRuntimeSnapshot) {
  act(() => {
    pushSnapshot?.(next);
  });
}

describe("useLightingModeOrchestrator", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    pushSnapshot = null;
    health = NO_RUNTIME_HEALTH_ISSUES;
    windowVisible = true;
    revision = 0;
    vi.spyOn(console, "error").mockImplementation(() => {});
    getLightingRuntimeMock.mockResolvedValue(snapshot());
    applyOutputsMock.mockImplementation(() => Promise.resolve(reply("OUTPUTS_APPLIED")));
    retuneLightingMock.mockResolvedValue({ status: { code: "RETUNE_APPLIED", message: "", details: null } });
    releaseHueOutputMock.mockResolvedValue(reply("OUTPUTS_APPLIED"));
    getScreenCapturePermissionMock.mockResolvedValue({ code: "SCREEN_CAPTURE_PERMISSION_GRANTED" });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("a scene", () => {
    const night: LightingModeConfig = { kind: "solid", solid: { r: 255, g: 110, b: 20, brightness: 0.12 } };

    it("shows its level on what runs, and the user's brightness on every other mode", async () => {
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "ambilight", ambilight: { brightness: 0.35 } }));
      publish(running({ ...night, level: 0.12 }, { brightness: 0.35 }));

      const { lightingMode } = view.result.current;
      expect(lightingMode.level).toBe(0.12);
      expect(lightingMode.solid?.brightness).toBe(0.12);
      expect(lightingMode.ambilight?.brightness).toBe(0.35);

      publish(snapshot({ brightness: 0.35 }));
      expect(view.result.current.lightingMode.solid?.brightness).toBe(0.35);
    });

    it("says it is one, as a choice and as a retune", async () => {
      const { view } = mount();
      await settle(view);
      await act(() => view.result.current.handleLightingModeChange(night, { level: 0.12 }));
      expect(applyOutputsMock).toHaveBeenLastCalledWith(expect.objectContaining({ scene: { level: 0.12 } }));

      publish(running(night));
      await act(() => view.result.current.handleLightingModeChange(night, { level: null }));
      expect(retuneLightingMock).toHaveBeenLastCalledWith(expect.objectContaining({ scene: { level: null } }));

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));
      expect(applyOutputsMock.mock.lastCall?.[0]).not.toHaveProperty("scene");
    });
  });

  describe("the mirror", () => {
    it("shows what the snapshot says runs, and keeps the newest revision", async () => {
      const { view } = mount();
      await settle(view);

      publish(running({ kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } }, { revision: 50 }));
      publish(snapshot({ revision: 49 }));

      expect(view.result.current.lightingMode.kind).toBe("solid");
      expect(view.result.current.activeOutputTargets).toEqual(["usb"]);
    });

    it("keeps the last colour through Off, so the controls still show it", async () => {
      const { view } = mount();
      await settle(view);

      publish(running({ kind: "solid", solid: { r: 9, g: 8, b: 7, brightness: 0.5 } }));
      // Off carries no payload; Rust still says the shared brightness.
      publish(snapshot({ brightness: 0.5 }));

      expect(view.result.current.lightingMode.kind).toBe("off");
      expect(view.result.current.lightingMode.solid).toEqual({ r: 9, g: 8, b: 7, brightness: 0.5 });
    });

    it("keeps the last effect through another mode, so choosing Effect again brings it back", async () => {
      const breathe = { id: "breathe", speed: 0.2, brightness: 0.6 } as const;
      const { view } = mount();
      await settle(view);

      publish(running({ kind: "effect", effect: breathe }));
      publish(running({ kind: "ambilight", ambilight: { brightness: 1 } }));

      expect(view.result.current.lightingMode.kind).toBe("ambilight");
      // One brightness for every mode: the effect comes back at the one Ambilight runs at.
      expect(view.result.current.lightingMode.effect).toEqual({ ...breathe, brightness: 1 });
    });

    // Solid's tile names the colour a press brings, and that is never the app's.
    it("forgets an app's colour with the app", async () => {
      const mine = { r: 9, g: 8, b: 7, brightness: 0.5 };
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "solid", solid: mine }));
      publish(running({ kind: "ambilight", ambilight: { brightness: 0.5 } }));

      publish(running({ kind: "solid", solid: { r: 250, g: 0, b: 0, brightness: 0.5 } }, { forApp: true }));
      expect(view.result.current.forApp).toBe(true);
      expect(view.result.current.lightingMode.solid?.r).toBe(250);

      publish(running({ kind: "ambilight", ambilight: { brightness: 0.5 } }));
      expect(view.result.current.forApp).toBe(false);
      expect(view.result.current.lightingMode.solid).toEqual(mine);
    });
  });

  // Rust knows how the strip went and what the mode did; this window only says it.
  describe("the strip held out of the lights", () => {
    it("raises an unplug that happens while it is open, for five seconds", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { view } = mount();
      await settle(view);
      expect(view.result.current.usbHeldOutNotice).toBeNull();

      publish(snapshot({ usbHeldOutReason: "unpluggedLightsOff" }));
      expect(view.result.current.usbHeldOutNotice).toBe("unpluggedLightsOff");

      act(() => {
        vi.advanceTimersByTime(5_000);
      });
      expect(view.result.current.usbHeldOutNotice).toBeNull();
    });

    it("takes it down when the strip is back, and raises the next one", async () => {
      const { view } = mount();
      await settle(view);

      publish(snapshot({ usbHeldOutReason: "unplugged" }));
      publish(snapshot());
      expect(view.result.current.usbHeldOutNotice).toBeNull();
      publish(snapshot({ usbHeldOutReason: "unplugged" }));

      expect(view.result.current.usbHeldOutNotice).toBe("unplugged");
    });

    // Rust can have met the port before the window was there to hear it.
    it("says a port refused at launch from the first snapshot, for six seconds", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      getLightingRuntimeMock.mockResolvedValue(snapshot({ usbHeldOutReason: "portRefused" }));
      const { view } = mount();
      await settle(view);
      expect(view.result.current.usbHeldOutNotice).toBe("portRefused");

      act(() => {
        vi.advanceTimersByTime(5_500);
      });
      expect(view.result.current.usbHeldOutNotice).toBe("portRefused");
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
      expect(view.result.current.usbHeldOutNotice).toBeNull();
    });

    it("tells of a strip that came back dark from the first snapshot, until it is lit or eight seconds pass", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      getLightingRuntimeMock.mockResolvedValue(snapshot({ usbHeldOutReason: "deselected" }));
      const { view } = mount();
      await settle(view);
      expect(view.result.current.stripOffNotice).toBe(true);
      expect(view.result.current.usbHeldOutNotice).toBeNull();

      publish(snapshot());
      expect(view.result.current.stripOffNotice).toBe(false);
      publish(snapshot({ usbHeldOutReason: "deselected" }));
      act(() => {
        vi.advanceTimersByTime(8_000);
      });
      expect(view.result.current.stripOffNotice).toBe(false);
    });

    it("says nothing of an unplug from before this window was open", async () => {
      getLightingRuntimeMock.mockResolvedValue(snapshot({ usbHeldOutReason: "unplugged" }));
      const { view } = mount();
      await settle(view);
      publish(snapshot({ usbHeldOutReason: "unplugged" }));

      expect(view.result.current.usbHeldOutNotice).toBeNull();
    });
  });

  describe("choices", () => {
    it("sends a kind change as one apply_outputs with the kind and the given payload", async () => {
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));

      expect(applyOutputsMock).toHaveBeenCalledTimes(1);
      expect(applyOutputsMock).toHaveBeenCalledWith({ mode: { kind: "solid" }, origin: "user" });
    });

    it("sends Off as a choice, whatever runs", async () => {
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "off" }));

      expect(applyOutputsMock).toHaveBeenCalledWith({ mode: { kind: "off" }, origin: "user" });
    });

    it("drops a choice an Off overtook before it was sent", async () => {
      const { view } = mount();
      await settle(view);
      let answerPermission: (() => void) | undefined;
      getScreenCapturePermissionMock.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            answerPermission = () => resolve({ code: "SCREEN_CAPTURE_PERMISSION_GRANTED" });
          }),
      );

      await act(async () => {
        const ambilight = view.result.current.handleLightingModeChange({ kind: "ambilight" });
        await view.result.current.handleLightingModeChange({ kind: "off" });
        answerPermission?.();
        await ambilight;
      });

      expect(applyOutputsMock.mock.calls).toEqual([[{ mode: { kind: "off" }, origin: "user" }]]);
      expect(view.result.current.isModeTransitioning).toBe(false);
    });

    it("sends an output change as a saved choice", async () => {
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleOutputTargetsChange(["hue", "usb"]));

      expect(applyOutputsMock.mock.calls).toEqual([[{ targets: ["usb", "hue"], origin: "user" }]]);
    });

    it("joins a second Hue release to the one in flight", async () => {
      let answer!: (value: ApplyOutputsResult) => void;
      releaseHueOutputMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { view } = mount();
      await settle(view);

      const first = view.result.current.stopHueOutput("device_surface");
      const second = view.result.current.stopHueOutput("device_surface");
      await act(async () => {
        answer(reply("OUTPUTS_APPLIED"));
        await Promise.all([first, second]);
      });

      expect(releaseHueOutputMock).toHaveBeenCalledTimes(1);
      expect(releaseHueOutputMock).toHaveBeenCalledWith("device_surface");
    });

    it("joins a second Hue restart to the one in flight, and reads its answer", async () => {
      let answer!: (value: ApplyOutputsResult) => void;
      restartHueOutputMock.mockReturnValue(new Promise((resolve) => (answer = resolve)));
      const { view } = mount();
      await settle(view);

      const first = view.result.current.restartHueOutput();
      const second = view.result.current.restartHueOutput();
      let codes: unknown;
      await act(async () => {
        answer(reply("OUTPUTS_REFUSED", snapshot({ mode: { kind: "ambilight" } }), { hueNotStarted: "auth" }));
        codes = await Promise.all([first, second]);
      });

      expect(restartHueOutputMock).toHaveBeenCalledTimes(1);
      expect(codes).toEqual(["OUTPUTS_REFUSED", "OUTPUTS_REFUSED"]);
      expect(view.result.current.hueNotStartedNotice).toBe("auth");
      expect(view.result.current.lightingMode.kind).toBe("ambilight");
    });

    it("tells the caller when a Hue restart is rejected, and lets the next one through", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      restartHueOutputMock.mockReset();
      restartHueOutputMock.mockRejectedValueOnce(new Error("not allowed"));
      restartHueOutputMock.mockResolvedValueOnce(reply("OUTPUTS_APPLIED"));
      const { view } = mount();
      await settle(view);

      let codes: unknown[] = [];
      await act(async () => {
        codes = [await view.result.current.restartHueOutput(), await view.result.current.restartHueOutput()];
      });

      expect(codes).toEqual([null, "OUTPUTS_APPLIED"]);
    });

    it("sends the launch restore as a boot request with nothing else in it", async () => {
      const { view } = mount();
      await settle(view);

      await act(() =>
        view.result.current.restoreAtBoot({
          lightingMode: {
            kind: "off",
            ambilight: { brightness: 0.3 },
            effect: { id: "cycle", speed: 0.1, brightness: 1 },
          },
        }),
      );

      expect(applyOutputsMock).toHaveBeenCalledWith({ origin: "boot" });
      // Each at the shared brightness the snapshot says, not the one saved with it.
      expect(view.result.current.lightingMode.ambilight).toEqual({ brightness: 1 });
      expect(view.result.current.lightingMode.effect).toEqual({ id: "cycle", speed: 0.1, brightness: 1 });
    });
  });

  /**
   * A setting change is one retune, never a storm. On hardware the old
   * orchestrator sent `set_lighting_mode` 68 times in a session, twenty of them
   * in one second, from drags and re-renders that each re-applied the mode.
   */
  describe("nudges within the running kind", () => {
    it("turn a drag into coalesced retunes and no apply at all", async () => {
      let answer!: () => void;
      retuneLightingMock.mockImplementationOnce(
        () => new Promise((resolve) => (answer = () => resolve({ status: { code: "RETUNE_APPLIED", message: "", details: null } }))),
      );
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "ambilight", ambilight: { brightness: 1 } }));

      for (let step = 1; step <= 20; step += 1) {
        void view.result.current.handleLightingModeChange({
          kind: "ambilight",
          ambilight: { brightness: step / 20 },
        });
      }
      expect(retuneLightingMock).toHaveBeenCalledTimes(1);
      await act(async () => {
        answer();
      });

      await waitFor(() => expect(retuneLightingMock).toHaveBeenCalledTimes(2));
      expect(retuneLightingMock.mock.calls[1][0].ambilight?.brightness).toBe(1);
      expect(applyOutputsMock).not.toHaveBeenCalled();
    });

    it("send nothing for a re-render that rebuilds the same payload", async () => {
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } }));
      const same = { kind: "solid" as const, solid: { r: 1, g: 2, b: 3, brightness: 0.5 } };

      for (let i = 0; i < 10; i += 1) {
        await act(() => view.result.current.handleLightingModeChange({ ...same, solid: { ...same.solid } }));
      }

      expect(retuneLightingMock).toHaveBeenCalledTimes(1);
      expect(applyOutputsMock).not.toHaveBeenCalled();
    });

    it("send nothing when the snapshot only echoes this window's own retune", async () => {
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 1 } }));
      const red = { kind: "solid" as const, solid: { r: 255, g: 0, b: 0, brightness: 0.5 } };

      await act(() => view.result.current.handleLightingModeChange(red));
      publish(running(red));
      await act(() => view.result.current.handleLightingModeChange({ ...red, solid: { ...red.solid } }));

      expect(retuneLightingMock).toHaveBeenCalledTimes(1);
    });

    // The popup has its own coalescer: its retune reaches this window only as a snapshot.
    it("send a value again once another window changed what runs", async () => {
      const { view } = mount();
      await settle(view);
      const red = { kind: "solid" as const, solid: { r: 255, g: 0, b: 0, brightness: 0.5 } };
      publish(running({ kind: "solid", solid: { r: 1, g: 2, b: 3, brightness: 0.5 } }));

      await act(() => view.result.current.handleLightingModeChange(red));
      publish(running(red));
      publish(running({ kind: "solid", solid: { r: 0, g: 0, b: 255, brightness: 0.5 } }));
      await act(() => view.result.current.handleLightingModeChange({ ...red, solid: { ...red.solid } }));

      expect(retuneLightingMock).toHaveBeenCalledTimes(2);
      expect(retuneLightingMock.mock.calls[1][0]).toEqual({ solid: red.solid });
    });

    // A capture that died, or a worker that stopped, comes back only on the user's word.
    it.each([
      { captureFailureCode: AMBILIGHT_CAPTURE_REASON.MONITOR_NOT_FOUND },
      { workerStopped: true },
    ])("leave a pressed-again mode to Rust while the lights are stalled (%o)", async (stalled) => {
      const { view } = mount();
      await settle(view);
      publish(running({ kind: "ambilight", ambilight: { brightness: 1 } }));

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));
      expect(applyOutputsMock).not.toHaveBeenCalled();

      health = { ...NO_RUNTIME_HEALTH_ISSUES, ...stalled };
      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight", ambilight: { brightness: 0.5 } }));
      expect(applyOutputsMock).not.toHaveBeenCalled();
      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));
      expect(applyOutputsMock).toHaveBeenCalledExactlyOnceWith({ mode: { kind: "ambilight" }, origin: "user" });
    });

    it("retune the kind a choice in flight is bringing up, rather than choose it again", async () => {
      let answer!: (value: ApplyOutputsResult) => void;
      applyOutputsMock.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
      const { view } = mount();
      await settle(view);

      const choice = view.result.current.handleLightingModeChange({ kind: "solid" });
      await act(async () => {
        await view.result.current.handleLightingModeChange({
          kind: "solid",
          solid: { r: 5, g: 5, b: 5, brightness: 1 },
        });
      });
      await act(async () => {
        answer(reply("OUTPUTS_APPLIED", running({ kind: "solid" })));
        await choice;
      });

      expect(applyOutputsMock).toHaveBeenCalledTimes(1);
      expect(retuneLightingMock).toHaveBeenCalledWith({ solid: { r: 5, g: 5, b: 5, brightness: 1 } });
    });
  });

  describe("while a test picture has the lights", () => {
    const FILM = { level: null };
    const ambilight = { brightness: 0.6, smoothingAlpha: 0.2 };
    afterEach(() => act(() => adoptPreviewSession({ state: "closed" })));

    // The snapshot goes on showing the mode the picture interrupted, and a retune would only be stored.
    const STARTING = { ...PLAYING, state: "live", sceneStarting: true } as PreviewSession;
    it.each([
      ["the interrupted mode", { kind: "ambilight" }, undefined, PLAYING],
      ["a scene of its kind", { kind: "ambilight", ambilight }, FILM, PLAYING],
      ["the mode a picture is about to interrupt", { kind: "ambilight" }, undefined, STARTING],
    ] as const)("sends a press on %s as a choice, which ends the picture", async (_what, mode, scene, session) => {
      getLightingRuntimeMock.mockResolvedValue(running({ kind: "ambilight", ambilight: { ...ambilight, brightness: 1 } }));
      const { view } = mount();
      await settle(view);
      act(() => adoptPreviewSession(session));

      await act(() => view.result.current.handleLightingModeChange(mode, scene));

      expect(applyOutputsMock).toHaveBeenCalledExactlyOnceWith({ mode, origin: "user", ...(scene ? { scene } : {}) });
      expect(retuneLightingMock).not.toHaveBeenCalled();
    });

    it("leaves a press on the running mode alone again once the picture is over", async () => {
      getLightingRuntimeMock.mockResolvedValue(running({ kind: "ambilight", ambilight }));
      const { view } = mount();
      await settle(view);
      act(() => adoptPreviewSession(PLAYING));
      act(() => adoptPreviewSession({ state: "closed" }));

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));

      expect(applyOutputsMock).not.toHaveBeenCalled();
    });
  });

  describe("notices", () => {
    it("routes a calibration refusal to the editor", async () => {
      applyOutputsMock.mockResolvedValue(reply("OUTPUTS_CALIBRATION_REQUIRED"));
      const { view, onRequireCalibration } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));

      expect(onRequireCalibration).toHaveBeenCalledOnce();
    });

    it("routes a saved layout Rust refused to the editor too", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_REFUSED", snapshot(), {
          applyStatus: {
            code: "LIGHTING_MODE_INVALID_CONFIG",
            message: "",
            details: "ledCalibration: totalLeds is 60 but the edge counts add up to 59",
          },
        }),
      );
      const { view, onRequireCalibration } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));

      expect(onRequireCalibration).toHaveBeenCalledOnce();
    });

    it("raises the backend's start failure, but keeps the probe's permission notice over an unclassified one", async () => {
      getScreenCapturePermissionMock.mockResolvedValue({ code: "SCREEN_CAPTURE_PERMISSION_DENIED" });
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_START_FAILED", snapshot(), {
          applyStatus: { code: "AMBILIGHT_MODE_START_FAILED", message: "", details: "something odd" },
        }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));

      expect(view.result.current.startFailedNotice?.bucket).toBe(CAPTURE_FAILURE_BUCKET.PERMISSION);
      expect(view.result.current.startFailedNotice?.reason).toBe(AMBILIGHT_CAPTURE_REASON.PERMISSION_DENIED);
    });

    it("clears a permission notice once a start goes through", async () => {
      getScreenCapturePermissionMock.mockResolvedValue({ code: "SCREEN_CAPTURE_PERMISSION_DENIED" });
      applyOutputsMock.mockResolvedValue(reply("OUTPUTS_APPLIED", running({ kind: "ambilight" })));
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));

      expect(view.result.current.startFailedNotice).toBeNull();
    });

    it("stays quiet at launch about a display that is simply unplugged", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_REFUSED", snapshot(), {
          applyStatus: {
            code: "AMBILIGHT_MODE_START_FAILED",
            message: "",
            details: AMBILIGHT_CAPTURE_REASON.MONITOR_NOT_FOUND,
          },
        }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.restoreAtBoot({}));

      expect(view.result.current.startFailedNotice).toBeNull();
    });

    // "Lighting didn't start" was wrong: the mode runs, on Hue.
    it("names the strip the device gate kept out, without calling it a failed start", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_APPLIED_PARTIAL", running({ kind: "solid" }, { activeTargets: ["hue"] }), {
          applyStatus: { code: "SOLID_MODE_APPLIED", message: "", details: null },
          droppedTargets: ["usb"],
        }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));

      expect(view.result.current.usbLeftOutNotice).toBe(true);
      expect(view.result.current.startFailedNotice).toBeNull();
    });

    it("says the WLED device and the layout disagree on the LED count, until an apply finds them agreeing", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_APPLIED", running({ kind: "solid" }), {
          applyStatus: { code: "SOLID_MODE_APPLIED", message: "", details: null },
          wledAdvisory: {
            code: "WLED_LIVE_LED_COUNT_MISMATCH",
            message: "",
            frameLedCount: 60,
            sinkLedCount: 120,
          },
        }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));
      expect(view.result.current.wledLengthMismatchNotice).toEqual({ panelLeds: 120, frameLeds: 60 });
      // The same mismatch again is the same occurrence: a dismissed notice stays dismissed.
      const raised = view.result.current.wledLengthMismatchNotice;
      const applies = applyOutputsMock.mock.calls.length;
      await act(() => view.result.current.handleLightingModeChange({ kind: "off" }));
      expect(applyOutputsMock.mock.calls.length).toBe(applies + 1);
      expect(view.result.current.wledLengthMismatchNotice).toBe(raised);

      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_APPLIED", running({ kind: "solid" }), {
          applyStatus: { code: "SOLID_MODE_APPLIED", message: "", details: null },
        }),
      );
      await act(() => view.result.current.handleLightingModeChange({ kind: "effect" }));
      expect(view.result.current.wledLengthMismatchNotice).toBeNull();
    });

    // A strip-only choice with no strip used to be refused without a word.
    it("says lighting did not start when the device gate refused the whole choice", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_REFUSED", snapshot(), {
          applyStatus: { code: "DEVICE_NOT_CONNECTED", message: "", details: null },
        }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));

      expect(view.result.current.startFailedNotice?.bucket).toBe(CAPTURE_FAILURE_BUCKET.OUTPUT);
      expect(view.result.current.usbLeftOutNotice).toBe(false);
    });

    it("says why a Hue-only choice did not start, until a choice runs", async () => {
      applyOutputsMock.mockResolvedValueOnce(
        reply("OUTPUTS_REFUSED", snapshot(), { hueNotStarted: "inUse", hueStartCode: "CONFIG_NOT_READY_GATE_BLOCKED" }),
      );
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "ambilight" }));
      expect(view.result.current.hueNotStartedNotice).toBe("inUse");

      applyOutputsMock.mockResolvedValueOnce(reply("OUTPUTS_APPLIED", running({ kind: "solid" })));
      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));
      expect(view.result.current.hueNotStartedNotice).toBeNull();
    });

    it("keeps a stop that did not confirm on screen for a while", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      applyOutputsMock.mockResolvedValue(reply("OUTPUTS_APPLIED_PARTIAL", snapshot(), { stopFailed: ["hue"] }));
      const { view } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "off" }));
      expect(view.result.current.stopFailedNotice).toEqual(["hue"]);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(5_000);
      });
      expect(view.result.current.stopFailedNotice).toBeNull();
    });

    it("follows the held-out reason: raised when it appears, gone when Hue joins", async () => {
      const { view } = mount();
      await settle(view);

      publish(running({ kind: "ambilight" }, { hueHeldOutReason: "unreachable" }));
      expect(view.result.current.hueLeftOutNotice).toBe("unreachable");
      expect(view.result.current.hueHeldOutReason).toBe("unreachable");

      publish(running({ kind: "ambilight" }, { activeTargets: ["usb", "hue"] }));
      expect(view.result.current.hueLeftOutNotice).toBeNull();
      expect(view.result.current.hueHeldOutReason).toBeNull();
    });

    it("keeps the busy notice up while the wait runs, and dismisses a gave-up one", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { view } = mount();
      await settle(view);

      publish(running({ kind: "ambilight" }, { hueHeldOutReason: "busy" }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(30_000);
      });
      expect(view.result.current.hueLeftOutNotice).toBe("busy");

      publish(snapshot({ bootHueRetry: "gaveUp" }));
      expect(view.result.current.bootHueRetryNotice).toBe("gaveUp");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(BOOT_HUE_RETRY_GAVE_UP_NOTICE_MS);
      });
      expect(view.result.current.bootHueRetryNotice).toBeNull();
    });

    it("reports a Solid start whose Hue colour was skipped", async () => {
      applyOutputsMock.mockResolvedValue(
        reply("OUTPUTS_APPLIED", running({ kind: "solid" }), {
          applyStatus: {
            code: "SOLID_MODE_HUE_OUTPUT_SKIPPED",
            message: "",
            details: "HUE_COLOR_APPLY_SKIPPED_NO_LIGHTS",
          },
        }),
      );
      const { view, reportHueSolidColorStatus } = mount();
      await settle(view);

      await act(() => view.result.current.handleLightingModeChange({ kind: "solid" }));

      expect(reportHueSolidColorStatus).toHaveBeenCalledWith("HUE_COLOR_APPLY_SKIPPED_NO_LIGHTS");
    });
  });

  /**
   * The tray and the popup have no notice strip of their own; their answers
   * reach this window only as the snapshot's `lastOutcome`, and used to reach
   * no window at all.
   */
  describe("a choice made elsewhere", () => {
    function outcomeOf(
      requestId: number,
      origin: LightingOrigin,
      code: string,
      outcome: Partial<ApplyOutputsOutcome> = {},
    ): LightingOutcome {
      const answer = reply(code, snapshot(), outcome);
      return { requestId, origin, kind: "ambilight", status: answer.status, outcome: answer.outcome };
    }

    const permissionDenied: Partial<ApplyOutputsOutcome> = {
      applyStatus: {
        code: "AMBILIGHT_MODE_START_FAILED",
        message: "",
        details: AMBILIGHT_CAPTURE_REASON.PERMISSION_DENIED,
      },
    };

    it("raises the notice this window raises for its own choice", async () => {
      const { view } = mount();
      await settle(view);
      await waitFor(() => expect(getLightingRuntimeMock).toHaveBeenCalled());

      publish(snapshot({ lastOutcome: outcomeOf(7, "tray", "OUTPUTS_START_FAILED", permissionDenied) }));

      expect(view.result.current.startFailedNotice?.bucket).toBe(CAPTURE_FAILURE_BUCKET.PERMISSION);

      publish(snapshot({ lastOutcome: outcomeOf(8, "popup", "OUTPUTS_REFUSED", { hueNotStarted: "unreachable" }) }));
      expect(view.result.current.hueNotStartedNotice).toBe("unreachable");
    });

    it("raises each answer once, however often the snapshot repeats it", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      const { view } = mount();
      await settle(view);
      const answer = outcomeOf(3, "popup", "OUTPUTS_REFUSED", { hueNotStarted: "inUse" });

      publish(snapshot({ lastOutcome: answer }));
      expect(view.result.current.hueNotStartedNotice).toBe("inUse");
      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000);
      });
      expect(view.result.current.hueNotStartedNotice).toBeNull();

      // A retune, a refresh, a window shown again: the answer rides along.
      publish(snapshot({ lastOutcome: answer }));
      publish(snapshot({ lastOutcome: answer, phase: "applying" }));
      expect(view.result.current.hueNotStartedNotice).toBeNull();
    });

    it("leaves this window's own choices to their replies", async () => {
      const { view } = mount();
      await settle(view);

      publish(snapshot({ lastOutcome: outcomeOf(4, "user", "OUTPUTS_REFUSED", { hueNotStarted: "auth" }) }));

      expect(view.result.current.hueNotStartedNotice).toBeNull();
    });

    it("does not raise an answer from before this window was open", async () => {
      getLightingRuntimeMock.mockResolvedValue(
        snapshot({ lastOutcome: outcomeOf(2, "tray", "OUTPUTS_START_FAILED", permissionDenied) }),
      );
      const { view } = mount();
      await settle(view);
      await waitFor(() => expect(view.result.current.lastOutcome?.requestId).toBe(2));

      expect(view.result.current.startFailedNotice).toBeNull();
    });

    it.each([
      [AMBILIGHT_CAPTURE_REASON.PERMISSION_DENIED, CAPTURE_FAILURE_BUCKET.PERMISSION],
      // No screen was connected for the first minute: nothing else ever says why the lights are off.
      [AMBILIGHT_CAPTURE_REASON.MONITOR_NOT_FOUND, CAPTURE_FAILURE_BUCKET.DISPLAY],
    ])("says why the mode the app came up with ended without a picture (%s)", async (details, bucket) => {
      const { view, onRequireCalibration } = mount();
      await settle(view);

      publish(
        snapshot({
          lastOutcome: outcomeOf(6, "boot", "OUTPUTS_START_FAILED", {
            applyStatus: { code: "AMBILIGHT_MODE_START_FAILED", message: "", details },
          }),
        }),
      );

      expect(view.result.current.startFailedNotice?.bucket).toBe(bucket);
      expect(onRequireCalibration).not.toHaveBeenCalled();
    });

    it("keeps that answer for a window nobody sees yet, until a start goes through", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      windowVisible = false;
      const { view } = mount();
      await settle(view);
      const noDisplay: Partial<ApplyOutputsOutcome> = {
        applyStatus: {
          code: "AMBILIGHT_MODE_START_FAILED",
          message: "",
          details: AMBILIGHT_CAPTURE_REASON.MONITOR_NOT_FOUND,
        },
      };

      publish(snapshot({ lastOutcome: outcomeOf(6, "boot", "OUTPUTS_START_FAILED", noDisplay) }));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(60_000);
      });
      expect(view.result.current.startFailedNotice?.bucket).toBe(CAPTURE_FAILURE_BUCKET.DISPLAY);

      publish(running({ kind: "ambilight" }, { lastOutcome: outcomeOf(7, "tray", "OUTPUTS_APPLIED") }));
      expect(view.result.current.startFailedNotice).toBeNull();
    });

    // Rust tells the page of a press it could not answer as the launch restore arrives; the light of
    // last time comes up after it, and answers nothing.
    it.each<[string, Partial<ApplyOutputsOutcome>, "startFailedNotice" | "hueNotStartedNotice"]>([
      ["OUTPUTS_START_FAILED", permissionDenied, "startFailedNotice"],
      ["OUTPUTS_REFUSED", { hueNotStarted: "auth" }, "hueNotStartedNotice"],
    ])("keeps what it was told of a press before the launch restore (%s)", async (code, outcome, notice) => {
      const { view } = mount();
      await settle(view);
      let answer: (result: ApplyOutputsResult) => void = () => {};
      applyOutputsMock.mockReturnValue(
        new Promise((resolve) => {
          answer = resolve;
        }),
      );
      const restored = view.result.current.restoreAtBoot({});
      const told = outcomeOf(5, "tray", code, outcome);
      publish(snapshot({ lastOutcome: told }));
      expect(view.result.current[notice]).not.toBeNull();

      await act(async () => {
        answer(reply("OUTPUTS_APPLIED", running({ kind: "solid" }, { lastOutcome: told })));
        await restored;
      });

      expect(view.result.current[notice]).not.toBeNull();
    });

    it("never moves this window to LED Setup for a tray choice that needs a layout", async () => {
      const { view, onRequireCalibration } = mount();
      await settle(view);

      publish(snapshot({ lastOutcome: outcomeOf(5, "tray", "OUTPUTS_CALIBRATION_REQUIRED") }));

      expect(onRequireCalibration).not.toHaveBeenCalled();
    });
  });
});

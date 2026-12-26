import { describe, expect, it } from "vitest";

import { lightsOf, type Light } from "@/features/lights/model/lights";
import type { SwitchedOff } from "@/features/lights/model/switchedOff";
import { ONBOARDING_STEPS } from "@/features/onboarding/state/onboardingState";
import { CAPTURE_FAILURE_BUCKET } from "@/shared/contracts/capture";
import { CAPTURE_DISPLAY_STATE } from "@/shared/contracts/display";
import { CAPTURE_RECOVERY } from "@/shared/contracts/telemetry";
import { HUE_SOLID_COLOR_STATUS } from "@/features/mode/model/hueSolidColorStatus";
import { HUE_LEFT_OUT_REASON } from "@/shared/contracts/lighting";
import { SECTION_IDS } from "@/shared/contracts/shell";
import { brandRow, hueLight, hueRow, stripLight, type LightWay } from "@/test/lights";

import { buildShellNotices, type MissingDisplay, type ShellNoticeInput } from "../buildShellNotices";
import { NOTICE_SEVERITY, NOTICE_TIER, NOTICE_VIEW, SHELL_NOTICE_IDS, stripNoticeView } from "../noticeModel";
import { keyT, makeHandlers, QUIET_INPUT } from "./noticeFixtures";

function build(overrides: Partial<ShellNoticeInput> = {}, handlers = makeHandlers()) {
  return buildShellNotices({ ...QUIET_INPUT, ...overrides }, handlers, keyT);
}

function byId(overrides: Partial<ShellNoticeInput>, id: string, handlers = makeHandlers()) {
  const notice = build(overrides, handlers).find((n) => n.id === id);
  if (!notice) throw new Error(`no ${id} notice`);
  return notice;
}

/** A strip, then Hue: as the shell lists them. */
const lights = (...ways: LightWay[]): Light[] =>
  ways.map((way, i) => (i === 0 ? stripLight(way, { name: "Desk", on: true }) : hueLight(way, { on: false })));

const PERMISSION = { bucket: CAPTURE_FAILURE_BUCKET.PERMISSION, reason: "AMBILIGHT_CAPTURE_PERMISSION_DENIED" };

describe("buildShellNotices", () => {
  it("says nothing when nothing is wrong", () => {
    expect(build()).toEqual([]);
  });

  // The toasts shared screen slots and covered each other; one ordered queue
  // decides what is on top.
  it("orders every source by tier: error conditions, error events, warnings, info", () => {
    const everything: Partial<ShellNoticeInput> = {
      availability: "checking",
      calibrationRequired: true,
      captureStalled: { bucket: CAPTURE_FAILURE_BUCKET.DISPLAY, reason: "", recovery: null },
      stopFailedTargets: ["hue"],
      previewOpenFailure: "PREVIEW_OPEN_FAILED",
      hueLeftOut: HUE_LEFT_OUT_REASON.AUTH,
      usbHeldOut: "unplugged",
      hueColorNotice: HUE_SOLID_COLOR_STATUS.APPLY_SKIPPED_NO_LIGHTS,
      onboardingStep: ONBOARDING_STEPS.TURN_ON,
    };
    // The builder lists notices by source (outputs after Hue and USB); only
    // the tier sort puts "calibration required" above them.
    expect(build(everything).map((n) => n.id)).toEqual([
      SHELL_NOTICE_IDS.CAPTURE_STALLED,
      SHELL_NOTICE_IDS.CALIBRATION_REQUIRED,
      SHELL_NOTICE_IDS.STOP_FAILED,
      SHELL_NOTICE_IDS.PREVIEW_OPEN_FAILED,
      SHELL_NOTICE_IDS.HUE_LEFT_OUT,
      SHELL_NOTICE_IDS.USB_DISCONNECTED,
      SHELL_NOTICE_IDS.HUE_COLOR,
      SHELL_NOTICE_IDS.OUTPUT_CHECKING,
      SHELL_NOTICE_IDS.ONBOARDING,
    ]);

    // The permission condition leads its tier, then "no output".
    expect(
      build({ ...everything, availability: "none", startFailure: PERMISSION }).map((n) => n.id).slice(0, 3),
    ).toEqual([SHELL_NOTICE_IDS.CAPTURE_PERMISSION, SHELL_NOTICE_IDS.OUTPUT_NONE, SHELL_NOTICE_IDS.STOP_FAILED]);
    const transient = { bucket: CAPTURE_FAILURE_BUCKET.TRANSIENT, reason: "X" };
    const ids = build({ ...everything, startFailure: transient }).map((n) => n.id);
    expect(ids.indexOf(SHELL_NOTICE_IDS.START_FAILED)).toBeGreaterThan(ids.indexOf(SHELL_NOTICE_IDS.CALIBRATION_REQUIRED));
    expect(ids.indexOf(SHELL_NOTICE_IDS.START_FAILED)).toBeLessThan(ids.indexOf(SHELL_NOTICE_IDS.STOP_FAILED));
  });

  describe.each(["compact", "full"] as const)("what the lights say themselves, in %s", (uiMode) => {
    const saidOn = (overrides: Partial<ShellNoticeInput>) =>
      build({ uiMode, activeSection: SECTION_IDS.LIGHTS, ...overrides }).map((notice) => notice.saidOn);

    it.each<[string, Partial<ShellNoticeInput>]>([
      ["a strip unplugged while the others go on", { usbHeldOut: "unplugged", lights: lights("notConnected", "lit") }],
      ["a choice that ran without the strip", { usbLeftOut: true, lights: lights("notConnected", "lit") }],
      ["an unreachable bridge", { hueLeftOut: HUE_LEFT_OUT_REASON.UNREACHABLE, lights: lights("lit", "unreachable") }],
      ["a refused key", { hueLeftOut: HUE_LEFT_OUT_REASON.AUTH, lights: lights("lit", "repair") }],
      ["no area", { hueLeftOut: HUE_LEFT_OUT_REASON.CONFIG, lights: lights("lit", "noLights") }],
      ["no lights in the area", { hueLeftOut: HUE_LEFT_OUT_REASON.NO_LIGHTS, lights: lights("lit", "noLights") }],
      ["no LED layout", { calibrationRequired: true, lights: lights("noLeds") }],
      ["nothing to light", { availability: "none" }],
    ])("leaves %s to the light's word or the stage", (_what, overrides) => {
      expect(saidOn(overrides)).toEqual(["lights"]);
    });

    // The full window has the room, and is where the guide can be skipped.
    it("leaves the setup guide's line out of compact alone", () => {
      expect(saidOn({ onboardingStep: ONBOARDING_STEPS.TURN_ON })).toEqual(["compact"]);
    });

    it.each<[string, Partial<ShellNoticeInput>]>([
      ["Hue left out of a bridge that is looked for again", { hueLeftOut: HUE_LEFT_OUT_REASON.UNREACHABLE, lights: lights("lit", "connecting") }],
      ["a bridge that answers again", { hueReady: true, lights: lights("lit", "ready") }],
      ["why everything went dark", { usbHeldOut: "unpluggedLightsOff", lights: lights("notConnected") }],
      ["a strip that would not open", { usbHeldOut: "portRefused" }],
      ["an area that will be joined", { hueLeftOut: HUE_LEFT_OUT_REASON.BUSY }],
      ["an area another app has", { hueLeftOut: HUE_LEFT_OUT_REASON.IN_USE }],
      ["a bridge that stayed busy", { hueLeftOut: HUE_LEFT_OUT_REASON.BUSY_GAVE_UP }],
      ["a search that can be tried again", { availability: "none", hueProbeGaveUp: true }],
      // The stage has its button only while the lights are off: lit, every control was dead with no word of why.
      ["no LED layout while a mode runs", { calibrationRequired: true, lightsOff: false, lights: lights("noLeds", "lit") }],
      ["nothing to light while a mode is set", { availability: "none", lightsOff: false, lights: lights("off", "repair") }],
      ["a denied screen", { startFailure: PERMISSION }],
      ["Hue that did not start", { hueNotStarted: HUE_LEFT_OUT_REASON.UNREACHABLE }],
      ["settings that were not saved", { settingsWriteFailing: true }],
    ])("keeps the line for %s", (_what, overrides) => {
      expect(saidOn(overrides)).toEqual([undefined]);
    });
  });

  // A bridge that refused the key while it streamed was said on Lights alone: no event raises it.
  describe("a light in trouble that no event is about", () => {
    const FAULT = "light-fault-notice";
    const faults = (overrides: Partial<ShellNoticeInput>) =>
      build({ uiMode: "full", activeSection: SECTION_IDS.SYSTEM, lightFaultsDue: true, ...overrides }).filter(({ testId }) => testId === FAULT);

    it.each(["notConnected", "openFailed", "unreachable", "repair", "noLights", "usedElsewhere", "streamStopped"] as const)(
      "is said by name and word: %s",
      (state) => {
        const [notice, ...more] = faults({ lights: lights("lit", state) });
        expect(more).toEqual([]);
        expect(notice).toMatchObject({
          message: `lights:stage.trouble[name=lights:light.hue,word=lights:state.${state}]`,
          kind: "condition",
          severity: NOTICE_SEVERITY.WARNING,
          dismissible: true,
          saidOn: "lights",
          shownBy: NOTICE_VIEW.DEVICES_HUE,
        });
      },
    );

    it.each(["lit", "ready", "off", "connecting", "waiting"] as const)("is none while the light reads %s", (state) => {
      expect(faults({ lights: lights("lit", state) })).toEqual([]);
    });

    it("has a line for each of many, which opens that very light and gives way to its own page", () => {
      const handlers = makeHandlers();
      const [desk] = lights("noLeds");
      const shelf: Light = stripLight("notConnected", { id: "strip-2", name: "Shelf" });
      const notices = build({ uiMode: "full", activeSection: SECTION_IDS.ROOM_MAP, lightFaultsDue: true, lights: [desk!, shelf] }, handlers);
      expect(new Set(notices.map(({ id }) => id)).size).toBe(2);
      expect(notices.map(({ shownBy }) => shownBy)).toEqual([stripNoticeView("strip-1"), stripNoticeView("strip-2")]);
      expect(notices.map(({ action }) => action?.label)).toEqual(["shell:notices.actions.ledSetup", "shell:notices.actions.devices"]);
      notices[1]?.action?.onClick();
      expect(handlers.openLight).toHaveBeenCalledWith(shelf);
    });

    // Nobody waits for it: it has no switch, and its own page says why.
    it("is none for a light this build does not drive", () => {
      const lights = lightsOf([brandRow(), brandRow("needsUpdate", { id: "later", brand: null })]);
      expect(faults({ lights })).toEqual([]);
    });

    it("waits until it has stood for a moment", () => {
      expect(faults({ lightFaultsDue: false, lights: lights("notConnected") })).toEqual([]);
    });

    it.each<[string, Partial<ShellNoticeInput>]>([
      ["Hue left out", { hueLeftOut: HUE_LEFT_OUT_REASON.AUTH, lights: lights("lit", "repair") }],
      ["Hue not started", { hueNotStarted: HUE_LEFT_OUT_REASON.AUTH, lights: lights("lit", "repair") }],
      ["a wait given up", { hueBootRetry: "gaveUp", lights: lights("lit", "usedElsewhere") }],
      ["an unplugged strip", { usbHeldOut: "unplugged", lights: lights("notConnected", "lit") }],
      ["a strip a choice ran without", { usbLeftOut: true, lights: lights("notConnected", "lit") }],
      ["failing sends", { outputFailing: "WLED_SEND_FAILED", lights: lights("unreachable") }],
      ["a stopped worker", { workerStopped: true, outputFailing: "WLED_SEND_FAILED", lights: lights("stopped", "streamStopped") }],
      ["a start the output refused", { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.OUTPUT, reason: "" }, lights: lights("notConnected") }],
      ["the next step after a connect", { ledSetupNext: "strip-1", lights: lights("noLeds") }],
      ["the setup guide's LED step", { onboardingStep: ONBOARDING_STEPS.LED_SETUP, lights: lights("noLeds") }],
      ["LED Setup itself", { ledSetupOpen: true, lights: lights("noLeds") }],
    ])("leaves it to what says more: %s", (_what, overrides) => {
      expect(faults(overrides)).toEqual([]);
    });

    it("still says the other light beside one an event is about", () => {
      const said = faults({ usbHeldOut: "unplugged", lights: lights("notConnected", "repair") });
      expect(said.map(({ data }) => data)).toEqual([{ "data-light": "hue" }]);
    });
  });

  // The bar said "Ready" with the switch off, and nothing said that Hue stayed out.
  it("asks for a Hue whose bridge answers again, and drops the sentence that it does not", () => {
    const handlers = makeHandlers();
    const back = { hueLeftOut: HUE_LEFT_OUT_REASON.UNREACHABLE, hueReady: true, lights: lights("lit", "ready") };
    expect(build(back).map((n) => n.id)).toEqual([SHELL_NOTICE_IDS.HUE_READY]);
    const notice = byId(back, SHELL_NOTICE_IDS.HUE_READY, handlers);
    expect(notice).toMatchObject({ message: "shell:notices.messages.hueReady", kind: "event", dismissible: true });
    notice.action?.onClick();
    expect(handlers.turnOnLight).toHaveBeenCalledExactlyOnceWith("hue");
  });

  describe("capture", () => {
    it("treats a denied permission as a lasting condition with the settings deep link", () => {
      const handlers = makeHandlers();
      const notice = byId({ startFailure: PERMISSION }, SHELL_NOTICE_IDS.CAPTURE_PERMISSION, handlers);

      expect(notice.kind).toBe("condition");
      expect(notice.dismissible).toBe(false);
      expect(notice.message).toBe("shell:notices.messages.capturePermission");
      expect(notice.action?.testId).toBe("capture-permission-settings-button");
      expect(notice.action?.navigates).toBe(true);
      notice.action?.onClick();
      expect(handlers.openCaptureSettings).toHaveBeenCalledOnce();
    });

    it.each([
      CAPTURE_FAILURE_BUCKET.UNSUPPORTED,
      CAPTURE_FAILURE_BUCKET.INTERNAL,
    ])("reports a %s start failure as a dismissible event with no deep link", (bucket) => {
      const notice = byId({ startFailure: { bucket, reason: "SOMETHING" } }, SHELL_NOTICE_IDS.START_FAILED);

      expect(notice.kind).toBe("event");
      expect(notice.dismissible).toBe(true);
      expect(notice.action).toBeUndefined();
    });

    // "Screen capture failed ()." shipped when the backend sent no details.
    it("never renders empty parentheses for a reasonless failure", () => {
      const notice = byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.INTERNAL, reason: "" } },
        SHELL_NOTICE_IDS.START_FAILED,
      );
      expect(notice.message).toBe("shell:notices.messages.startFailed.internalNoReason");
    });

    it("keeps the reason when the backend sent one", () => {
      const notice = byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.INTERNAL, reason: "BOOM" } },
        SHELL_NOTICE_IDS.START_FAILED,
      );
      expect(notice.message).toBe("shell:notices.messages.startFailed.internal[reason=BOOM]");
    });

    it.each([
      [CAPTURE_FAILURE_BUCKET.DISPLAY, "shell:notices.messages.startFailed.display"],
      [CAPTURE_FAILURE_BUCKET.TRANSIENT, "shell:notices.messages.startFailed.transient"],
      [CAPTURE_FAILURE_BUCKET.UNSUPPORTED, "shell:notices.messages.startFailed.unsupported"],
      [CAPTURE_FAILURE_BUCKET.OUTPUT, "shell:notices.messages.startFailed.output"],
      [CAPTURE_FAILURE_BUCKET.REFUSED, "shell:notices.messages.startFailed.refused"],
      [CAPTURE_FAILURE_BUCKET.STOPPED_BY_USER, "shell:notices.messages.startFailed.stoppedByUser"],
    ])("says why a %s start failed in one sentence", (bucket, key) => {
      expect(byId({ startFailure: { bucket, reason: "X" } }, SHELL_NOTICE_IDS.START_FAILED).message).toBe(key);
    });

    it.each([
      "LED_OUTPUT_PORT_OPEN_FAILED: Access is denied.",
      "LED_OUTPUT_WRITE_FAILED: Broken pipe",
      "LED_OUTPUT_FLUSH_FAILED",
    ])("does not call a strip that is there and failed unconnected: %s", (reason) => {
      const notice = byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.OUTPUT, reason } },
        SHELL_NOTICE_IDS.START_FAILED,
      );
      expect(notice.message).toBe("shell:notices.messages.startFailed.outputUnresponsive");
    });

    it("sends a vanished display to LED setup, where the copy says to pick another", () => {
      const handlers = makeHandlers();
      byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.DISPLAY, reason: "" } },
        SHELL_NOTICE_IDS.START_FAILED,
        handlers,
      ).action?.onClick();
      byId(
        { captureStalled: { bucket: CAPTURE_FAILURE_BUCKET.DISPLAY, reason: "", recovery: null } },
        SHELL_NOTICE_IDS.CAPTURE_STALLED,
        handlers,
      ).action?.onClick();
      expect(handlers.openLedSetup).toHaveBeenCalledTimes(2);
    });

    it("sends a capture Windows refused to the system's page about it", () => {
      const handlers = makeHandlers();
      const notice = byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.REFUSED, reason: "AMBILIGHT_CAPTURE_ACCESS_REFUSED" } },
        SHELL_NOTICE_IDS.START_FAILED,
        handlers,
      );
      expect(notice.action?.label).toBe("shell:notices.actions.systemSettings");
      notice.action?.onClick();
      expect(handlers.openCaptureSettings).toHaveBeenCalledOnce();
    });

    it("sends a missing output port to the USB devices", () => {
      const handlers = makeHandlers();
      byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.OUTPUT, reason: "" } },
        SHELL_NOTICE_IDS.START_FAILED,
        handlers,
      ).action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("strips");
    });

    it("uses the reasonless stall copy when the stall carries no reason", () => {
      const notice = byId(
        { captureStalled: { bucket: CAPTURE_FAILURE_BUCKET.INTERNAL, reason: "", recovery: null } },
        SHELL_NOTICE_IDS.CAPTURE_STALLED,
      );
      expect(notice.message).toBe("shell:notices.messages.captureStalled.genericNoReason");
      expect(notice.kind).toBe("condition");
    });

    it("offers another try where the capture was only not ready", () => {
      const handlers = makeHandlers();
      const notice = byId(
        { startFailure: { bucket: CAPTURE_FAILURE_BUCKET.TRANSIENT, reason: "X" } },
        SHELL_NOTICE_IDS.START_FAILED,
        handlers,
      );
      expect(notice.action?.label).toBe("shell:notices.actions.tryAgain");
      notice.action?.onClick();
      expect(handlers.turnOnAmbilight).toHaveBeenCalledOnce();
    });

    const { INTERNAL, DISPLAY, REFUSED, STOPPED_BY_USER, PERMISSION: DENIED } = CAPTURE_FAILURE_BUCKET;
    const { RETRYING, KEEPS_STOPPING, NEEDS_USER } = CAPTURE_RECOVERY;
    const STALLED = "shell:notices.messages.captureStalled";
    it.each([
      [INTERNAL, RETRYING, `${STALLED}.retrying`, NOTICE_SEVERITY.WARNING, false],
      [DISPLAY, RETRYING, `${STALLED}.retrying`, NOTICE_SEVERITY.WARNING, false],
      [INTERNAL, KEEPS_STOPPING, `${STALLED}.keepsStopping`, NOTICE_SEVERITY.WARNING, false],
      [INTERNAL, NEEDS_USER, `${STALLED}.gaveUp`, NOTICE_SEVERITY.ERROR, false],
      [STOPPED_BY_USER, NEEDS_USER, `${STALLED}.stoppedByUser`, NOTICE_SEVERITY.ERROR, false],
      [REFUSED, NEEDS_USER, `${STALLED}.refused`, NOTICE_SEVERITY.ERROR, true],
      [DENIED, NEEDS_USER, "shell:notices.messages.capturePermission", NOTICE_SEVERITY.ERROR, true],
    ])("says what is done about a %s stop that is %s, and always offers a restart", (bucket, recovery, key, severity, settings) => {
      const handlers = makeHandlers();
      const notice = byId({ captureStalled: { bucket, reason: "X", recovery } }, SHELL_NOTICE_IDS.CAPTURE_STALLED, handlers);
      expect(notice.message).toBe(key);
      expect(notice.severity).toBe(severity);
      const restart = settings ? notice.secondaryAction : notice.action;
      expect(restart?.label).toBe("shell:notices.actions.restart");
      restart?.onClick();
      expect(handlers.restartLighting).toHaveBeenCalledOnce();
      if (!settings) return;
      notice.action?.onClick();
      expect(handlers.openCaptureSettings).toHaveBeenCalledOnce();
    });

    it("restarts a worker that stopped", () => {
      const handlers = makeHandlers();
      byId({ workerStopped: true }, SHELL_NOTICE_IDS.WORKER_STOPPED, handlers).action?.onClick();
      expect(handlers.restartLighting).toHaveBeenCalledOnce();
    });

    it("says once that a protected picture reads as black, and lets it be closed", () => {
      const notice = byId({ pictureBlack: true }, SHELL_NOTICE_IDS.PICTURE_BLACK);
      expect(notice.severity).toBe(NOTICE_SEVERITY.INFO);
      expect(notice.kind).toBe("event");
      expect(notice.dismissible).toBe(true);
    });

    it("suppresses the stall notice while a start failure is up", () => {
      // A failed start means no worker exists, so a stall beside it would be
      // describing a worker that never ran.
      const ids = build({
        startFailure: { bucket: CAPTURE_FAILURE_BUCKET.TRANSIENT, reason: "X" },
        captureStalled: { bucket: CAPTURE_FAILURE_BUCKET.DISPLAY, reason: "Y", recovery: null },
      }).map((n) => n.id);
      expect(ids).toEqual([SHELL_NOTICE_IDS.START_FAILED]);
    });
  });

  describe("the display that is not there", () => {
    const missing = (over: Partial<MissingDisplay> = {}): MissingDisplay => ({
      state: CAPTURE_DISPLAY_STATE.MISSING,
      name: "TV",
      standIn: null,
      only: null,
      main: { id: "msi", name: "MSI" },
      ...over,
    });
    const COPY = "shell:notices.messages.captureDisplay";

    it("says nothing while it may be back in a moment, nor that its capture stopped", () => {
      const stopped = { bucket: CAPTURE_FAILURE_BUCKET.DISPLAY, reason: "X", recovery: CAPTURE_RECOVERY.RETRYING };
      expect(build({ missingDisplay: missing({ state: CAPTURE_DISPLAY_STATE.WAITING }), captureStalled: stopped })).toEqual([]);
    });

    it("still says why another capture stopped", () => {
      const refused = { bucket: CAPTURE_FAILURE_BUCKET.REFUSED, reason: "X", recovery: CAPTURE_RECOVERY.NEEDS_USER };
      const ids = build({ missingDisplay: missing(), captureStalled: refused }).map((n) => n.id);
      expect(ids).toEqual([SHELL_NOTICE_IDS.CAPTURE_STALLED, SHELL_NOTICE_IDS.CAPTURE_DISPLAY]);
    });

    it.each([
      [missing(), `${COPY}.waits[name=TV]`, false],
      [missing({ name: null }), `${COPY}.waits[name=${COPY}.unnamed]`, false],
      [missing({ state: CAPTURE_DISPLAY_STATE.UNSURE, standIn: "MSI" }), `${COPY}.unsure`, false],
      [missing({ state: CAPTURE_DISPLAY_STATE.EARLIER_MISSING, name: null, standIn: "MSI" }), `${COPY}.earlier[display=MSI]`, true],
    ])("says what the lights wait for or follow meanwhile (%#)", (missingDisplay, message, dismissible) => {
      const notice = byId({ missingDisplay }, SHELL_NOTICE_IDS.CAPTURE_DISPLAY);
      expect(notice.message).toBe(message);
      expect(notice.dismissible).toBe(dismissible);
    });

    it("takes the only connected one in place", () => {
      const handlers = makeHandlers();
      const one = missing({ only: { id: "msi", name: "MSI" } });
      const { action, secondaryAction } = byId({ missingDisplay: one }, SHELL_NOTICE_IDS.CAPTURE_DISPLAY, handlers);
      expect(action?.label).toBe("shell:notices.actions.useScreen[display=MSI]");
      expect(secondaryAction).toBeUndefined();
      action?.onClick();
      expect(handlers.useDisplay).toHaveBeenCalledWith("msi");
    });

    it.each([
      [{ id: "msi", name: "MSI" }, "shell:notices.actions.useConnectedScreen"],
      // Of several connected ones "the connected screen" would name none.
      [null, "shell:notices.actions.useMainScreen"],
    ])("names no other screen that is called as the missing one (%#)", (only, label) => {
      const handlers = makeHandlers();
      const { action } = byId({ missingDisplay: missing({ name: "MSI", only }) }, SHELL_NOTICE_IDS.CAPTURE_DISPLAY, handlers);
      expect(action?.label).toBe(label);
      action?.onClick();
      expect(handlers.useDisplay).toHaveBeenCalledWith("msi");
    });

    it("of several, takes the main one in place and leaves the others to LED Setup", () => {
      const handlers = makeHandlers();
      const { action, secondaryAction } = byId({ missingDisplay: missing() }, SHELL_NOTICE_IDS.CAPTURE_DISPLAY, handlers);
      expect(action?.label).toBe("shell:notices.actions.useScreen[display=MSI]");
      action?.onClick();
      expect(handlers.useDisplay).toHaveBeenCalledWith("msi");
      expect(handlers.openLedSetup).not.toHaveBeenCalled();

      expect(secondaryAction?.label).toBe("shell:notices.actions.chooseScreen");
      secondaryAction?.onClick();
      expect(handlers.openLedSetup).toHaveBeenCalledOnce();
    });

    it.each([CAPTURE_DISPLAY_STATE.UNSURE, CAPTURE_DISPLAY_STATE.EARLIER_MISSING])(
      "asks which one where the main one stands in already (%s)",
      (state) => {
        const handlers = makeHandlers();
        const standsIn = missing({ state, standIn: "MSI" });
        const { action, secondaryAction } = byId({ missingDisplay: standsIn }, SHELL_NOTICE_IDS.CAPTURE_DISPLAY, handlers);
        expect(action?.label).toBe("shell:notices.actions.chooseScreen");
        expect(secondaryAction).toBeUndefined();
        action?.onClick();
        expect(handlers.openLedSetup).toHaveBeenCalledOnce();
      },
    );
  });

  describe("Hue", () => {
    it.each([
      [HUE_LEFT_OUT_REASON.UNREACHABLE, "shell:notices.messages.hueLeftOut.unreachable"],
      [HUE_LEFT_OUT_REASON.AUTH, "shell:notices.messages.hueLeftOut.auth"],
      [HUE_LEFT_OUT_REASON.CONFIG, "shell:notices.messages.hueLeftOut.config"],
      [HUE_LEFT_OUT_REASON.NO_LIGHTS, "shell:notices.messages.hueLeftOut.noLights"],
    ])("says why Hue was left out for the %s reason and opens the Hue devices", (reason, key) => {
      const handlers = makeHandlers();
      const notice = byId({ hueLeftOut: reason }, SHELL_NOTICE_IDS.HUE_LEFT_OUT, handlers);

      expect(notice.message).toBe(`${key}[output=common:hotplug.targetLabel.usb]`);
      expect(notice.data).toEqual({ "data-reason": reason });
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("hue");
    });

    // A WLED user was told Hue had left them "on USB only".
    it("names the local output that is actually running when Hue is left out", () => {
      const notice = byId(
        { hueLeftOut: HUE_LEFT_OUT_REASON.UNREACHABLE, localTransport: "wled" },
        SHELL_NOTICE_IDS.HUE_LEFT_OUT,
      );
      expect(notice.message).toBe("shell:notices.messages.hueLeftOut.unreachable[output=common:hotplug.wledLabel]");
    });

    it("names a WLED panel that did not stop as WLED, not USB", () => {
      const notice = byId({ stopFailedTargets: ["usb", "hue"], localTransport: "wled" }, SHELL_NOTICE_IDS.STOP_FAILED);
      expect(notice.message).toBe(
        "shell:notices.messages.stopFailedUsb[targets=common:hotplug.wledLabel, common:hotplug.targetLabel.hue]",
      );
    });

    // A Hue-only choice the bridge refused used to change nothing on screen.
    it.each([
      [HUE_LEFT_OUT_REASON.UNREACHABLE, "shell:notices.messages.hueNotStarted.unreachable"],
      [HUE_LEFT_OUT_REASON.AUTH, "shell:notices.messages.hueNotStarted.auth"],
      [HUE_LEFT_OUT_REASON.CONFIG, "shell:notices.messages.hueNotStarted.config"],
      [HUE_LEFT_OUT_REASON.IN_USE, "shell:notices.messages.hueNotStarted.inUse"],
      [HUE_LEFT_OUT_REASON.NO_LIGHTS, "shell:notices.messages.hueNotStarted.noLights"],
    ])("says why Hue did not start for the %s reason and opens the Hue devices", (reason, key) => {
      const handlers = makeHandlers();
      const notice = byId({ hueNotStarted: reason }, SHELL_NOTICE_IDS.HUE_NOT_STARTED, handlers);

      expect(notice.message).toBe(key);
      expect(notice.kind).toBe("event");
      expect(notice.shownBy).toBe(NOTICE_VIEW.DEVICES_HUE);
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("hue");
    });

    it("keeps the busy wait up as a condition, with nothing to click", () => {
      const notice = byId({ hueLeftOut: HUE_LEFT_OUT_REASON.BUSY }, SHELL_NOTICE_IDS.HUE_LEFT_OUT);
      expect(notice.kind).toBe("condition");
      expect(notice.dismissible).toBe(false);
      expect(notice.action).toBeUndefined();
    });

    it("retries a failed Hue stop through the orchestrator", () => {
      const handlers = makeHandlers();
      const notice = byId({ stopFailedTargets: ["hue"] }, SHELL_NOTICE_IDS.STOP_FAILED, handlers);

      notice.action?.onClick();
      expect(handlers.retryHueStop).toHaveBeenCalledOnce();
      expect(notice.message).toBe("shell:notices.messages.stopFailed[targets=common:hotplug.targetLabel.hue]");
    });

    // The only button reaches Hue; claiming a retry for the strip would be false.
    it("tells the user how to stop a strip that would not, instead of offering a button", () => {
      const notice = byId({ stopFailedTargets: ["usb"] }, SHELL_NOTICE_IDS.STOP_FAILED);
      expect(notice.action).toBeUndefined();
      expect(notice.message).toBe("shell:notices.messages.stopFailedUsb[targets=common:hotplug.targetLabel.usb]");
    });

    it("opens the Hue devices when no light resolved", () => {
      const handlers = makeHandlers();
      byId({ hueColorNotice: HUE_SOLID_COLOR_STATUS.APPLY_SKIPPED_NO_LIGHTS }, SHELL_NOTICE_IDS.HUE_COLOR, handlers)
        .action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("hue");
    });

    // The card offers the same stop; two labels for one action read as two actions.
    it("labels the stop retry with the Hue card's own stop label", () => {
      expect(byId({ stopFailedTargets: ["hue"] }, SHELL_NOTICE_IDS.STOP_FAILED).action?.label).toBe("hue:actions.stop");
    });

    // Devices → Hue shows each of these as the card's state (#475's overlap table).
    it.each<[string, Partial<ShellNoticeInput>, string]>([
      ...Object.values(HUE_LEFT_OUT_REASON).map(
        (reason) => [`left out: ${reason}`, { hueLeftOut: reason }, SHELL_NOTICE_IDS.HUE_LEFT_OUT] as [string, Partial<ShellNoticeInput>, string],
      ),
      ["boot retry: gave up", { hueBootRetry: "gaveUp" }, SHELL_NOTICE_IDS.HUE_BOOT_RETRY],
      ["stop failed: Hue", { stopFailedTargets: ["hue"] }, SHELL_NOTICE_IDS.STOP_FAILED],
      ["colour: no lights", { hueColorNotice: HUE_SOLID_COLOR_STATUS.APPLY_SKIPPED_NO_LIGHTS }, SHELL_NOTICE_IDS.HUE_COLOR],
    ])("defers to Devices → Hue — %s", (_name, input, id) => {
      expect(byId(input, id).shownBy).toBe(NOTICE_VIEW.DEVICES_HUE);
    });

    // Hue's own word is "Waiting" already; a notice beside it repeated the same fact.
    it("raises nothing while the launch waits for a held bridge, only when it gives up", () => {
      expect(build({ hueBootRetry: "waiting" }).map((notice) => notice.id)).not.toContain(SHELL_NOTICE_IDS.HUE_BOOT_RETRY);
      expect(byId({ hueBootRetry: "gaveUp" }, SHELL_NOTICE_IDS.HUE_BOOT_RETRY).kind).toBe("event");
    });

    // The card knows nothing about the strip, so that half of the message stays.
    it("keeps a stop failure that names the strip on every screen", () => {
      expect(byId({ stopFailedTargets: ["hue", "usb"] }, SHELL_NOTICE_IDS.STOP_FAILED).shownBy).toBeUndefined();
      expect(byId({ stopFailedTargets: ["usb"] }, SHELL_NOTICE_IDS.STOP_FAILED).shownBy).toBeUndefined();
    });
  });

  describe("USB", () => {
    it("names the strip that was unplugged, and says what became of the lights", () => {
      const gone = stripLight("notConnected", { name: "Desk" });
      const message = (usbHeldOut: "unplugged" | "unpluggedLightsOff", ...lights: Light[]) =>
        byId({ usbHeldOut, lights }, SHELL_NOTICE_IDS.USB_DISCONNECTED).message;
      expect(message("unplugged", gone, hueLight("lit"))).toBe("shell:notices.messages.unplugged.one[name=Desk]");
      // A strip that is off was not what went.
      const off = stripLight("off", { id: "shelf", name: "Shelf" });
      expect(message("unpluggedLightsOff", off, gone)).toBe("shell:notices.messages.unpluggedLightsOff.one[name=Desk]");
      // Nothing says which of two went last.
      const other = stripLight("notConnected", { id: "shelf", name: "Shelf" });
      expect(message("unpluggedLightsOff", gone, other)).toBe("shell:notices.messages.unpluggedLightsOff.several");
    });

    it("says a strip that came back is off, turns that one on, and can be told to stop saying so", () => {
      const handlers = makeHandlers();
      const lights = [stripLight("lit"), stripLight("off", { id: "shelf", name: "Shelf" })];
      const notice = byId({ stripOff: "shelf", lights }, SHELL_NOTICE_IDS.STRIP_OFF, handlers);
      expect(notice.message).toBe("shell:notices.messages.lightOff[name=Shelf]");
      expect(notice.action?.label).toBe("shell:notices.actions.turnOn");
      notice.action?.onClick();
      expect(handlers.turnOnLight).toHaveBeenCalledExactlyOnceWith("shelf");
      expect(notice.secondaryAction?.label).toBe("shell:notices.actions.dontShowAgain");
      notice.secondaryAction?.onClick();
      expect(handlers.hideStripOffNotice).toHaveBeenCalledOnce();
      expect(notice.dismissible).toBe(true);
    });

    // The row went off by itself: without a line it read as a fault.
    it("says in one line what went off with a press on another light", () => {
      const desk = stripLight("off", { name: "Desk" });
      const shelf = stripLight("off", { id: "shelf", name: "Shelf" });
      const panel = stripLight("off", { id: "panel", brand: "wled", address: "10.0.0.5" });
      const message = (ids: string[], why: SwitchedOff["why"]) =>
        byId({ switchedOff: { ids, why }, lights: [desk, shelf, panel] }, SHELL_NOTICE_IDS.SWITCHED_OFF).message;
      expect(message(["panel"], "usbOrWled")).toBe("shell:notices.messages.switchedOff.usbOrWled[name=lights:light.wled]");
      expect(message(["strip-1"], "usbOrWled")).toBe("shell:notices.messages.switchedOff.usbOrWled[name=Desk]");
      expect(message(["strip-1", "shelf"], "usbOrWled")).toBe("shell:notices.messages.switchedOff.strips");
      expect(message(["panel"], "oneWled")).toBe("shell:notices.messages.switchedOff.oneWled[name=lights:light.wled]");
    });

    it("says that a switch could not be saved", () => {
      expect(byId({ switchNotSaved: true }, SHELL_NOTICE_IDS.SWITCH_NOT_SAVED)).toMatchObject({
        message: "shell:notices.messages.switchNotSaved",
        severity: "error",
        kind: "event",
      });
    });

    it("says the strip was left out of a choice that runs on Hue, and opens the USB devices", () => {
      const handlers = makeHandlers();
      const notice = byId({ usbLeftOut: true }, SHELL_NOTICE_IDS.USB_LEFT_OUT, handlers);
      expect(notice.message).toBe("shell:notices.messages.usbLeftOut");
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("strips");
    });

    it("says Hue stands in for a port refused at launch, with nothing to do about it", () => {
      const notice = byId({ usbHeldOut: "portRefused", hueSelected: true }, SHELL_NOTICE_IDS.USB_UNSUPPORTED);
      expect(notice.message).toBe("shell:notices.messages.usbUnsupportedFallback");
      expect(notice.action).toBeUndefined();
    });

    it("never claims a switch to Hue when nothing took over from the unrecognised port", () => {
      const handlers = makeHandlers();
      const notice = byId(
        { usbHeldOut: "portRefused", hueSelected: false },
        SHELL_NOTICE_IDS.USB_UNSUPPORTED,
        handlers,
      );
      expect(notice.message).toBe("shell:notices.messages.usbUnsupportedNoFallback");
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("strips");
    });
  });

  describe("with every light off", () => {
    const off = { availability: "off" as const, lights: [stripLight("off"), hueLight("off")] };

    // It read "No lights connected — add a USB strip" to a user who has two.
    it("says that none is on, and never that one is missing", () => {
      const [notice, ...others] = build(off);
      expect(others).toEqual([]);
      expect(notice).toMatchObject({ message: "shell:notices.messages.noLightOn", kind: "condition", saidOn: "lights", dismissible: false });
      expect(notice?.action).toBeUndefined();
      expect(build({ ...off, uiMode: "full", activeSection: "devices" })).toEqual([]);
    });

    it("tells a page without the switches of a mode the tray could not light, and leads there", () => {
      const handlers = makeHandlers();
      const notice = byId({ ...off, noLightOn: true, uiMode: "full", activeSection: "devices" }, SHELL_NOTICE_IDS.NO_LIGHT_ON, handlers);
      expect(notice).toMatchObject({ kind: "event", dismissible: true });
      notice.action?.onClick();
      expect(handlers.openLights).toHaveBeenCalledOnce();
    });
  });

  describe("outputs and calibration", () => {
    // They explain the dim Lights mode buttons, so they go where those are.
    // Full mode used to draw its own copies inline on the Lights page.
    it.each([
      [{ availability: "checking" as const }, SHELL_NOTICE_IDS.OUTPUT_CHECKING],
      [{ availability: "none" as const }, SHELL_NOTICE_IDS.OUTPUT_NONE],
      [{ calibrationRequired: true }, SHELL_NOTICE_IDS.CALIBRATION_REQUIRED],
    ])("shows %o in compact and on the full Lights section, nowhere else", (input, id) => {
      expect(build({ ...input, uiMode: "compact" }).map((n) => n.id)).toEqual([id]);
      expect(build({ ...input, uiMode: "compact", activeSection: SECTION_IDS.DEVICES }).map((n) => n.id)).toEqual([id]);
      expect(build({ ...input, uiMode: "full", activeSection: SECTION_IDS.LIGHTS }).map((n) => n.id)).toEqual([id]);
      for (const section of [SECTION_IDS.DEVICES, SECTION_IDS.SYSTEM]) {
        expect(build({ ...input, uiMode: "full", activeSection: section })).toEqual([]);
      }
    });

    // At launch the check usually ends within a second; a line that came and went pushed the page.
    it("says it is checking only once the check has run long enough", () => {
      expect(build({ availability: "checking", outputCheckingDue: false, uiMode: "compact" })).toEqual([]);
    });

    it.each(["compact", "full"] as const)(
      "grades no output and calibration as error conditions and checking as info (%s)",
      (uiMode) => {
        // No output is amber: nothing failed, there is nothing to light yet.
        for (const [input, id, severity] of [
          [{ availability: "none" as const }, SHELL_NOTICE_IDS.OUTPUT_NONE, NOTICE_SEVERITY.WARNING],
          [{ calibrationRequired: true }, SHELL_NOTICE_IDS.CALIBRATION_REQUIRED, NOTICE_SEVERITY.ERROR],
        ] as const) {
          const notice = byId({ ...input, uiMode }, id);
          expect([notice.tier, notice.severity, notice.kind, notice.dismissible]).toEqual([
            NOTICE_TIER.ERROR_CONDITION,
            severity,
            "condition",
            false,
          ]);
        }
        const checking = byId({ availability: "checking", uiMode }, SHELL_NOTICE_IDS.OUTPUT_CHECKING);
        expect([checking.tier, checking.severity, checking.kind, checking.action]).toEqual([
          NOTICE_TIER.INFO,
          NOTICE_SEVERITY.INFO,
          "condition",
          undefined,
        ]);
      },
    );

    it("sends the user to Devices while the probe is still trying, with no retry", () => {
      const handlers = makeHandlers();
      const notice = byId({ availability: "none", uiMode: "full" }, SHELL_NOTICE_IDS.OUTPUT_NONE, handlers);
      expect(notice.message).toBe("shell:notices.messages.outputNone");
      expect(notice.action?.label).toBe("shell:notices.actions.devices");
      expect(notice.action?.navigates).toBe(true);
      expect(notice.secondaryAction).toBeUndefined();
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledOnce();
      expect(handlers.retryHueProbe).not.toHaveBeenCalled();
    });

    // "Add a light" to someone whose strip was pulled out, above the row of that strip.
    it("names a light the user has, and opens its page", () => {
      const handlers = makeHandlers();
      const notice = byId({ availability: "none", uiMode: "full", lights: lights("notConnected", "unreachable") }, SHELL_NOTICE_IDS.OUTPUT_NONE, handlers);
      expect(notice.message).toBe("shell:notices.messages.outputNoneKnown[name=Desk,word=lights:state.notConnected]");
      notice.action?.onClick();
      expect(handlers.openLight).toHaveBeenCalledWith(expect.objectContaining({ id: "strip-1" }));
    });

    // LED Setup without a strip named opens the first one, whichever is in the way.
    it("opens the layout of the strip that has none", () => {
      const handlers = makeHandlers();
      const [desk] = lights("lit");
      const shelf: Light = stripLight("noLeds", { id: "strip-2" });
      byId({ calibrationRequired: true, lights: [desk!, shelf] }, SHELL_NOTICE_IDS.CALIBRATION_REQUIRED, handlers).action?.onClick();
      expect(handlers.openLight).toHaveBeenCalledWith(shelf);
    });

    it("offers a retry once the bridge probe gave up, and shows it pending while it runs", () => {
      const handlers = makeHandlers();
      const notice = byId({ availability: "none", hueProbeGaveUp: true }, SHELL_NOTICE_IDS.OUTPUT_NONE, handlers);
      expect(notice.message).toBe("shell:notices.messages.outputNoneStopped");
      // A retry stays where it is, so it carries no arrow.
      expect(notice.action?.navigates).toBeUndefined();
      notice.action?.onClick();
      expect(handlers.retryHueProbe).toHaveBeenCalledOnce();
      // Devices stays one click away beside the retry, as the full-mode banner had it.
      expect(notice.secondaryAction?.label).toBe("shell:notices.actions.devices");
      notice.secondaryAction?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledOnce();

      const pending = byId(
        { availability: "none", hueProbeGaveUp: true, hueProbeChecking: true },
        SHELL_NOTICE_IDS.OUTPUT_NONE,
      );
      expect(pending.action?.pending).toBe(true);
      expect(pending.action?.label).toBe("shell:notices.actions.checking");
    });

    it("leaves calibration unsaid while there is no output to calibrate for", () => {
      for (const uiMode of ["compact", "full"] as const) {
        expect(build({ availability: "none", calibrationRequired: true, uiMode }).map((n) => n.id)).toEqual([
          SHELL_NOTICE_IDS.OUTPUT_NONE,
        ]);
      }
    });

    // A calibrated strip that is merely unplugged must not be told to go and
    // calibrate, and an uncalibrated one that is connected must not be called missing.
    it("keeps the calibration reason distinct from the offline reason", () => {
      expect(build({ calibrationRequired: true, uiMode: "full" }).map((n) => n.id)).toEqual([
        SHELL_NOTICE_IDS.CALIBRATION_REQUIRED,
      ]);
      expect(build({ availability: "none", uiMode: "full" }).map((n) => n.id)).toEqual([SHELL_NOTICE_IDS.OUTPUT_NONE]);
    });

    it.each(["compact", "full"] as const)("explains the calibration lock and opens LED setup (%s)", (uiMode) => {
      const handlers = makeHandlers();
      const notice = byId({ calibrationRequired: true, uiMode }, SHELL_NOTICE_IDS.CALIBRATION_REQUIRED, handlers);
      expect(notice.message).toBe("shell:notices.messages.calibrationRequired");
      expect(notice.action?.label).toBe("shell:notices.actions.ledSetup");
      notice.action?.onClick();
      expect(handlers.openLedSetup).toHaveBeenCalledOnce();
    });
  });

  describe("a paired bridge with no area to light", () => {
    const dark = { availability: "none", missingHueArea: "create" } as const;

    it("has the guide ask for the area, on the Hue page, and not for a light", () => {
      const handlers = makeHandlers();
      const notice = byId({ ...dark, onboardingStep: ONBOARDING_STEPS.DEVICES }, SHELL_NOTICE_IDS.ONBOARDING, handlers);
      expect(notice.message).toBe("shell:notices.messages.onboarding.createArea");
      expect(notice.shownBy).toBe(NOTICE_VIEW.DEVICES_HUE);
      expect(notice.step).toBe("1/3");
      notice.action?.onClick();
      expect(handlers.openDevices).toHaveBeenCalledWith("hue");
    });

    // The guide never goes back a step by itself: the last area deleted, it went on asking for Ambilight.
    it("has the guide ask for it again after its last step was reached", () => {
      const notice = byId({ ...dark, missingHueArea: "choose", onboardingStep: ONBOARDING_STEPS.TURN_ON }, SHELL_NOTICE_IDS.ONBOARDING);
      expect(notice.message).toBe("shell:notices.messages.onboarding.chooseArea");
      expect(notice.step).toBe("1/3");
    });

    it("is said in place of the light that is not connected", () => {
      const notice = byId(dark, SHELL_NOTICE_IDS.OUTPUT_NONE);
      expect(notice.message).toBe("shell:notices.messages.outputNoArea");
    });

    it("is said once: by the guide, or by the notice, never as a light in trouble beside them", () => {
      const said = (overrides: Partial<ShellNoticeInput>) =>
        build({ ...dark, lights: lightsOf([hueRow("noLights")], [], "create"), lightFaultsDue: true, ...overrides });
      expect(said({ onboardingStep: ONBOARDING_STEPS.TURN_ON, uiMode: "full", activeSection: SECTION_IDS.ROOM_MAP }).map(({ id }) => id)).toEqual([SHELL_NOTICE_IDS.ONBOARDING]);
      expect(said({}).find(({ id }) => id === SHELL_NOTICE_IDS.OUTPUT_NONE)?.message).toBe("shell:notices.messages.outputNoArea");
    });

    it("is nothing to say beside a strip that can light", () => {
      const notice = byId({ missingHueArea: "create", onboardingStep: ONBOARDING_STEPS.TURN_ON }, SHELL_NOTICE_IDS.ONBOARDING);
      expect(notice.message).toBe("shell:notices.messages.onboarding.turnOn");
    });
  });

  describe("onboarding", () => {
    // A fresh install opened on a red "No reachable output" with the welcome
    // hidden behind "+1"; the guide's first step explains the same thing.
    it("shows step 1 instead of the no-output error it explains", () => {
      const step1 = { onboardingStep: ONBOARDING_STEPS.DEVICES, availability: "none" as const };
      for (const view of [
        { uiMode: "compact" as const },
        { uiMode: "full" as const, activeSection: SECTION_IDS.LIGHTS },
        { uiMode: "full" as const, activeSection: SECTION_IDS.SYSTEM },
      ]) {
        expect(build({ ...step1, ...view }).map((n) => n.id)).toEqual([SHELL_NOTICE_IDS.ONBOARDING]);
      }
    });

    it("keeps the error out while a guide step is still being decided", () => {
      expect(build({ onboardingPending: true, availability: "none" })).toEqual([]);
    });

    // Only the gave-up copy carries something the step does not: a retry.
    it("gives step 1 way to the no-output notice once the bridge probe gave up", () => {
      const gaveUp = { onboardingStep: ONBOARDING_STEPS.DEVICES, availability: "none" as const, hueProbeGaveUp: true };
      expect(build({ ...gaveUp, uiMode: "compact" }).map((n) => n.id)).toEqual([SHELL_NOTICE_IDS.OUTPUT_NONE]);
    });

    it("leaves the no-output error alone for a user past step 1", () => {
      const ids = build({ onboardingStep: ONBOARDING_STEPS.TURN_ON, availability: "none", ambilightReady: false }).map(
        (n) => n.id,
      );
      expect(ids).toEqual([SHELL_NOTICE_IDS.OUTPUT_NONE, SHELL_NOTICE_IDS.ONBOARDING]);
    });

    // Step 2 and "calibration required" said the same thing with the same button.
    it("hides the LED step while the calibration notice says it", () => {
      const step2 = { onboardingStep: ONBOARDING_STEPS.LED_SETUP, calibrationRequired: true };
      expect(build({ ...step2, uiMode: "compact" }).map((n) => n.id)).toEqual([SHELL_NOTICE_IDS.CALIBRATION_REQUIRED]);
      expect(build({ ...step2, uiMode: "full", activeSection: SECTION_IDS.LIGHTS }).map((n) => n.id)).toEqual([
        SHELL_NOTICE_IDS.CALIBRATION_REQUIRED,
      ]);
      expect(build({ ...step2, uiMode: "full", activeSection: SECTION_IDS.DEVICES }).map((n) => n.id)).toEqual([
        SHELL_NOTICE_IDS.ONBOARDING,
      ]);
    });

    it("asks for the LED layout only when a strip or WLED panel is configured", () => {
      expect(build({ onboardingStep: ONBOARDING_STEPS.LED_SETUP, localTargetConfigured: false })).toEqual([]);
      expect(
        build({ onboardingStep: ONBOARDING_STEPS.LED_SETUP, localTargetConfigured: true }).map((n) => n.id),
      ).toEqual([SHELL_NOTICE_IDS.ONBOARDING]);
    });

    it("turns Ambilight on from the last step itself when the mode is available", () => {
      const handlers = makeHandlers();
      const notice = byId({ onboardingStep: ONBOARDING_STEPS.TURN_ON }, SHELL_NOTICE_IDS.ONBOARDING, handlers);
      expect(notice.message).toBe("shell:notices.messages.onboarding.turnOn");
      expect(notice.step).toBe("3/3");
      expect(notice.action?.label).toBe("shell:notices.actions.turnOnAmbilight");
      expect(notice.action?.navigates).toBeUndefined();
      notice.action?.onClick();
      expect(handlers.turnOnAmbilight).toHaveBeenCalledOnce();

      expect(
        byId({ onboardingStep: ONBOARDING_STEPS.TURN_ON, modeTransitioning: true }, SHELL_NOTICE_IDS.ONBOARDING).action
          ?.pending,
      ).toBe(true);
    });

    // A locked Ambilight button has its own notice on the Lights screen.
    it("points at Lights instead while Ambilight is locked, except where the user already is", () => {
      const locked = { onboardingStep: ONBOARDING_STEPS.TURN_ON, ambilightReady: false };
      expect(byId({ ...locked, uiMode: "compact" }, SHELL_NOTICE_IDS.ONBOARDING).action).toBeUndefined();
      expect(
        byId({ ...locked, uiMode: "full", activeSection: SECTION_IDS.LIGHTS }, SHELL_NOTICE_IDS.ONBOARDING).action,
      ).toBeUndefined();

      const handlers = makeHandlers();
      byId({ ...locked, uiMode: "full", activeSection: SECTION_IDS.DEVICES }, SHELL_NOTICE_IDS.ONBOARDING, handlers)
        .action?.onClick();
      expect(handlers.openLights).toHaveBeenCalledOnce();
      expect(handlers.turnOnAmbilight).not.toHaveBeenCalled();
    });

    it("numbers the step and names its dismiss as skipping the guide", () => {
      const handlers = makeHandlers();
      const notice = byId({ onboardingStep: ONBOARDING_STEPS.DEVICES }, SHELL_NOTICE_IDS.ONBOARDING, handlers);
      expect(notice.step).toBe("1/3");
      expect(notice.dismissible).toBe(true);
      expect(notice.dismissLabel).toBe("shell:notices.skipSetupGuide");
      notice.onDismiss?.();
      expect(handlers.completeOnboarding).toHaveBeenCalledOnce();
    });
  });

  // Adding a strip used to switch to LED Setup; it now says so from where
  // the user is.
  describe("LED Setup after a strip was added", () => {
    const next = { ledSetupNext: "strip-1", lights: lights("noLeds"), uiMode: "full" as const };

    it("points at LED Setup from Devices, as a dismissible hint", () => {
      const handlers = makeHandlers();
      const notice = byId({ ...next, activeSection: SECTION_IDS.DEVICES }, SHELL_NOTICE_IDS.LED_SETUP_NEXT, handlers);
      expect(notice).toMatchObject({
        severity: NOTICE_SEVERITY.INFO,
        message: "shell:notices.messages.ledSetupNext",
        dismissible: true,
      });
      expect(notice.action?.navigates).toBe(true);
      notice.action?.onClick();
      // That very strip's, and not the first one's.
      expect(handlers.openLight).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: "strip-1" }));
      expect(handlers.openLedSetup).not.toHaveBeenCalled();
    });

    it("is gone on LED Setup itself", () => {
      expect(build({ ...next, activeSection: SECTION_IDS.DEVICES, ledSetupOpen: true })).toEqual([]);
    });

    it("gives way to the onboarding step and the calibration notice, which say the same", () => {
      expect(
        build({ ...next, activeSection: SECTION_IDS.DEVICES, onboardingStep: ONBOARDING_STEPS.LED_SETUP }).map((n) => n.id),
      ).toEqual([SHELL_NOTICE_IDS.ONBOARDING]);
      expect(
        build({ ...next, activeSection: SECTION_IDS.LIGHTS, calibrationRequired: true }).map((n) => n.id),
      ).toEqual([SHELL_NOTICE_IDS.CALIBRATION_REQUIRED]);
    });
  });

  describe("settings that could not be saved", () => {
    it("says so once, as a dismissible warning condition", () => {
      const notice = byId({ settingsWriteFailing: true }, SHELL_NOTICE_IDS.SETTINGS_NOT_SAVED);

      expect(notice.kind).toBe("condition");
      expect(notice.severity).toBe(NOTICE_SEVERITY.WARNING);
      expect(notice.tier).toBe(NOTICE_TIER.WARNING);
      expect(notice.dismissible).toBe(true);
      expect(notice.message).toBe("shell:notices.messages.settingsNotSaved");
      expect(build({ settingsWriteFailing: true }).filter((n) => n.id === SHELL_NOTICE_IDS.SETTINGS_NOT_SAVED)).toHaveLength(1);
    });

    it("says nothing once a write lands again", () => {
      expect(build({ settingsWriteFailing: false })).toEqual([]);
    });
  });

  describe("update check", () => {
    const FAILURE = { message: "check_for_update not allowed" };

    it("reports a failed background check as a dismissible low-priority event with a retry", () => {
      const handlers = makeHandlers();
      const notice = byId({ updateCheckFailed: FAILURE }, SHELL_NOTICE_IDS.UPDATE_CHECK_FAILED, handlers);

      expect(notice.tier).toBe(NOTICE_TIER.INFO);
      expect(notice.severity).toBe(NOTICE_SEVERITY.INFO);
      expect(notice.kind).toBe("event");
      expect(notice.dismissible).toBe(true);
      expect(notice.message).toBe("shell:notices.messages.updateCheckFailed");
      // The raw message embeds the feed URL and is not the explanation.
      expect(notice.message).not.toContain(FAILURE.message);
      expect(notice.action?.label).toBe("updater:actions.retry");
      expect(notice.action?.pending).toBe(false);
      notice.action?.onClick();
      expect(handlers.retryUpdateCheck).toHaveBeenCalledOnce();
    });

    it("shows the retry as pending while the check it started runs", () => {
      const notice = byId({ updateCheckFailed: FAILURE, updateChecking: true }, SHELL_NOTICE_IDS.UPDATE_CHECK_FAILED);

      expect(notice.action?.label).toBe("updater:checking");
      expect(notice.action?.pending).toBe(true);
    });

    it("sits below everything that concerns the lights, onboarding included", () => {
      const ids = build({
        updateCheckFailed: FAILURE,
        onboardingStep: ONBOARDING_STEPS.TURN_ON,
        availability: "checking",
        usbHeldOut: "unplugged",
      }).map((n) => n.id);

      expect(ids[ids.length - 1]).toBe(SHELL_NOTICE_IDS.UPDATE_CHECK_FAILED);
    });

    it("says nothing without a failure", () => {
      expect(build({ updateChecking: true })).toEqual([]);
    });
  });

  describe("a lit mode whose output is not getting the light", () => {
    it("says a failing send while it fails, naming the output, with the way to Devices", () => {
      const [notice] = build({ outputFailing: "WLED_SEND_FAILED", localTransport: "wled" });
      expect(notice?.id).toBe(SHELL_NOTICE_IDS.OUTPUT_FAILING);
      expect(notice?.tier).toBe(NOTICE_TIER.ERROR_CONDITION);
      expect(notice?.dismissible).toBe(false);
      expect(notice?.action?.label).toBe("shell:notices.actions.devices");
    });

    // The code names no light: "the USB strip" beside two of them was a guess.
    it("leaves it to the light's own line, with its name, once there are several strips", () => {
      const shelf = stripLight("unreachable", { id: "shelf", name: "Shelf", reason: null });
      const notices = build({ outputFailing: "LED_OUTPUT_WRITE_FAILED", lightFaultsDue: true, lights: [...lights("lit"), shelf] });
      expect(notices.map(({ message }) => message)).toEqual(["lights:stage.trouble[name=Shelf,word=lights:state.unreachable]"]);
    });

    it("says a stopped worker, and leaves out the failing send it explains", () => {
      const notices = build({ workerStopped: true, outputFailing: "LED_OUTPUT_WRITE_FAILED" });
      expect(notices.map((n) => n.id)).toContain(SHELL_NOTICE_IDS.WORKER_STOPPED);
      expect(notices.map((n) => n.id)).not.toContain(SHELL_NOTICE_IDS.OUTPUT_FAILING);
    });

    it("warns once about a WLED device and a layout that disagree on the LED count", () => {
      const [notice] = build({ wledLengthMismatch: { panelLeds: 120, frameLeds: 60 } });
      expect(notice?.id).toBe(SHELL_NOTICE_IDS.WLED_LENGTH_MISMATCH);
      expect(notice?.severity).toBe(NOTICE_SEVERITY.WARNING);
      expect(notice?.dismissible).toBe(true);
    });
  });
});


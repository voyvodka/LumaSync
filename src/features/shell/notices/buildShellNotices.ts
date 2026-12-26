import type { TFunction } from "i18next";

import { LIGHT_VIEW, isNotDriven, needsLeds } from "@/features/lights/model/lightState";
import type { MissingHueArea } from "@/features/hue/state/missingHueArea";
import { isWithoutArea, lightName, lightToFix, savedStripId, type Light } from "@/features/lights/model/lights";
import type { SwitchedOff } from "@/features/lights/model/switchedOff";
import type { LocalSink } from "@/features/device/localSink";
import type { TranslationKey } from "@/features/i18n/catalogue";
import { USB_HELD_OUT_REASON, type BootHueRetryState } from "@/shared/contracts/lightingRuntime";
import type { StripLossReason } from "@/features/mode/state/useLightingModeOrchestrator";
import type { HueSolidColorStatusCode } from "@/features/mode/model/hueSolidColorStatus";
import type { OutputAvailability } from "@/features/mode/model/outputAvailability";
import {
  ONBOARDING_STEPS,
  ONBOARDING_TOTAL_STEPS,
  stepIndex,
  type OnboardingStep,
} from "@/features/onboarding/state/onboardingState";
import type { PreviewOpenFailure } from "@/features/preview/previewOpenFailure";
import type { DeviceCategory } from "@/features/device/model/deviceCategories";
import type { UpdateCheckFailure } from "@/features/updater/useUpdateCheckFailedNotice";
import {
  AMBILIGHT_CAPTURE_REASON,
  CAPTURE_FAILURE_BUCKET,
  type CaptureFailureBucket,
  type CaptureFailureNotice,
} from "@/shared/contracts/capture";
import { CAPTURE_DISPLAY_STATE, type CaptureDisplayState, type DisplayId } from "@/shared/contracts/display";
import type { HueRuntimeTarget } from "@/shared/contracts/hue";
import { HUE_LEFT_OUT_REASON, type HueLeftOutReason } from "@/shared/contracts/lighting";
import { HUE_LIGHT_ID, LIGHT_REASON, LIGHT_STATE, type LightId } from "@/shared/contracts/lights";
import { PREVIEW_STATUS } from "@/shared/contracts/preview";
import { SECTION_IDS, type SectionId, type UIMode } from "@/shared/contracts/shell";
import { parseCommandError } from "@/shared/contracts/status";
import { CAPTURE_RECOVERY, type CaptureRecovery } from "@/shared/contracts/telemetry";

import {
  NOTICE_SAID_ON,
  NOTICE_SEVERITY,
  NOTICE_TIER,
  NOTICE_VIEW,
  lightFaultNoticeId,
  orderNotices,
  SHELL_NOTICE_IDS,
  stripNoticeView,
  type NoticeAction,
  type ShellNotice,
} from "./noticeModel";

/** A running capture that stopped, and what is being done about it. */
export interface CaptureStall extends CaptureFailureNotice {
  /** `null` where nothing watches over it. */
  recovery: CaptureRecovery | null;
}

/** The chosen display is not there, or cannot be told from another. */
export interface MissingDisplay {
  state: Exclude<CaptureDisplayState, "main" | "chosen">;
  /** The chosen one as last seen; `null` when it was never seen or has no name. */
  name: string | null;
  /** The display that stands in; `null` while the lights stay dark. */
  standIn: string | null;
  /** The one display that is connected, where there is no other to pick. */
  only: { id: DisplayId; name: string } | null;
  /** The main display; `null` with none connected. */
  main: { id: DisplayId; name: string } | null;
}

/** Everything the shell knows that a notice can be about. Pure data. */
export interface ShellNoticeInput {
  uiMode: UIMode;
  activeSection: SectionId;
  /** LED Setup is open over Devices. */
  ledSetupOpen: boolean;
  availability: OutputAvailability;
  /**
   * The check has run long enough to say so. At launch it usually ends within a second, and a line
   * that came and went in that time pushed the page down and back up under the pointer.
   */
  outputCheckingDue: boolean;
  hueProbeGaveUp: boolean;
  hueProbeChecking: boolean;
  calibrationRequired: boolean;
  /** A `permission`-bucket failure is the lasting condition, every other bucket an event. */
  startFailure: CaptureFailureNotice | null;
  captureStalled: CaptureStall | null;
  /** Ambilight runs and the display it should show is not there. */
  missingDisplay: MissingDisplay | null;
  /** The screen reads as black while something plays, and nobody was told this session. */
  pictureBlack: boolean;
  /** A send to the strip or WLED device is failing now: its code, else `null`. */
  outputFailing: string | null;
  /** The lighting worker stopped on a panic while the mode reads as running. */
  workerStopped: boolean;
  /** The bound WLED device and the strip layout disagree on the LED count. */
  wledLengthMismatch: { panelLeds: number; frameLeds: number } | null;
  stopFailedTargets: HueRuntimeTarget[] | null;
  previewOpenFailure: PreviewOpenFailure | null;
  hueLeftOut: HueLeftOutReason | null;
  /** The bridge a mode went on without answers again, and Hue waits to be turned on. */
  hueReady: boolean;
  /** A Hue-only choice did not start, so what ran before still runs. */
  hueNotStarted: HueLeftOutReason | null;
  /** A choice runs on Hue without the strip it named, which is not connected. */
  usbLeftOut: boolean;
  hueBootRetry: BootHueRetryState | null;
  /** The strip is out of the lights through no choice of the user's; the reason says how. */
  usbHeldOut: StripLossReason | null;
  /** The strip that is switched off and whose port is there again; the user has not silenced it. */
  stripOff: LightId | null;
  /** Lights that went off with a press on another one, which they cannot run beside. */
  switchedOff: SwitchedOff | null;
  /** A switch could not be saved, so it stands where it stood. */
  switchNotSaved: boolean;
  /** A mode was chosen, in the tray say, with every light switched off. */
  noLightOn: boolean;
  /** Hue is switched on, and in this session. */
  hueSelected: boolean;
  hueColorNotice: HueSolidColorStatusCode | null;
  lights: readonly Light[];
  /** One of them has been in trouble for a moment: a strip still opening, or an event on its way, is no news. */
  lightFaultsDue: boolean;
  /** No mode is on, which is when the stage has a button to say what is missing. */
  lightsOff: boolean;
  /** A Hue Bridge is paired and has no area to light. */
  missingHueArea: MissingHueArea | null;
  /** The step the onboarding flow would show now, or `null`. */
  onboardingStep: OnboardingStep | null;
  /** A guide step exists but is held back until the guards settle. */
  onboardingPending: boolean;
  /** The Ambilight button is enabled, so the last guide step can turn it on in place. */
  ambilightReady: boolean;
  modeTransitioning: boolean;
  /** The strip the user just added, while its LEDs are not set up, or `null`. */
  ledSetupNext: LightId | null;
  /** A USB strip or WLED panel is bound — the only outputs calibration applies to. */
  localTargetConfigured: boolean;
  /**
   * The bound local output's transport, so a notice names what is running —
   * "USB" to a WLED user was wrong. `null` reads as USB, the channel's name.
   */
  localTransport: LocalSink["transport"] | null;
  /** This window's last shell-state write failed; the next one that lands clears it. */
  settingsWriteFailing: boolean;
  /** The startup update check failed; a check the user starts reports through the modal instead. */
  updateCheckFailed: UpdateCheckFailure | null;
  updateChecking: boolean;
}

export interface ShellNoticeHandlers {
  openCaptureSettings: () => void;
  /** The running mode once more, as pressing its button does: a capture or worker that stopped starts. */
  restartLighting: () => void;
  useDisplay: (id: DisplayId) => void;
  openDevices: (category?: DeviceCategory) => void;
  /** Where this very light is put right. */
  openLight: (light: Light) => void;
  openLedSetup: () => void;
  openLights: () => void;
  retryHueProbe?: () => void;
  retryHueStop: () => void;
  completeOnboarding: () => void;
  turnOnAmbilight: () => void;
  retryUpdateCheck: () => void;
  turnOnLight: (id: LightId) => void;
  hideStripOffNotice: () => void;
}

export const HUE_LEFT_OUT_MESSAGE: Record<HueLeftOutReason, TranslationKey> = {
  [HUE_LEFT_OUT_REASON.UNREACHABLE]: "shell:notices.messages.hueLeftOut.unreachable",
  [HUE_LEFT_OUT_REASON.AUTH]: "shell:notices.messages.hueLeftOut.auth",
  [HUE_LEFT_OUT_REASON.CONFIG]: "shell:notices.messages.hueLeftOut.config",
  [HUE_LEFT_OUT_REASON.BUSY]: "shell:notices.messages.hueLeftOut.busy",
  [HUE_LEFT_OUT_REASON.BUSY_GAVE_UP]: "shell:notices.messages.hueLeftOut.busyGaveUp",
  [HUE_LEFT_OUT_REASON.IN_USE]: "shell:notices.messages.hueLeftOut.inUse",
  [HUE_LEFT_OUT_REASON.NO_LIGHTS]: "shell:notices.messages.hueLeftOut.noLights",
};

/** The two busy reasons belong to the launch's wait and never answer a choice. */
export const HUE_NOT_STARTED_MESSAGE: Record<HueLeftOutReason, TranslationKey> = {
  [HUE_LEFT_OUT_REASON.UNREACHABLE]: "shell:notices.messages.hueNotStarted.unreachable",
  [HUE_LEFT_OUT_REASON.AUTH]: "shell:notices.messages.hueNotStarted.auth",
  [HUE_LEFT_OUT_REASON.CONFIG]: "shell:notices.messages.hueNotStarted.config",
  [HUE_LEFT_OUT_REASON.BUSY]: "shell:notices.messages.hueNotStarted.inUse",
  [HUE_LEFT_OUT_REASON.BUSY_GAVE_UP]: "shell:notices.messages.hueNotStarted.inUse",
  [HUE_LEFT_OUT_REASON.IN_USE]: "shell:notices.messages.hueNotStarted.inUse",
  [HUE_LEFT_OUT_REASON.NO_LIGHTS]: "shell:notices.messages.hueNotStarted.noLights",
};

/** With its name while one strip is on; the reason does not say which of several went last. */
const UNPLUGGED_MESSAGE = {
  [USB_HELD_OUT_REASON.UNPLUGGED]: { one: "shell:notices.messages.unplugged.one", several: "shell:notices.messages.unplugged.several" },
  [USB_HELD_OUT_REASON.UNPLUGGED_LIGHTS_OFF]: {
    one: "shell:notices.messages.unpluggedLightsOff.one",
    several: "shell:notices.messages.unpluggedLightsOff.several",
  },
} as const satisfies Record<Exclude<StripLossReason, "portRefused">, Record<"one" | "several", TranslationKey>>;

/** `permission` is a notice of its own, and `internal` reads its reason. */
const START_FAILED_MESSAGE: Record<Exclude<CaptureFailureBucket, "permission" | "internal">, TranslationKey> = {
  [CAPTURE_FAILURE_BUCKET.DISPLAY]: "shell:notices.messages.startFailed.display",
  [CAPTURE_FAILURE_BUCKET.TRANSIENT]: "shell:notices.messages.startFailed.transient",
  [CAPTURE_FAILURE_BUCKET.UNSUPPORTED]: "shell:notices.messages.startFailed.unsupported",
  [CAPTURE_FAILURE_BUCKET.OUTPUT]: "shell:notices.messages.startFailed.output",
  [CAPTURE_FAILURE_BUCKET.REFUSED]: "shell:notices.messages.startFailed.refused",
  [CAPTURE_FAILURE_BUCKET.STOPPED_BY_USER]: "shell:notices.messages.startFailed.stoppedByUser",
};

const PREVIEW_OPEN_FAILED_MESSAGE: Record<PreviewOpenFailure, TranslationKey> = {
  [PREVIEW_STATUS.DISPLAY_NOT_FOUND]: "shell:notices.messages.previewOpenFailed.noDisplay",
  [PREVIEW_STATUS.OPEN_FAILED]: "shell:notices.messages.previewOpenFailed.failed",
};

const ONBOARDING_MESSAGE: Record<Exclude<OnboardingStep, "complete">, TranslationKey> = {
  [ONBOARDING_STEPS.DEVICES]: "shell:notices.messages.onboarding.devices",
  [ONBOARDING_STEPS.LED_SETUP]: "shell:notices.messages.onboarding.ledSetup",
  [ONBOARDING_STEPS.TURN_ON]: "shell:notices.messages.onboarding.turnOn",
};

const AREA_STEP_MESSAGE: Record<MissingHueArea, TranslationKey> = {
  create: "shell:notices.messages.onboarding.createArea",
  choose: "shell:notices.messages.onboarding.chooseArea",
};

/** The `usb` target's name for the user: a WLED device drives that channel too. */
export function localOutputName(transport: LocalSink["transport"] | null, t: TFunction): string {
  return transport === "wled" ? t("common:hotplug.wledLabel") : t("common:hotplug.targetLabel.usb");
}

/** The strip is there and its start failed on the way to it. */
const UNRESPONSIVE_OUTPUT: ReadonlySet<string | null> = new Set([
  AMBILIGHT_CAPTURE_REASON.LED_OUTPUT_PORT_OPEN_FAILED,
  AMBILIGHT_CAPTURE_REASON.LED_OUTPUT_WRITE_FAILED,
  AMBILIGHT_CAPTURE_REASON.LED_OUTPUT_FLUSH_FAILED,
]);

export function startFailureMessage(failure: CaptureFailureNotice, t: TFunction): string {
  if (failure.bucket === CAPTURE_FAILURE_BUCKET.PERMISSION) return t("shell:notices.messages.capturePermission");
  if (failure.bucket === CAPTURE_FAILURE_BUCKET.INTERNAL) {
    // "Screen capture failed ()." shipped when the backend sent no details.
    return failure.reason
      ? t("shell:notices.messages.startFailed.internal", { reason: failure.reason })
      : t("shell:notices.messages.startFailed.internalNoReason");
  }
  if (
    failure.bucket === CAPTURE_FAILURE_BUCKET.OUTPUT &&
    UNRESPONSIVE_OUTPUT.has(parseCommandError(failure.reason).code)
  ) {
    return t("shell:notices.messages.startFailed.outputUnresponsive");
  }
  return t(START_FAILED_MESSAGE[failure.bucket]);
}

const SWITCHED_OFF_MESSAGE = {
  usbOrWled: "shell:notices.messages.switchedOff.usbOrWled",
  oneWled: "shell:notices.messages.switchedOff.oneWled",
} as const satisfies Record<SwitchedOff["why"], TranslationKey>;

/** What went off with the press on another light, by its name where it is one. */
function switchedOffMessage({ ids, why }: SwitchedOff, lights: readonly Light[], t: TFunction): string {
  const off = lights.filter(({ id }) => ids.includes(id));
  if (off.length !== 1) return t("shell:notices.messages.switchedOff.strips");
  return t(SWITCHED_OFF_MESSAGE[why], { name: lightName(off[0]!, t) });
}

function stalledMessage(stall: CaptureStall, t: TFunction): string {
  switch (stall.bucket) {
    case CAPTURE_FAILURE_BUCKET.PERMISSION:
      return t("shell:notices.messages.capturePermission");
    case CAPTURE_FAILURE_BUCKET.REFUSED:
      return t("shell:notices.messages.captureStalled.refused");
    case CAPTURE_FAILURE_BUCKET.STOPPED_BY_USER:
      return t("shell:notices.messages.captureStalled.stoppedByUser");
    default:
      break;
  }
  switch (stall.recovery) {
    case CAPTURE_RECOVERY.RETRYING:
      return t("shell:notices.messages.captureStalled.retrying");
    case CAPTURE_RECOVERY.KEEPS_STOPPING:
      return t("shell:notices.messages.captureStalled.keepsStopping");
    case CAPTURE_RECOVERY.NEEDS_USER:
      return t("shell:notices.messages.captureStalled.gaveUp");
    default:
      break;
  }
  if (stall.bucket === CAPTURE_FAILURE_BUCKET.DISPLAY) return t("shell:notices.messages.captureStalled.display");
  return stall.reason
    ? t("shell:notices.messages.captureStalled.generic", { reason: stall.reason })
    : t("shell:notices.messages.captureStalled.genericNoReason");
}

/** `null` while the display is waited for: most are back before anyone needs a sentence. */
function missingDisplayMessage(missing: MissingDisplay, t: TFunction): string | null {
  const name = missing.name ?? t("shell:notices.messages.captureDisplay.unnamed");
  switch (missing.state) {
    case CAPTURE_DISPLAY_STATE.WAITING:
      return null;
    case CAPTURE_DISPLAY_STATE.UNSURE:
      return t("shell:notices.messages.captureDisplay.unsure");
    case CAPTURE_DISPLAY_STATE.EARLIER_MISSING:
      return missing.standIn === null
        ? t("shell:notices.messages.captureDisplay.waits", { name })
        : t("shell:notices.messages.captureDisplay.earlier", { display: missing.standIn });
    case CAPTURE_DISPLAY_STATE.MISSING:
      return t("shell:notices.messages.captureDisplay.waits", { name });
  }
}

/**
 * Every notice the shell should show right now, in queue order. Which notices
 * exist is decided here and nowhere else. They are listed by source; the tier
 * sort at the end, not this listing, is what puts them in order.
 */
export function buildShellNotices(
  input: ShellNoticeInput,
  handlers: ShellNoticeHandlers,
  t: TFunction,
): ShellNotice[] {
  const notices: ShellNotice[] = [];
  const compact = input.uiMode === "compact";
  const localOutputLabel = localOutputName(input.localTransport, t);
  // Only a word that is there says it.
  const hueInTrouble = input.lights.some((light) => light.kind === "hue" && light.tone === "fault");
  const stripAway = input.lights.some((light) => light.kind !== "hue" && light.word === LIGHT_VIEW.notConnected.word);
  const unlaid = input.lights.find(needsLeds);
  const devicesAction = (category?: DeviceCategory) => ({
    label: t("shell:notices.actions.devices"),
    onClick: () => handlers.openDevices(category),
    navigates: true,
  });
  const ledSetupAction = {
    label: t("shell:notices.actions.ledSetup"),
    onClick: handlers.openLedSetup,
    navigates: true,
  };

  const lightAction = (light: Light): NoticeAction => ({
    label: t(needsLeds(light) ? "shell:notices.actions.ledSetup" : "shell:notices.actions.devices"),
    onClick: () => handlers.openLight(light),
    navigates: true,
  });

  const captureSettingsAction = {
    label: t("shell:notices.actions.systemSettings"),
    onClick: handlers.openCaptureSettings,
    navigates: true,
    testId: "capture-permission-settings-button",
  };

  const restartAction = (testId: string) => ({
    label: t("shell:notices.actions.restart"),
    onClick: handlers.restartLighting,
    pending: input.modeTransitioning,
    testId,
  });

  const permission =
    input.startFailure?.bucket === CAPTURE_FAILURE_BUCKET.PERMISSION ? input.startFailure : null;
  const startFailure = permission === null ? input.startFailure : null;
  const strips = input.lights.filter(({ kind }) => kind === "usb" || kind === "wled");
  const unreached = strips.filter(({ state }) => state === LIGHT_STATE.SILENT);
  // A stopped worker sends nothing, so it also explains any failing output. The code names no light: of
  // several strips the one that is not reached has a line of its own, with its name.
  const outputFailing = input.workerStopped || (strips.length > 1 && unreached.length > 0) ? null : input.outputFailing;
  // A start failure means no worker exists, so the two can never co-fire; the
  // start notice wins to keep that invariant obvious if one ever does.
  // A display that is not there has a line of its own.
  const stalled =
    input.startFailure !== null ||
    (input.missingDisplay !== null && input.captureStalled?.bucket === CAPTURE_FAILURE_BUCKET.DISPLAY)
      ? null
      : input.captureStalled;
  const missingDisplay = input.missingDisplay && missingDisplayMessage(input.missingDisplay, t);
  // No output, checking and calibration explain why the Lights mode buttons
  // are dim, so they show where those buttons are: always in compact, and on
  // the Lights section in full.
  const onLights = compact || input.activeSection === SECTION_IDS.LIGHTS;
  // Only with nothing else to light: beside a strip it is no more than a light not added yet.
  const missingArea = input.availability === "none" ? input.missingHueArea : null;
  // Past its first step the guide does not go back, but a last area deleted leaves nothing to turn on.
  const guideStep =
    missingArea !== null && input.onboardingStep === ONBOARDING_STEPS.TURN_ON ? ONBOARDING_STEPS.DEVICES : input.onboardingStep;
  // The guide's first step says what "no reachable output" says, as a welcome
  // rather than a red error on a fresh install — so it wins, and the error
  // waits while a step is still being decided. Only the copy for a bridge probe
  // that gave up adds something the step does not: a retry.
  const guideExplainsNoOutput =
    !input.hueProbeGaveUp &&
    (input.onboardingPending || guideStep === ONBOARDING_STEPS.DEVICES);
  const outputNoneShown = onLights && input.availability === "none" && !guideExplainsNoOutput;
  // With nothing to send frames to, calibrating is not the next step.
  const calibrationShown = onLights && input.calibrationRequired && input.availability !== "none";

  // ── Capture ──────────────────────────────────────────────────────────
  if (permission) {
    notices.push({
      id: SHELL_NOTICE_IDS.CAPTURE_PERMISSION,
      tier: NOTICE_TIER.ERROR_CONDITION,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "condition",
      message: t("shell:notices.messages.capturePermission"),
      action: captureSettingsAction,
      dismissible: false,
      source: permission,
      testId: "capture-start-failed-notice",
    });
  }
  if (stalled) {
    const hasSettingsPage =
      stalled.bucket === CAPTURE_FAILURE_BUCKET.PERMISSION || stalled.bucket === CAPTURE_FAILURE_BUCKET.REFUSED;
    const comesBack =
      stalled.recovery === CAPTURE_RECOVERY.RETRYING || stalled.recovery === CAPTURE_RECOVERY.KEEPS_STOPPING;
    notices.push({
      id: SHELL_NOTICE_IDS.CAPTURE_STALLED,
      tier: comesBack ? NOTICE_TIER.WARNING : NOTICE_TIER.ERROR_CONDITION,
      severity: comesBack ? NOTICE_SEVERITY.WARNING : NOTICE_SEVERITY.ERROR,
      kind: "condition",
      message: stalledMessage(stalled, t),
      action: hasSettingsPage
        ? captureSettingsAction
        : stalled.bucket === CAPTURE_FAILURE_BUCKET.DISPLAY && stalled.recovery === null
          ? ledSetupAction
          : restartAction("capture-stalled-restart"),
      secondaryAction: hasSettingsPage ? restartAction("capture-stalled-restart") : undefined,
      dismissible: false,
      source: stalled.bucket,
      testId: "capture-stalled-notice",
      data: { "data-recovery": stalled.recovery ?? "none" },
    });
  }
  if (input.missingDisplay && missingDisplay) {
    const { state, name, only, main, standIn } = input.missingDisplay;
    // Where the lights are dark, one press lights them; a display that stands in is no answer to take.
    const usable = only ?? (state === CAPTURE_DISPLAY_STATE.MISSING ? main : null);
    // Two of a model: "X isn't connected" beside "Use X" would read as a contradiction.
    const unnamed = only === null ? t("shell:notices.actions.useMainScreen") : t("shell:notices.actions.useConnectedScreen");
    const choose = { label: t("shell:notices.actions.chooseScreen"), onClick: handlers.openLedSetup, navigates: true };
    notices.push({
      id: SHELL_NOTICE_IDS.CAPTURE_DISPLAY,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "condition",
      message: missingDisplay,
      action:
        usable === null
          ? choose
          : {
              label: usable.name === name ? unnamed : t("shell:notices.actions.useScreen", { display: usable.name }),
              onClick: () => handlers.useDisplay(usable.id),
              testId: "capture-display-use",
            },
      secondaryAction: usable !== null && only === null ? choose : undefined,
      // A choice nobody may remember; the others stay true until they are answered.
      dismissible: state === CAPTURE_DISPLAY_STATE.EARLIER_MISSING,
      source: `${state}:${standIn ?? ""}`,
      testId: "capture-display-notice",
      data: { "data-state": state },
    });
  }
  if (input.pictureBlack) {
    notices.push({
      id: SHELL_NOTICE_IDS.PICTURE_BLACK,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: t("shell:notices.messages.pictureBlack"),
      dismissible: true,
      source: true,
      testId: "picture-black-notice",
    });
  }
  if (input.workerStopped) {
    notices.push({
      id: SHELL_NOTICE_IDS.WORKER_STOPPED,
      tier: NOTICE_TIER.ERROR_CONDITION,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "condition",
      message: t("shell:notices.messages.workerStopped"),
      action: restartAction("worker-stopped-restart"),
      dismissible: false,
      source: "worker-stopped",
      testId: "worker-stopped-notice",
    });
  }
  if (outputFailing) {
    notices.push({
      id: SHELL_NOTICE_IDS.OUTPUT_FAILING,
      tier: NOTICE_TIER.ERROR_CONDITION,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "condition",
      message: t("shell:notices.messages.outputFailing", { output: localOutputLabel }),
      action: devicesAction("strips"),
      dismissible: false,
      source: outputFailing,
      testId: "output-failing-notice",
    });
  }
  if (input.wledLengthMismatch) {
    notices.push({
      id: SHELL_NOTICE_IDS.WLED_LENGTH_MISMATCH,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: t("shell:notices.messages.wledLengthMismatch", {
        panel: input.wledLengthMismatch.panelLeds,
        frame: input.wledLengthMismatch.frameLeds,
      }),
      action: devicesAction("strips"),
      dismissible: true,
      source: input.wledLengthMismatch,
      testId: "wled-length-mismatch-notice",
    });
  }
  if (startFailure) {
    notices.push({
      id: SHELL_NOTICE_IDS.START_FAILED,
      tier: NOTICE_TIER.ERROR_EVENT,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "event",
      message: startFailureMessage(startFailure, t),
      action:
        startFailure.bucket === CAPTURE_FAILURE_BUCKET.DISPLAY
          ? ledSetupAction
          : startFailure.bucket === CAPTURE_FAILURE_BUCKET.OUTPUT
            ? devicesAction("strips")
            : startFailure.bucket === CAPTURE_FAILURE_BUCKET.REFUSED
              ? captureSettingsAction
              : startFailure.bucket === CAPTURE_FAILURE_BUCKET.TRANSIENT
                ? {
                    label: t("shell:notices.actions.tryAgain"),
                    onClick: handlers.turnOnAmbilight,
                    pending: input.modeTransitioning,
                    dismisses: true,
                    testId: "start-failed-try-again",
                  }
                : undefined,
      dismissible: true,
      source: startFailure,
      testId: "capture-start-failed-notice",
    });
  }
  const stopFailedTargets = input.stopFailedTargets ?? [];
  if (stopFailedTargets.length > 0) {
    // `usb` is the local channel, which a WLED panel drives too.
    const targets = stopFailedTargets
      .map((target) => (target === "usb" ? localOutputLabel : t(`common:hotplug.targetLabel.${target}` as const)))
      .join(", ");
    notices.push({
      id: SHELL_NOTICE_IDS.STOP_FAILED,
      tier: NOTICE_TIER.ERROR_EVENT,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "event",
      // The button only reaches Hue; the strip stops with the mode.
      message: stopFailedTargets.includes("usb")
        ? t("shell:notices.messages.stopFailedUsb", { targets })
        : t("shell:notices.messages.stopFailed", { targets }),
      action: stopFailedTargets.includes("hue")
        ? { label: t("hue:actions.stop"), onClick: handlers.retryHueStop, testId: "stop-failed-retry" }
        : undefined,
      dismissible: true,
      source: input.stopFailedTargets,
      testId: "stop-failed-notice",
      // The Hue card's partial-stop state offers the same button. A strip that
      // did not stop is news the card does not carry, so that copy stays.
      shownBy: stopFailedTargets.every((target) => target === "hue") ? NOTICE_VIEW.DEVICES_HUE : undefined,
    });
  }
  if (input.previewOpenFailure) {
    notices.push({
      id: SHELL_NOTICE_IDS.PREVIEW_OPEN_FAILED,
      tier: NOTICE_TIER.ERROR_EVENT,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "event",
      message: t(PREVIEW_OPEN_FAILED_MESSAGE[input.previewOpenFailure]),
      dismissible: true,
      source: input.previewOpenFailure,
      testId: "preview-open-failed-notice",
    });
  }

  // ── Hue and USB ──────────────────────────────────────────────────────
  // Each Hue notice here is also the state of the Devices → Hue card, so the
  // strip defers to that page while it is open (`shownBy`).
  // A bridge that answers again: `hueReady` says that, and this one would no longer be true.
  const answersAgain =
    input.hueLeftOut === HUE_LEFT_OUT_REASON.UNREACHABLE &&
    input.lights.some((light) => light.kind === "hue" && light.state === LIGHT_STATE.READY);
  if (input.hueLeftOut && !answersAgain) {
    // Busy describes a wait still under way, which the retry replaces or clears.
    const waiting = input.hueLeftOut === HUE_LEFT_OUT_REASON.BUSY;
    const opensDevices =
      input.hueLeftOut === HUE_LEFT_OUT_REASON.AUTH ||
      input.hueLeftOut === HUE_LEFT_OUT_REASON.UNREACHABLE ||
      input.hueLeftOut === HUE_LEFT_OUT_REASON.CONFIG ||
      input.hueLeftOut === HUE_LEFT_OUT_REASON.NO_LIGHTS;
    notices.push({
      id: SHELL_NOTICE_IDS.HUE_LEFT_OUT,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: waiting ? "condition" : "event",
      message: t(HUE_LEFT_OUT_MESSAGE[input.hueLeftOut], { output: localOutputLabel }),
      action: opensDevices ? devicesAction("hue") : undefined,
      dismissible: !waiting,
      source: input.hueLeftOut,
      testId: "hue-left-out-notice",
      saidOn: opensDevices && hueInTrouble ? NOTICE_SAID_ON.LIGHTS : undefined,
      shownBy: NOTICE_VIEW.DEVICES_HUE,
      data: { "data-reason": input.hueLeftOut },
    });
  }
  if (input.hueReady) {
    notices.push({
      id: SHELL_NOTICE_IDS.HUE_READY,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: t("shell:notices.messages.hueReady"),
      action: {
        label: t("shell:notices.actions.turnOnHue"),
        onClick: () => handlers.turnOnLight(HUE_LIGHT_ID),
        dismisses: true,
        testId: "hue-ready-turn-on",
      },
      dismissible: true,
      source: true,
      testId: "hue-ready-notice",
      shownBy: NOTICE_VIEW.DEVICES_HUE,
    });
  }
  if (input.hueNotStarted) {
    notices.push({
      id: SHELL_NOTICE_IDS.HUE_NOT_STARTED,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: t(HUE_NOT_STARTED_MESSAGE[input.hueNotStarted]),
      action: devicesAction("hue"),
      dismissible: true,
      source: input.hueNotStarted,
      testId: "hue-not-started-notice",
      shownBy: NOTICE_VIEW.DEVICES_HUE,
      data: { "data-reason": input.hueNotStarted },
    });
  }
  if (input.usbLeftOut) {
    notices.push({
      id: SHELL_NOTICE_IDS.USB_LEFT_OUT,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: t("shell:notices.messages.usbLeftOut"),
      action: devicesAction("strips"),
      dismissible: true,
      source: true,
      testId: "usb-left-out-notice",
      saidOn: stripAway ? NOTICE_SAID_ON.LIGHTS : undefined,
    });
  }
  // Only the give-up: the wait is the light's own "Waiting". Never co-fires with the left-out notice:
  // that one means a mode is running.
  if (input.hueBootRetry === "gaveUp") {
    notices.push({
      id: SHELL_NOTICE_IDS.HUE_BOOT_RETRY,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: t("shell:notices.messages.hueBootRetryGaveUp"),
      dismissible: true,
      source: input.hueBootRetry,
      testId: "hue-boot-retry-notice",
      shownBy: NOTICE_VIEW.DEVICES_HUE,
      data: { "data-state": input.hueBootRetry },
    });
  }
  if (input.usbHeldOut === USB_HELD_OUT_REASON.PORT_REFUSED) {
    notices.push({
      id: SHELL_NOTICE_IDS.USB_UNSUPPORTED,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      // "Switched to Hue" is only true when Hue is what is left.
      message: input.hueSelected
        ? t("shell:notices.messages.usbUnsupportedFallback")
        : t("shell:notices.messages.usbUnsupportedNoFallback"),
      // Only the no-fallback copy sends the user to Devices.
      action: input.hueSelected ? undefined : devicesAction("strips"),
      dismissible: true,
      source: input.usbHeldOut,
      testId: "usb-unsupported-notice",
    });
  } else if (input.usbHeldOut) {
    const [gone, another] = strips.filter(({ on }) => on);
    const message = UNPLUGGED_MESSAGE[input.usbHeldOut];
    notices.push({
      id: SHELL_NOTICE_IDS.USB_DISCONNECTED,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: gone && !another ? t(message.one, { name: lightName(gone, t) }) : t(message.several),
      dismissible: true,
      source: input.usbHeldOut,
      testId: "usb-disconnect-notice",
      saidOn: input.usbHeldOut === USB_HELD_OUT_REASON.UNPLUGGED && stripAway ? NOTICE_SAID_ON.LIGHTS : undefined,
    });
  }
  const stripOff = input.lights.find(({ id }) => id === input.stripOff);
  if (stripOff) {
    notices.push({
      id: SHELL_NOTICE_IDS.STRIP_OFF,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: t("shell:notices.messages.lightOff", { name: lightName(stripOff, t) }),
      action: {
        label: t("shell:notices.actions.turnOn"),
        onClick: () => handlers.turnOnLight(stripOff.id),
        dismisses: true,
        testId: "strip-off-turn-on",
      },
      secondaryAction: {
        label: t("shell:notices.actions.dontShowAgain"),
        onClick: handlers.hideStripOffNotice,
        dismisses: true,
        testId: "strip-off-hide",
      },
      dismissible: true,
      source: stripOff.id,
      testId: "strip-off-notice",
    });
  }
  if (input.switchedOff) {
    notices.push({
      id: SHELL_NOTICE_IDS.SWITCHED_OFF,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: switchedOffMessage(input.switchedOff, input.lights, t),
      dismissible: true,
      source: input.switchedOff,
      testId: "switched-off-notice",
    });
  }
  if (input.switchNotSaved) {
    notices.push({
      id: SHELL_NOTICE_IDS.SWITCH_NOT_SAVED,
      tier: NOTICE_TIER.ERROR_EVENT,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "event",
      message: t("shell:notices.messages.switchNotSaved"),
      dismissible: true,
      source: true,
      testId: "switch-not-saved-notice",
    });
  }
  if (input.hueColorNotice) {
    notices.push({
      id: SHELL_NOTICE_IDS.HUE_COLOR,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "event",
      message: t("shell:notices.messages.hueColorNoLights"),
      action: devicesAction("hue"),
      dismissible: true,
      source: input.hueColorNotice,
      testId: "hue-color-notice",
      shownBy: NOTICE_VIEW.DEVICES_HUE,
    });
  }

  // ── A light in trouble ───────────────────────────────────────────────
  // A fault no choice or launch raised has no event: a key refused in the middle of a run stood on Lights
  // alone. While an event about this light is up, that one says more.
  const toldByEvent = (light: Light): boolean => {
    if (input.workerStopped && light.reason === LIGHT_REASON.FAULT) return true;
    if (light.kind === "hue") {
      if (isWithoutArea(light) && guideStep === ONBOARDING_STEPS.DEVICES) return true;
      return input.hueLeftOut !== null || input.hueNotStarted !== null || input.hueBootRetry === "gaveUp";
    }
    if (needsLeds(light)) {
      return input.ledSetupOpen || input.ledSetupNext === light.id || input.onboardingStep === ONBOARDING_STEPS.LED_SETUP;
    }
    if (outputFailing !== null && unreached.includes(light)) return true;
    return input.usbHeldOut !== null || input.usbLeftOut || startFailure?.bucket === CAPTURE_FAILURE_BUCKET.OUTPUT;
  };
  if (input.lightFaultsDue) {
    for (const light of input.lights) {
      // Nobody waits for one this build does not drive.
      if (light.tone !== "fault" || isNotDriven(light) || toldByEvent(light)) continue;
      const strip = savedStripId(light);
      notices.push({
        id: lightFaultNoticeId(light.id),
        tier: NOTICE_TIER.WARNING,
        severity: NOTICE_SEVERITY.WARNING,
        kind: "condition",
        message: t("lights:stage.trouble", { name: lightName(light, t), word: t(light.word) }),
        action: lightAction(light),
        // It can stand for good: a strip left at home.
        dismissible: true,
        source: light.word,
        testId: "light-fault-notice",
        saidOn: NOTICE_SAID_ON.LIGHTS,
        shownBy: light.kind === "hue" ? NOTICE_VIEW.DEVICES_HUE : strip === null ? undefined : stripNoticeView(strip),
        data: { "data-light": light.id },
      });
    }
  }

  // ── Every light is off ───────────────────────────────────────────────
  // Lights and compact say it on the stage, beside the switches that put it right.
  if (input.noLightOn || (onLights && input.availability === "off")) {
    notices.push({
      id: SHELL_NOTICE_IDS.NO_LIGHT_ON,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: input.noLightOn ? "event" : "condition",
      message: t("shell:notices.messages.noLightOn"),
      action: onLights ? undefined : { label: t("shell:notices.actions.lights"), onClick: handlers.openLights, navigates: true },
      dismissible: input.noLightOn,
      source: true,
      testId: "no-light-on-notice",
      saidOn: NOTICE_SAID_ON.LIGHTS,
    });
  }

  // ── Outputs and calibration ──────────────────────────────────────────
  if (outputNoneShown) {
    const offerRetry = input.hueProbeGaveUp && handlers.retryHueProbe !== undefined;
    // A light the user has is put right; only without one is adding the next step.
    const fix = lightToFix(input.lights);
    const openDevices = fix === null ? devicesAction(missingArea === null ? undefined : "hue") : lightAction(fix);
    notices.push({
      id: SHELL_NOTICE_IDS.OUTPUT_NONE,
      tier: NOTICE_TIER.ERROR_CONDITION,
      // Amber, not red: nothing failed, there is simply nothing to light yet — the stage says the same.
      severity: NOTICE_SEVERITY.WARNING,
      kind: "condition",
      message: input.hueProbeGaveUp
        ? t("shell:notices.messages.outputNoneStopped")
        : fix !== null && !isWithoutArea(fix)
          ? t("shell:notices.messages.outputNoneKnown", { name: lightName(fix, t), word: t(fix.word) })
          : t(missingArea === null ? "shell:notices.messages.outputNone" : "shell:notices.messages.outputNoArea"),
      // The stopped copy says the probe gave up, so checking again is the next step.
      action: offerRetry
        ? {
            label: input.hueProbeChecking ? t("shell:notices.actions.checking") : t("shell:notices.actions.checkAgain"),
            onClick: () => handlers.retryHueProbe?.(),
            pending: input.hueProbeChecking,
          }
        : openDevices,
      secondaryAction: offerRetry ? openDevices : undefined,
      dismissible: false,
      source: `${input.hueProbeGaveUp}:${fix?.id ?? missingArea ?? ""}`,
      testId: "output-none-notice",
      saidOn: input.lightsOff && !offerRetry ? NOTICE_SAID_ON.LIGHTS : undefined,
    });
  }
  if (calibrationShown) {
    notices.push({
      id: SHELL_NOTICE_IDS.CALIBRATION_REQUIRED,
      tier: NOTICE_TIER.ERROR_CONDITION,
      severity: NOTICE_SEVERITY.ERROR,
      kind: "condition",
      message: t("shell:notices.messages.calibrationRequired"),
      action: unlaid === undefined ? ledSetupAction : lightAction(unlaid),
      dismissible: false,
      source: true,
      testId: "calibration-required-notice",
      saidOn: input.lightsOff && unlaid !== undefined ? NOTICE_SAID_ON.LIGHTS : undefined,
    });
  }

  if (onLights && input.availability === "checking" && input.outputCheckingDue) {
    notices.push({
      id: SHELL_NOTICE_IDS.OUTPUT_CHECKING,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "condition",
      message: t("shell:notices.messages.outputChecking"),
      dismissible: false,
      source: true,
      testId: "output-checking",
    });
  }
  // ── Onboarding ───────────────────────────────────────────────────────
  const step = guideStep;
  const onboardingHidden =
    step === null ||
    step === ONBOARDING_STEPS.COMPLETE ||
    // Only after the bridge probe gave up, when the no-output notice carries the retry.
    (step === ONBOARDING_STEPS.DEVICES && outputNoneShown) ||
    // "Calibrate your LEDs" says what the calibration notice already says.
    (step === ONBOARDING_STEPS.LED_SETUP && calibrationShown) ||
    // Calibration maps LEDs; a Hue-only setup has none to map.
    (step === ONBOARDING_STEPS.LED_SETUP && !input.localTargetConfigured);

  // The user stays on the page of the strip they added, and this says what comes next.
  // The onboarding step and the calibration notice say the same, so either wins.
  const nextLight = input.lights.find(({ id }) => id === input.ledSetupNext);
  if (
    nextLight !== undefined &&
    !input.ledSetupOpen &&
    !calibrationShown &&
    !(step === ONBOARDING_STEPS.LED_SETUP && !onboardingHidden)
  ) {
    notices.push({
      id: SHELL_NOTICE_IDS.LED_SETUP_NEXT,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: t("shell:notices.messages.ledSetupNext"),
      action: lightAction(nextLight),
      dismissible: true,
      source: nextLight.id,
      testId: "led-setup-next-notice",
      saidOn: NOTICE_SAID_ON.LIGHTS,
    });
  }

  if (!onboardingHidden) {
    const lackingArea = step === ONBOARDING_STEPS.DEVICES ? missingArea : null;
    const action =
      step === ONBOARDING_STEPS.TURN_ON
        ? input.ambilightReady
          ? {
              label: t("shell:notices.actions.turnOnAmbilight"),
              onClick: handlers.turnOnAmbilight,
              pending: input.modeTransitioning,
              testId: "onboarding-turn-on",
            }
          : // Whatever locks the button says so on the Lights screen, which
            // compact and full-on-Lights already are.
            onLights
            ? undefined
            : { label: t("shell:notices.actions.lights"), onClick: handlers.openLights, navigates: true }
        : step === ONBOARDING_STEPS.DEVICES
          ? devicesAction(lackingArea === null ? undefined : "hue")
          : ledSetupAction;
    notices.push({
      id: SHELL_NOTICE_IDS.ONBOARDING,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "condition",
      message: t(lackingArea === null ? ONBOARDING_MESSAGE[step] : AREA_STEP_MESSAGE[lackingArea]),
      step: `${stepIndex(step)}/${ONBOARDING_TOTAL_STEPS}`,
      action,
      dismissible: true,
      // Skipping ends the guide for good (Settings → Help brings it back), so
      // it is named for what it does rather than as a generic ×.
      dismissLabel: t("shell:notices.skipSetupGuide"),
      onDismiss: handlers.completeOnboarding,
      source: lackingArea === null ? step : `${step}:${lackingArea}`,
      testId: "onboarding-notice",
      // The page is that step.
      shownBy: lackingArea === null ? undefined : NOTICE_VIEW.DEVICES_HUE,
      saidOn: NOTICE_SAID_ON.COMPACT,
    });
  }

  // ── Settings ─────────────────────────────────────────────────────────
  // A condition, but dismissible: once read there is nothing the user can do
  // about it, and every write that lands clears it anyway.
  if (input.settingsWriteFailing) {
    notices.push({
      id: SHELL_NOTICE_IDS.SETTINGS_NOT_SAVED,
      tier: NOTICE_TIER.WARNING,
      severity: NOTICE_SEVERITY.WARNING,
      kind: "condition",
      message: t("shell:notices.messages.settingsNotSaved"),
      dismissible: true,
      source: true,
      testId: "settings-not-saved-notice",
    });
  }

  // ── Updates ──────────────────────────────────────────────────────────
  // Listed last: nothing about the lights depends on it, so it is never the
  // notice that pushes a first-run step out of view.
  if (input.updateCheckFailed) {
    notices.push({
      id: SHELL_NOTICE_IDS.UPDATE_CHECK_FAILED,
      tier: NOTICE_TIER.INFO,
      severity: NOTICE_SEVERITY.INFO,
      kind: "event",
      message: t("shell:notices.messages.updateCheckFailed"),
      action: {
        label: input.updateChecking ? t("updater:checking") : t("updater:actions.retry"),
        onClick: handlers.retryUpdateCheck,
        pending: input.updateChecking,
        testId: "update-check-retry",
      },
      dismissible: true,
      source: input.updateCheckFailed,
      testId: "update-check-failed-notice",
    });
  }

  return orderNotices(notices);
}

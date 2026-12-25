import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  AMBILIGHT_CAPTURE_REASON,
  CAPTURE_FAILURE_BUCKET,
  describeCaptureFailure,
  isScreenCaptureBlocked,
  type CaptureFailureNotice,
} from "@/shared/contracts/capture";
import type { HueRuntimeTarget, HueRuntimeTriggerSource } from "@/shared/contracts/hue";
import { HUE_LEFT_OUT_REASON, LIGHTING_MODE_STATUS, type HueLeftOutReason } from "@/shared/contracts/lighting";
import {
  BOOT_HUE_RETRY_STATE,
  LIGHTING_ORIGIN,
  LIGHTING_RUNTIME_PHASE,
  USB_HELD_OUT_REASON,
  type ApplyOutputsRequest,
  type ApplyOutputsResult,
  type BootHueRetryState,
  type LightingOrigin,
  type LightingOutcome,
  type LightingOutputsStatusCode,
  type ScenePlay,
  type UsbHeldOutReason,
} from "@/shared/contracts/lightingRuntime";
import {
  LIGHTING_MODE_KIND,
  normalizeOutputTargets,
  type AmbilightPayload,
  type EffectPayload,
  type LightingModeConfig,
  type SolidColorPayload,
} from "@/shared/contracts/mode";
import type { RuntimeHealth } from "@/shared/contracts/telemetry";

import { pictureTakesLights } from "@/features/preview/state/previewSessionStore";
import { readRuntimeHealth } from "@/features/telemetry/runtimeHealthSource";
import { useExpiringNotice, type NoticeVisibility } from "@/shared/lib/useExpiringNotice";
import { isWindowVisible, subscribeWindowVisible } from "@/features/shell/windowVisibility";

import { getScreenCapturePermission } from "../captureApi";
import { HUE_SOLID_COLOR_STATUS } from "../model/hueSolidColorStatus";
import { applyOutputs, releaseHueOutput, restartHueOutput as requestHueRestart, retuneLighting } from "../modeApi";
import {
  isOutputsApplied,
  needsCalibration,
  pickStartFailureNotice,
  startFailureNotice,
  usbLeftOut,
  type ChoiceAnswer,
} from "./modeApplyOutcome";
import { createRetuneCoalescer, tuningOf } from "./retuneCoalescer";
import { useLightingRuntime } from "./useLightingRuntime";

/** How long the "stop failed for these targets" toast stays up. */
const STOP_FAILED_NOTICE_MS = 5_000;

/** Longer than the stop toast: this one asks the user to go change a setting. */
const START_FAILED_NOTICE_MS = 8_000;

/** Same length as the start toast: the auth variant asks the user to re-pair. */
const HUE_LEFT_OUT_NOTICE_MS = 8_000;

/** How long either USB-unplugged notice stays up. */
const USB_UNPLUGGED_NOTICE_MS = 5_000;

/** A refused port carries more to read, so it stays up longer. */
const USB_REFUSED_NOTICE_MS = 6_000;

/** Same length as the other notices that ask the user to act. */
const STRIP_OFF_NOTICE_MS = 8_000;

/** `deselected` is no loss: it has a notice of its own. */
export type StripLossReason = Exclude<UsbHeldOutReason, "deselected">;

/** Same length as the other notices that ask the user to act. */
export const BOOT_HUE_RETRY_GAVE_UP_NOTICE_MS = 8_000;

const MAIN_WINDOW: NoticeVisibility = { isVisible: () => isWindowVisible(), subscribe: (l) => subscribeWindowVisible(l) };

const OFF: LightingModeConfig = { kind: LIGHTING_MODE_KIND.OFF };

function lightsStalled(health: RuntimeHealth): boolean {
  return health.captureFailureCode !== null || health.workerStopped;
}

function isPermissionNotice(notice: CaptureFailureNotice | null): boolean {
  return notice?.bucket === CAPTURE_FAILURE_BUCKET.PERMISSION;
}

function withoutPermissionNotice(notice: CaptureFailureNotice | null): CaptureFailureNotice | null {
  return isPermissionNotice(notice) ? null : notice;
}

/** The saved mode the launch restores, read by bootstrap before it asks. */
export interface BootLightingInput {
  lightingMode?: LightingModeConfig;
}

export interface LightingModeOrchestratorInput {
  /** Calibration gate: a USB target with no calibration routes the user to the editor. */
  onRequireCalibration: () => void;
  reportHueSolidColorStatus: (code: string) => void;
}

export interface LightingModeOrchestrator {
  /** What runs, with each mode's last settings kept through Off. */
  lightingMode: LightingModeConfig;
  selectedOutputTargets: HueRuntimeTarget[];
  activeOutputTargets: HueRuntimeTarget[];
  /** On to the user, and out of this session through no choice of theirs. */
  missingOutputTargets: HueRuntimeTarget[];
  isModeTransitioning: boolean;
  /** Any change is on its way, a launch's or another window's too. */
  isChanging: boolean;
  stopFailedNotice: HueRuntimeTarget[] | null;
  startFailedNotice: CaptureFailureNotice | null;
  /** The permission came back: the permission notice, a condition, is no longer true. */
  clearCapturePermissionNotice: () => void;
  /** A `[usb, hue]` start ran on USB alone this session; the reason picks the copy. */
  hueLeftOutNotice: HueLeftOutReason | null;
  /** A Hue-only choice did not start; the reason picks the copy. */
  hueNotStartedNotice: HueLeftOutReason | null;
  /** A choice ran on Hue without the strip it also named, which is not connected. */
  usbLeftOutNotice: boolean;
  /** The strip is out of the lights through no choice of the user's; the reason picks the copy. */
  usbHeldOutNotice: StripLossReason | null;
  /** The same as the snapshot says it, which holds until a choice or a connect. */
  /** A strip or WLED device came back by itself while `usb` is off in the outputs. */
  stripOffNotice: boolean;
  /** The last apply found the bound WLED device's LED count and the layout's apart. */
  wledLengthMismatchNotice: { panelLeds: number; frameLeds: number } | null;
  /**
   * Why Hue is out of the running mode, for the light's word. Raised with the
   * notice but not dismissed with it: it holds until Hue joins, or the user
   * makes a mode or output choice.
   */
  hueHeldOutReason: HueLeftOutReason | null;
  /** What runs is an app's light; `false` until the first snapshot. */
  forApp: boolean;
  /** The newest test pattern run that has ended; 0 until the first snapshot. */
  endedTestRun: number;
  /** A boot restore is waiting for the bridge to free its area, or gave up waiting. */
  bootHueRetryNotice: BootHueRetryState | null;
  /** The newest choice's answer, whichever surface made it; `undefined` until the first snapshot. */
  lastOutcome: LightingOutcome | null | undefined;
  /** `scene` says the mode is a scene's look, whose brightness is not the user's. */
  handleLightingModeChange: (mode: LightingModeConfig, scene?: ScenePlay) => Promise<void>;
  /** A choice of outputs — the Lights toggles, pairing a strip, the unsupported-port fallback. */
  handleOutputTargetsChange: (targets: HueRuntimeTarget[]) => Promise<void>;
  /** A Hue stop from outside the mode controls: a running mode lets go of Hue first. */
  stopHueOutput: (triggerSource: HueRuntimeTriggerSource) => Promise<void>;
  /** The Hue page's Start again and Reconnect: a fresh stream, with Hue in the running mode.
   *  Resolves to the answer's code, or `null` when the request itself failed. */
  restartHueOutput: () => Promise<LightingOutputsStatusCode | null>;
  /** The launch restore, once per boot. */
  restoreAtBoot: (saved: BootLightingInput) => Promise<void>;
}

/** The request's mode: the kind, and a payload only when the caller has one. */
function choiceOf(mode: LightingModeConfig): LightingModeConfig {
  return {
    kind: mode.kind,
    ...(mode.solid ? { solid: mode.solid } : {}),
    ...(mode.ambilight ? { ambilight: mode.ambilight } : {}),
    ...(mode.effect ? { effect: mode.effect } : {}),
  };
}

/**
 * The main window's half of the lighting transaction. Every choice goes to
 * Rust as one `apply_outputs` (or one `retune_lighting` for a nudge within the
 * running kind); what runs comes back as the runtime snapshot. What is left
 * here is what only this window shows: the notices, their timers, and the
 * screen-recording preflight. See docs/architecture/lighting-transaction.md.
 */
export function useLightingModeOrchestrator({
  onRequireCalibration,
  reportHueSolidColorStatus,
}: LightingModeOrchestratorInput): LightingModeOrchestrator {
  const { snapshot, adopt } = useLightingRuntime();
  // Surfaces the targets whose stop failed, so the light still reads as lit instead of
  // silently lying about state. Banner auto-dismisses; user can retry by toggling.
  const { notice: stopFailedNotice, set: setStopFailedNotice } =
    useExpiringNotice<HueRuntimeTarget[]>(STOP_FAILED_NOTICE_MS);
  // Raised by a choice's reply, by the boot restore — whose own reply filters the display bucket out,
  // so a launch against an unplugged display must not toast — and by a launch that ended later, when
  // the window can still be in the tray: its time runs only while it is seen.
  // Permission is a condition, not an event: it clears when the permission
  // comes back or a start succeeds, never on a timer.
  const { notice: startFailedNotice, set: setStartFailedNotice } = useExpiringNotice<CaptureFailureNotice>(
    START_FAILED_NOTICE_MS,
    { expires: (notice) => !isPermissionNotice(notice), visibility: MAIN_WINDOW },
  );
  // The busy notice describes a wait still under way; the retry replaces or clears it.
  const { notice: hueLeftOutNotice, set: setHueLeftOutNotice } = useExpiringNotice<HueLeftOutReason>(
    HUE_LEFT_OUT_NOTICE_MS,
    { expires: (reason) => reason !== HUE_LEFT_OUT_REASON.BUSY },
  );
  const { notice: hueNotStartedNotice, set: setHueNotStartedNotice } =
    useExpiringNotice<HueLeftOutReason>(HUE_LEFT_OUT_NOTICE_MS);
  const { notice: usbLeftOutNotice, set: setUsbLeftOutNotice } = useExpiringNotice<true>(HUE_LEFT_OUT_NOTICE_MS);
  const { notice: usbHeldOutNotice, set: setUsbHeldOutNotice } = useExpiringNotice<StripLossReason>(
    (reason) => (reason === USB_HELD_OUT_REASON.PORT_REFUSED ? USB_REFUSED_NOTICE_MS : USB_UNPLUGGED_NOTICE_MS),
  );
  // Raised at launch, when the window can still be in the tray: its time runs only while it is seen.
  const { notice: stripOffNotice, set: setStripOffNotice } = useExpiringNotice<true>(STRIP_OFF_NOTICE_MS, {
    visibility: MAIN_WINDOW,
  });
  const [wledLengthMismatchNotice, setWledLengthMismatchNotice] = useState<{
    panelLeds: number;
    frameLeds: number;
  } | null>(null);
  const { notice: bootHueRetryNotice, set: setBootHueRetryNotice } = useExpiringNotice<BootHueRetryState>(
    BOOT_HUE_RETRY_GAVE_UP_NOTICE_MS,
    { expires: (state) => state === BOOT_HUE_RETRY_STATE.GAVE_UP },
  );
  const [pendingChoices, setPendingChoices] = useState(0);
  // The kind the newest choice asked for, while it is in flight: a nudge of
  // that kind is a retune the transaction applies when it lands, not a new choice.
  const requestedKindRef = useRef<LightingModeConfig["kind"] | null>(null);
  const choiceSeqRef = useRef(0);

  // The snapshot says what runs; Off carries no payload. Each mode's last
  // settings seen are kept so the controls show them while Off.
  const rememberedRef = useRef<{
    solid?: SolidColorPayload;
    ambilight?: AmbilightPayload;
    effect?: EffectPayload;
  }>({});
  const running = snapshot?.mode ?? OFF;
  // One brightness for every mode: a remembered payload shows the user's, not the one it ran at. Only
  // what runs can be at another, a scene's own level.
  const yours = snapshot?.brightness;
  const runsAt = running.level ?? yours;
  const forApp = snapshot?.forApp ?? false;
  const lightingMode = useMemo<LightingModeConfig>(() => {
    // An app's look goes with its run: the mode turned on again has the user's own.
    if (!forApp) {
      if (running.solid) rememberedRef.current.solid = running.solid;
      if (running.ambilight) rememberedRef.current.ambilight = running.ambilight;
      if (running.effect) rememberedRef.current.effect = running.effect;
    }
    const shown = <T extends { brightness: number }>(kind: LightingModeConfig["kind"], payload: T | null | undefined) => {
      const brightness = kind === running.kind ? runsAt : yours;
      return payload && brightness !== undefined ? { ...payload, brightness } : (payload ?? undefined);
    };
    return {
      ...running,
      solid: shown("solid", running.solid ?? rememberedRef.current.solid),
      ambilight: shown("ambilight", running.ambilight ?? rememberedRef.current.ambilight),
      effect: shown("effect", running.effect ?? rememberedRef.current.effect),
    };
  }, [running, yours, runsAt, forApp]);
  const lightingModeRef = useRef(lightingMode);
  lightingModeRef.current = lightingMode;

  const selectedOutputTargets = useMemo(() => snapshot?.selectedTargets ?? [], [snapshot?.selectedTargets]);
  const activeOutputTargets = useMemo(() => snapshot?.activeTargets ?? [], [snapshot?.activeTargets]);
  const missingOutputTargets = useMemo(() => snapshot?.missingTargets ?? [], [snapshot?.missingTargets]);

  const hueHeldOutReason = snapshot?.hueHeldOutReason ?? null;
  const bootHueRetry = snapshot?.bootHueRetry ?? null;

  const retunes = useMemo(() => createRetuneCoalescer((tuning) => retuneLighting(tuning)), []);
  useEffect(() => {
    retunes.observe(tuningOf(lightingMode));
  }, [retunes, lightingMode]);

  // The notice follows the held-out reason: raised when it appears or
  // changes, taken down when Hue joins or a choice answers it afresh.
  useEffect(() => {
    setHueLeftOutNotice(hueHeldOutReason);
  }, [hueHeldOutReason, setHueLeftOutNotice]);

  // The first snapshot is the baseline: an unplug this window was not open for is not news. A port
  // refused at launch is, and a strip that came back dark: Rust can have met either before the window
  // was there to hear.
  const usbHeldOutReason = snapshot === null ? undefined : snapshot.usbHeldOutReason;
  const usbHeldOutSeenRef = useRef(false);
  useEffect(() => {
    if (usbHeldOutReason === undefined) return;
    const deselected = usbHeldOutReason === USB_HELD_OUT_REASON.DESELECTED;
    setStripOffNotice(deselected ? true : null);
    if (deselected) setUsbHeldOutNotice(null);
    else if (usbHeldOutSeenRef.current || usbHeldOutReason === USB_HELD_OUT_REASON.PORT_REFUSED) {
      setUsbHeldOutNotice(usbHeldOutReason);
    }
    usbHeldOutSeenRef.current = true;
  }, [usbHeldOutReason, setUsbHeldOutNotice, setStripOffNotice]);

  useEffect(() => {
    setBootHueRetryNotice(bootHueRetry);
  }, [bootHueRetry, setBootHueRetryNotice]);

  const clearCapturePermissionNotice = useCallback(
    () => setStartFailedNotice(withoutPermissionNotice),
    [setStartFailedNotice],
  );

  /**
   * Everything a choice's answer can ask of this window. `remote` is a choice
   * the tray made: it raises the same notices, but never moves
   * this window to LED Setup — the calibration notice already stands on Lights
   * for as long as the layout is missing.
   */
  const readAnswer = useCallback(
    (
      result: ChoiceAnswer,
      runningKind: LightingModeConfig["kind"],
      options: { probeNotice?: CaptureFailureNotice | null; boot?: boolean; remote?: boolean } = {},
    ) => {
      if (needsCalibration(result)) {
        if (!options.remote) onRequireCalibration();
        return;
      }
      if (result.outcome.stopFailed.length > 0) setStopFailedNotice(result.outcome.stopFailed);
      // The launch restore answers no press: one the tray could not answer before this window was there
      // is told just ahead of it, and stays.
      const answersThePress = isOutputsApplied(result) && !options.boot;
      // Each reply answers both afresh: a later choice that ran says nothing is missing.
      if (result.outcome.hueNotStarted !== null || answersThePress) {
        setHueNotStartedNotice(result.outcome.hueNotStarted);
      }
      if (usbLeftOut(result) || answersThePress) setUsbLeftOutNotice(usbLeftOut(result) || null);
      // Only an apply knows it: one that ran says afresh, a reply with no apply leaves it.
      if (result.outcome.applyStatus !== null) {
        const advisory = result.outcome.wledAdvisory;
        // The notice's identity is its occurrence: the same mismatch again keeps it, so a × holds.
        setWledLengthMismatchNotice((current) =>
          advisory === null
            ? null
            : current?.panelLeds === advisory.sinkLedCount && current.frameLeds === advisory.frameLedCount
              ? current
              : { panelLeds: advisory.sinkLedCount, frameLeds: advisory.frameLedCount },
        );
      }

      const apply = result.outcome.applyStatus;
      if (apply?.code === LIGHTING_MODE_STATUS.SOLID_MODE_HUE_OUTPUT_SKIPPED && apply.details) {
        reportHueSolidColorStatus(apply.details);
      } else if (apply?.code === LIGHTING_MODE_STATUS.SOLID_MODE_APPLIED) {
        reportHueSolidColorStatus(HUE_SOLID_COLOR_STATUS.APPLIED);
      }

      const failure = startFailureNotice(result);
      if (failure) {
        if (!(options.boot && failure.bucket === CAPTURE_FAILURE_BUCKET.DISPLAY)) {
          setStartFailedNotice(pickStartFailureNotice(options.probeNotice ?? null, failure));
        }
        return;
      }
      // A start went through, so no failed one holds any more — the permission notice the advisory
      // probe raised for this very start included.
      if (answersThePress && runningKind !== LIGHTING_MODE_KIND.OFF) {
        setStartFailedNotice(null);
      }
    },
    [
      onRequireCalibration,
      reportHueSolidColorStatus,
      setStopFailedNotice,
      setStartFailedNotice,
      setHueNotStartedNotice,
      setUsbLeftOutNotice,
    ],
  );

  const readReply = useCallback(
    (result: ApplyOutputsResult, options: { probeNotice?: CaptureFailureNotice | null; boot?: boolean } = {}) => {
      adopt(result.snapshot);
      readAnswer(result, result.snapshot.mode.kind, options);
    },
    [adopt, readAnswer],
  );

  // A choice made elsewhere, in the tray, reaches this window only
  // as the snapshot's `lastOutcome`. Its own choices it reads from the reply.
  // The first snapshot is the baseline: an answer this window was not open
  // for is not news, and `requestId` only grows, so none is raised twice.
  const handledOutcomeRef = useRef<number | null>(null);
  useEffect(() => {
    if (snapshot === null) return;
    const outcome = snapshot.lastOutcome;
    const handled = handledOutcomeRef.current;
    if (handled === null) {
      handledOutcomeRef.current = outcome?.requestId ?? 0;
      return;
    }
    if (outcome === null || outcome.requestId <= handled) return;
    handledOutcomeRef.current = outcome.requestId;
    if (outcome.origin === LIGHTING_ORIGIN.USER) return;
    // Of a launch only an ending long after its own reply comes this way, so `boot` is not said: what
    // that keeps quiet, a display that is not there yet, is then why the lights are off.
    readAnswer(outcome, snapshot.mode.kind, { remote: true });
  }, [snapshot, readAnswer]);

  const send = useCallback(
    async (
      request: ApplyOutputsRequest,
      options: { probeNotice?: CaptureFailureNotice | null; boot?: boolean } = {},
    ): Promise<ApplyOutputsResult | null> => {
      try {
        const result = await applyOutputs(request);
        readReply(result, options);
        return result;
      } catch (error) {
        console.error(`[LumaSync] apply_outputs (${request.origin}) failed:`, error);
        return null;
      }
    },
    [readReply],
  );

  const handleLightingModeChange = useCallback(
    async (next: LightingModeConfig, scene?: ScenePlay) => {
      const currentKind = requestedKindRef.current ?? lightingModeRef.current.kind;
      // A nudge within the running kind never waits for a transition, and a
      // drag commits many of them: they go through the coalescer as retunes.
      // Over a test picture the snapshot still names the mode, which does not run, or not for long: any
      // press is a choice then, and ends the picture.
      if (!pictureTakesLights() && next.kind === currentKind && next.kind !== LIGHTING_MODE_KIND.OFF) {
        const tuning = tuningOf(next);
        if (tuning) {
          retunes.push(scene ? { ...tuning, scene } : tuning);
          return;
        }
        // The mode pressed again: nothing to do while it runs, and how the user restarts one whose
        // capture or worker died. Rust decides whether it did.
        if (!lightsStalled(readRuntimeHealth())) return;
      }

      retunes.reset();
      const seq = ++choiceSeqRef.current;
      requestedKindRef.current = next.kind;
      setPendingChoices((n) => n + 1);
      try {
        let probeNotice: CaptureFailureNotice | null = null;
        // Advisory probe, never a gate: the OS prompt only appears from the
        // Rust start path below, so short-circuiting here would leave a
        // first-run user unable to ever grant the permission.
        if (next.kind === LIGHTING_MODE_KIND.AMBILIGHT) {
          try {
            const permission = await getScreenCapturePermission();
            // Off is taken while a choice is in flight. Sent after it, this one would undo it.
            if (choiceSeqRef.current !== seq) return;
            if (isScreenCaptureBlocked(permission.code)) {
              probeNotice = describeCaptureFailure(AMBILIGHT_CAPTURE_REASON.PERMISSION_DENIED);
              setStartFailedNotice(probeNotice);
            }
          } catch (error) {
            console.error("[LumaSync] screen-recording preflight failed:", error);
            if (choiceSeqRef.current !== seq) return;
          }
        }
        await send(
          { mode: choiceOf(next), origin: LIGHTING_ORIGIN.USER, ...(scene ? { scene } : {}) },
          { probeNotice },
        );
      } finally {
        if (choiceSeqRef.current === seq) requestedKindRef.current = null;
        setPendingChoices((n) => n - 1);
      }
    },
    [retunes, send, setStartFailedNotice],
  );

  const changeTargets = useCallback(
    async (targets: HueRuntimeTarget[], origin: LightingOrigin) =>
      send({ targets: normalizeOutputTargets(targets), origin }),
    [send],
  );

  const handleOutputTargetsChange = useCallback(
    async (targets: HueRuntimeTarget[]) => {
      await changeTargets(targets, LIGHTING_ORIGIN.USER);
    },
    [changeTargets],
  );

  // The Devices card's Stop retrying and Retry stop. A second press while the
  // first is in flight joins it.
  const hueReleaseRef = useRef<Promise<void> | null>(null);
  const stopHueOutput = useCallback(
    (triggerSource: HueRuntimeTriggerSource) => {
      if (hueReleaseRef.current !== null) return hueReleaseRef.current;
      const release = (async () => {
        try {
          readReply(await releaseHueOutput(triggerSource));
        } catch (error) {
          console.error("[LumaSync] Hue stop from the Devices card failed:", error);
        } finally {
          hueReleaseRef.current = null;
        }
      })();
      hueReleaseRef.current = release;
      return release;
    },
    [readReply],
  );

  // As for the stop: a second press while the first is in flight joins it.
  const hueRestartRef = useRef<Promise<LightingOutputsStatusCode | null> | null>(null);
  const restartHueOutput = useCallback(() => {
    if (hueRestartRef.current !== null) return hueRestartRef.current;
    const restart = (async () => {
      try {
        const result = await requestHueRestart();
        readReply(result);
        return result.status.code;
      } catch (error) {
        console.error("[LumaSync] Hue restart from the Devices page failed:", error);
        return null;
      } finally {
        hueRestartRef.current = null;
      }
    })();
    hueRestartRef.current = restart;
    return restart;
  }, [readReply]);

  const restoreAtBoot = useCallback(
    async (saved: BootLightingInput) => {
      // Off carries no payload in the snapshot; the saved mode has both.
      if (saved.lightingMode?.solid) rememberedRef.current.solid = saved.lightingMode.solid;
      if (saved.lightingMode?.ambilight) rememberedRef.current.ambilight = saved.lightingMode.ambilight;
      if (saved.lightingMode?.effect) rememberedRef.current.effect = saved.lightingMode.effect;
      await send({ origin: LIGHTING_ORIGIN.BOOT }, { boot: true });
    },
    [send],
  );

  return {
    lightingMode,
    selectedOutputTargets,
    activeOutputTargets,
    missingOutputTargets,
    // This window's own choices only. The snapshot's phase also moves for a
    // settings refresh, and disabling the sliders for one would drop a drag.
    isModeTransitioning: pendingChoices > 0,
    isChanging: snapshot !== null && snapshot.phase !== LIGHTING_RUNTIME_PHASE.IDLE,
    stopFailedNotice,
    startFailedNotice,
    clearCapturePermissionNotice,
    hueLeftOutNotice,
    hueNotStartedNotice,
    usbLeftOutNotice: usbLeftOutNotice !== null,
    usbHeldOutNotice,
    stripOffNotice: stripOffNotice !== null,
    wledLengthMismatchNotice,
    hueHeldOutReason,
    forApp,
    endedTestRun: snapshot?.endedTestRun ?? 0,
    bootHueRetryNotice,
    lastOutcome: snapshot === null ? undefined : snapshot.lastOutcome,
    handleLightingModeChange,
    handleOutputTargetsChange,
    stopHueOutput,
    restartHueOutput,
    restoreAtBoot,
  };
}

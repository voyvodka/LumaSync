import type { TFunction } from "i18next";
import { vi, type Mock } from "vitest";

import { SECTION_IDS } from "@/shared/contracts/shell";

import type { ShellNoticeHandlers, ShellNoticeInput } from "../buildShellNotices";

/** Returns the key, with any interpolation values appended so a test can tell them apart. */
export const keyT = ((key: string, options?: Record<string, unknown>) => {
  if (!options) return key;
  const values = Object.entries(options)
    .filter(([name]) => name !== "defaultValue")
    .map(([name, value]) => `${name}=${String(value)}`);
  return values.length > 0 ? `${key}[${values.join(",")}]` : key;
}) as unknown as TFunction;

/** Nothing to say: every source quiet, outputs ready, onboarding done. */
export const QUIET_INPUT: ShellNoticeInput = {
  uiMode: "compact",
  activeSection: SECTION_IDS.LIGHTS,
  ledSetupOpen: false,
  availability: "ready",
  outputCheckingDue: true,
  hueProbeGaveUp: false,
  hueProbeChecking: false,
  calibrationRequired: false,
  startFailure: null,
  captureStalled: null,
  missingDisplay: null,
  pictureBlack: false,
  outputFailing: null,
  workerStopped: false,
  wledLengthMismatch: null,
  stopFailedTargets: null,
  previewOpenFailure: null,
  hueLeftOut: null,
  hueReady: false,
  hueNotStarted: null,
  usbLeftOut: false,
  hueBootRetry: null,
  usbHeldOut: null,
  hueSelected: true,
  stripOff: null,
  switchedOff: null,
  switchNotSaved: false,
  noLightOn: false,
  hueColorNotice: null,
  lights: [],
  lightFaultsDue: false,
  lightsOff: true,
  missingHueArea: null,
  onboardingStep: null,
  onboardingPending: false,
  ambilightReady: true,
  modeTransitioning: false,
  ledSetupNext: null,
  localTargetConfigured: true,
  localTransport: "serial",
  settingsWriteFailing: false,
  updateCheckFailed: null,
  updateChecking: false,
};

export function makeHandlers(): { [K in keyof Required<ShellNoticeHandlers>]: Mock } {
  return {
    openCaptureSettings: vi.fn(),
    restartLighting: vi.fn<ShellNoticeHandlers["restartLighting"]>(),
    useDisplay: vi.fn<ShellNoticeHandlers["useDisplay"]>(),
    openDevices: vi.fn(),
    openLight: vi.fn<ShellNoticeHandlers["openLight"]>(),
    openLedSetup: vi.fn(),
    openLights: vi.fn(),
    retryHueProbe: vi.fn(),
    retryHueStop: vi.fn(),
    completeOnboarding: vi.fn(),
    turnOnAmbilight: vi.fn<ShellNoticeHandlers["turnOnAmbilight"]>(),
    retryUpdateCheck: vi.fn(),
    turnOnLight: vi.fn<ShellNoticeHandlers["turnOnLight"]>(),
    hideStripOffNotice: vi.fn<ShellNoticeHandlers["hideStripOffNotice"]>(),
  };
}

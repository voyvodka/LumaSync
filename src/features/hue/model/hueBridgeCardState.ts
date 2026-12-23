import type { TranslationKey } from "@/features/i18n/catalogue";
import {
  HUE_RUNTIME_STATES,
  HUE_RUNTIME_STATUS,
  HUE_STATUS,
  type HueCredentialStatus,
} from "@/shared/contracts/hue";
import { HUE_LEFT_OUT_REASON, type HueLeftOutReason } from "@/shared/contracts/lighting";
import {
  HUE_PAIRING_PENDING_LINK_BUTTON,
  type HueOnboardingStatus,
  type HueRuntimeStatusView,
} from "./onboardingStatusCodes";

const PAIRING_ERROR_DESCRIPTIONS: Partial<Record<string, TranslationKey>> = {
  [HUE_STATUS.PAIRING_DEVICETYPE_INVALID]: "hue:pairing.errors.DEVICETYPE_INVALID.description",
  [HUE_STATUS.PAIRING_BRIDGE_BUSY]: "hue:pairing.errors.BRIDGE_BUSY.description",
  [HUE_STATUS.PAIRING_RATE_LIMITED]: "hue:pairing.errors.RATE_LIMITED.description",
  [HUE_STATUS.BRIDGE_IDENTITY_MISMATCH]: "hue:pairing.errors.BRIDGE_IDENTITY_MISMATCH.description",
};

/** The specific explanation for a pairing refusal the bridge named, if any. */
export function huePairingErrorDescriptionKey(code: string | null | undefined): TranslationKey | null {
  if (!code || !Object.prototype.hasOwnProperty.call(PAIRING_ERROR_DESCRIPTIONS, code)) return null;
  return PAIRING_ERROR_DESCRIPTIONS[code] ?? null;
}

/** The Failed codes the runtime produces (`commands/hue/retry.rs`, `reconnect.rs`). */
const STREAM_FAILURE_REASONS: Partial<Record<string, TranslationKey>> = {
  [HUE_RUNTIME_STATUS.TRANSIENT_RETRY_EXHAUSTED]: "hue:runtime.codes.TRANSIENT_RETRY_EXHAUSTED",
  [HUE_RUNTIME_STATUS.AREA_TAKEN_OVER]: "hue:runtime.codes.HUE_AREA_TAKEN_OVER",
  [HUE_RUNTIME_STATUS.STREAM_START_ABORTED]: "hue:runtime.codes.HUE_STREAM_START_ABORTED",
  [HUE_RUNTIME_STATUS.AUTH_INVALID_CREDENTIALS]: "hue:runtime.codes.AUTH_INVALID_CREDENTIALS",
};

/** Why a backend-reported `Failed` stream stopped; a code without its own text
 * gets the generic line rather than a raw code. */
export function hueStreamFailureReasonKey(code: string | null | undefined): TranslationKey {
  if (code && Object.prototype.hasOwnProperty.call(STREAM_FAILURE_REASONS, code)) {
    return STREAM_FAILURE_REASONS[code] ?? "hue:runtime.failed.body";
  }
  return "hue:runtime.failed.body";
}

const LEFT_OUT_REASONS = {
  [HUE_LEFT_OUT_REASON.UNREACHABLE]: "hue:runtime.leftOut.unreachable",
  [HUE_LEFT_OUT_REASON.AUTH]: "hue:runtime.leftOut.auth",
  [HUE_LEFT_OUT_REASON.CONFIG]: "hue:runtime.leftOut.config",
  [HUE_LEFT_OUT_REASON.BUSY_GAVE_UP]: "hue:runtime.leftOut.inUse",
  [HUE_LEFT_OUT_REASON.IN_USE]: "hue:runtime.leftOut.inUse",
  [HUE_LEFT_OUT_REASON.NO_LIGHTS]: "hue:runtime.leftOut.noLights",
} as const satisfies Partial<Record<HueLeftOutReason, TranslationKey>>;

/** Why the running mode goes on without Hue; `null` while it does not, or while the launch's own
 *  wait for a held area is still to bring Hue back. */
export function hueLeftOutReasonKey(reason: HueLeftOutReason | null): TranslationKey | null {
  return reason === null || reason === HUE_LEFT_OUT_REASON.BUSY ? null : LEFT_OUT_REASONS[reason];
}

export type HueBridgeCardState =
  | "leftOut"
  | "stopPartial"
  | "gateBlocked"
  | "gateCleared"
  | "streaming"
  | "reconnecting"
  | "streamFailed"
  | "offline"
  | "pairingLinkButton"
  | "pairingTimedOut"
  | "pairingDeferred"
  | "pairingFailed"
  | "authError"
  | "pairing"
  | "unpaired"
  | "checkingCredentials"
  | "areaSelect"
  | "areaBusy"
  | "statusUnknown"
  | "stale"
  | "idle";

export interface HueBridgeCardStateInput {
  selectedBridgeId: string | null;
  runtimeStatus: HueRuntimeStatusView | null;
  /** The latest runtime-status read rejected, so `runtimeStatus` is stale. */
  runtimeStatusUnavailable: boolean;
  hueStatus: HueOnboardingStatus | null;
  credentialState: HueCredentialStatus;
  /** A key is saved or was just issued. Without one nothing can have expired. */
  hasCredentials: boolean;
  bridgeUnreachable: boolean;
  isPairing: boolean;
  selectedAreaId: string | null;
  isReadinessStale: boolean;
  /** A readiness check passed within the stale window. */
  readinessPassed: boolean;
  /** The last readiness check found another session streaming to the area. */
  areaHeldByAnotherApp: boolean;
  /** Why the running mode goes on without Hue. */
  leftOutReason: HueLeftOutReason | null;
}

/** Codes a pairing request answers with, which describe the pairing — not a key. */
function isPairingAnswer(code: string | undefined): boolean {
  return code !== undefined
    && (code.startsWith("HUE_PAIRING_") || code === HUE_STATUS.BRIDGE_IDENTITY_MISMATCH || code === HUE_STATUS.IP_INVALID);
}

export function deriveHueBridgeCardState({
  selectedBridgeId,
  runtimeStatus: lastRuntimeStatus,
  runtimeStatusUnavailable,
  hueStatus,
  credentialState,
  hasCredentials,
  bridgeUnreachable,
  isPairing,
  selectedAreaId,
  isReadinessStale,
  readinessPassed,
  areaHeldByAnotherApp,
  leftOutReason,
}: HueBridgeCardStateInput): HueBridgeCardState | null {
  if (!selectedBridgeId) return null;

  // A rejected status read says nothing about the runtime: neither the last
  // status nor "Ready" may speak for it until a read lands again.
  const runtimeStatus = runtimeStatusUnavailable ? null : lastRuntimeStatus;
  if (runtimeStatus?.code === "HUE_STOP_TIMEOUT_PARTIAL") return "stopPartial";
  // A start the gate refused because the bridge never answered is the bridge
  // being offline; the checklist offered nothing to do about that.
  if (runtimeStatus?.code === "CONFIG_NOT_READY_GATE_BLOCKED") {
    if (bridgeUnreachable) return "offline";
    if (areaHeldByAnotherApp) return "areaBusy";
    // The refusal stays the last status until the next start or stop: a check
    // that passes since is the way back, so the card offers the start. After a
    // launch resume that lapsed lighting is Off, and there the offer is
    // disabled and points at Lights, whose modes start Hue too.
    return readinessPassed ? "gateCleared" : "gateBlocked";
  }
  if (runtimeStatus?.state === "Running") return "streaming";
  const failed = runtimeStatus?.state === HUE_RUNTIME_STATES.FAILED;
  // TRANSIENT_RETRY_EXHAUSTED is a Failed code: the retries are over, so it
  // must not read as a reconnect still in progress.
  if (runtimeStatus?.state === "Reconnecting" || (!failed && runtimeStatus?.code?.startsWith("TRANSIENT_"))) {
    return "reconnecting";
  }
  if (bridgeUnreachable) return "offline";
  if (credentialState === "needs_repair" && !isPairing) {
    // A rejected link button is a pairing step the user can still complete —
    // never surface it as "credentials expired" (#167). Outside a pairing run
    // it only survives once the polling window has run out (#337).
    if (hueStatus?.code === "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED") return "pairingTimedOut";
    // Busy and rate-limited are the bridge asking us to wait, not a rejected
    // credential — same rule as the link button above.
    if (hueStatus?.code === "HUE_PAIRING_BRIDGE_BUSY" || hueStatus?.code === "HUE_PAIRING_RATE_LIMITED") {
      return "pairingDeferred";
    }
    // A refused bridge certificate is not an expired key: say what happened,
    // with pairing again as the way back.
    if (
      hueStatus?.code === "HUE_PAIRING_FAILED"
      || hueStatus?.code === "HUE_PAIRING_DEVICETYPE_INVALID"
      || hueStatus?.code === HUE_STATUS.BRIDGE_IDENTITY_MISMATCH
    ) {
      return "pairingFailed";
    }
    if (hasCredentials) return "authError";
    return isPairingAnswer(hueStatus?.code) ? "pairingFailed" : "unpaired";
  }
  if (isPairing) {
    // Minted by useHueOnboardingCore between polls; Rust never sends it.
    return hueStatus?.code === HUE_PAIRING_PENDING_LINK_BUTTON ? "pairingLinkButton" : "pairing";
  }
  if (credentialState === "valid") {
    if (!selectedAreaId) return "areaSelect";
    if (runtimeStatusUnavailable) return "statusUnknown";
    // Terminal until the next start or stop; falling through here is what
    // showed a stream that had just died as a Ready bridge.
    if (failed) return "streamFailed";
    if (areaHeldByAnotherApp) return "areaBusy";
    if (isReadinessStale) return "stale";
    // A start refused beside the strip ends in a stop that puts the lights
    // back, so the runtime's own status no longer says anything went wrong.
    if (hueLeftOutReasonKey(leftOutReason) !== null) return "leftOut";
    return "idle";
  }
  // A saved key the bridge has not answered about yet.
  return hasCredentials ? "checkingCredentials" : "unpaired";
}

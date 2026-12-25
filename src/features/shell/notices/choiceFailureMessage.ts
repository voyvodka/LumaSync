import type { TFunction } from "i18next";

import type { LocalSink } from "@/features/device/localSink";

import {
  isOutputsApplied,
  needsCalibration,
  startFailureNotice,
  usbLeftOut,
  type ChoiceAnswer,
} from "@/features/mode/state/modeApplyOutcome";
import { LIGHTING_OUTPUTS_STATUS } from "@/shared/contracts/lightingRuntime";

import {
  HUE_LEFT_OUT_MESSAGE,
  HUE_NOT_STARTED_MESSAGE,
  localOutputName,
  startFailureMessage,
} from "./buildShellNotices";

/** What kept a light from starting, or from starting whole; `null` where the answer names nothing. */
export function choiceFailureReason(
  answer: ChoiceAnswer,
  t: TFunction,
  localTransport: LocalSink["transport"] | null,
): string | null {
  if (answer.status.code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_NO_LIGHTS) return t("shell:notices.messages.noLightOn");
  if (needsCalibration(answer)) return t("shell:notices.messages.calibrationRequired");
  const failure = startFailureNotice(answer);
  if (failure) return startFailureMessage(failure, t);
  const { outcome } = answer;
  if (outcome.hueNotStarted) return t(HUE_NOT_STARTED_MESSAGE[outcome.hueNotStarted]);
  if (usbLeftOut(answer)) return t("shell:notices.messages.usbLeftOut");
  if (outcome.hueLeftOut) {
    return t(HUE_LEFT_OUT_MESSAGE[outcome.hueLeftOut], { output: localOutputName(localTransport, t) });
  }
  return null;
}

/**
 * One sentence for a lighting choice that fell short, in the shell notices'
 * own copy, for a surface with room for one line: the popup's callout and the
 * OS notification a tray choice raises while the window is hidden. `null` for
 * a choice that ran on everything it named, and for one that was overtaken or
 * cut short by a quit, which nobody needs telling about.
 */
export function choiceFailureMessage(
  answer: ChoiceAnswer,
  t: TFunction,
  localTransport: LocalSink["transport"] | null,
): string | null {
  const code = answer.status.code;
  if (code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_SUPERSEDED || code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_SHUTTING_DOWN) {
    return null;
  }
  const reason = choiceFailureReason(answer, t, localTransport);
  if (reason !== null) return reason;
  if (isOutputsApplied(answer)) return null;
  return code === LIGHTING_OUTPUTS_STATUS.OUTPUTS_START_FAILED
    ? t("shell:notices.messages.choiceStartFailed")
    : t("shell:notices.messages.choiceRefused");
}

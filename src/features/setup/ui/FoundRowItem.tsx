import { useId, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { wledStatusKey } from "@/features/device/model/wledStatus";
import type { AddProblem } from "@/features/device/state/addLight";
import { useHeldValue } from "@/shared/lib/useHeldFlag";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";

import styles from "./AddLight.module.css";
import { RowQuestion, type Question } from "./RowQuestion";

interface FoundRowItemProps {
  rowKey: string;
  mark: ReactNode;
  name: string;
  place: string;
  /** What the button does: `light` a device, `connect` a bridge, `give` a device to a light that is there, `try` a
   *  board nobody knows. */
  does: "light" | "connect" | "give" | "try";
  /** The one row that is the next thing to do. */
  isNext: boolean;
  isBusy: boolean;
  /** `false` where nothing can be lit: the line says why. */
  hasButton?: boolean;
  /** Another row is at work, or this one cannot be taken now. */
  isBlocked: boolean;
  problem: AddProblem | null;
  /** Asked before the press takes effect. */
  question: Question | null;
  onPress: () => void;
}

const LABEL = { light: "setup:light", connect: "setup:connect", give: "device:strip.action.connect", try: "setup:unknown.try" } as const;
const NAMED = { light: "setup:lightNamed", connect: "setup:connectNamed", give: "setup:connectNamed", try: "setup:unknown.tryNamed" } as const;

/** One found light, or a Hue room: what it is, where it is, and its one button. */
export function FoundRowItem({ rowKey, mark, name, place, does, isNext, isBusy, hasButton = true, isBlocked, problem, question, onPress }: FoundRowItemProps) {
  const { t } = useTranslation();
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [asking, setAsking] = useState(false);
  // What went wrong stays through the next try rather than going and coming back.
  const shown = useHeldValue(problem, isBusy);
  const why = shown === null ? null : t(wledStatusKey(shown.code) ?? shown.message);
  const placeId = useId();
  const isOff = isBusy || isBlocked;
  const press = () => {
    if (isOff) return;
    if (question === null) onPress();
    else setAsking((was) => !was);
  };
  return (
    <li className={styles.row} data-testid="found-row" data-row={rowKey}>
      <span className={styles.mark}>{mark}</span>
      <span className={styles.text}>
        <span className={styles.name}>
          {name}
          {shown === null ? null : (
            <InfoTip label={t("device:strip.codeTip")}>
              {why}
              <span className={styles.code} data-selectable>
                {t("device:strip.codeLabel")} <code>{shown.code}</code>
              </span>
            </InfoTip>
          )}
        </span>
        <span id={placeId} className={styles.place} data-tone={shown === null ? undefined : "fault"}>
          {shown === null ? place : t(shown.word)}
        </span>
      </span>
      {hasButton ? (
        <RowButton
          ref={buttonRef}
          primary={isNext}
          // Not `disabled`, which would let go of the focus the press brought here.
          aria-disabled={isOff || undefined}
          aria-describedby={placeId}
          aria-busy={isBusy || undefined}
          aria-haspopup={question === null ? undefined : "dialog"}
          aria-expanded={question === null ? undefined : asking}
          aria-label={shown === null ? t(NAMED[does], { name }) : t("setup:againNamed", { name })}
          onClick={press}
          data-testid="found-press"
        >
          <StateSwap
            fit
            state={isBusy ? "busy" : shown === null ? "idle" : "again"}
            faces={{ idle: t(LABEL[does]), busy: t("setup:opening"), again: t("device:strip.action.retry") }}
          />
        </RowButton>
      ) : null}
      {question === null ? null : (
        <RowQuestion open={asking} question={question} anchorRef={buttonRef} onClose={() => setAsking(false)} />
      )}
    </li>
  );
}

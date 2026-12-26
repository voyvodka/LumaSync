import { useEffect, useId, useRef, type RefObject } from "react";

import { Popover } from "@/shared/ui/Popover/Popover";
import { focusAnchor } from "@/shared/ui/Popover/focusAnchor";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import styles from "./AddLight.module.css";

export interface Question {
  text: string;
  /** One more line, where the question alone does not say why. */
  why?: string;
  /** The last one is the likely answer. */
  answers: readonly { label: string; testId: string; onAnswer: () => void }[];
}

/** What a press has to be asked first, beside the button. Esc or a press elsewhere answers nothing. */
export function RowQuestion({ open, question, anchorRef, onClose }: {
  open: boolean;
  question: Question;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const likely = useRef<HTMLButtonElement | null>(null);
  const textId = useId();
  useEffect(() => {
    if (open) likely.current?.focus();
  }, [open]);
  const last = question.answers.length - 1;
  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="below" width={300} label={question.text} role="dialog" describedBy={textId}>
      <div className={styles.question} data-testid="found-question">
        <p className={styles.asked}>{question.text}</p>
        <p id={textId} className={styles.askedWhy}>
          {question.why}
        </p>
        <div className={styles.answers}>
          {question.answers.map(({ label, testId, onAnswer }, at) => (
            <RowButton
              key={testId}
              ref={at === last ? likely : undefined}
              primary={at === last}
              data-testid={testId}
              onClick={() => {
                focusAnchor(anchorRef.current);
                onClose();
                onAnswer();
              }}
            >
              {label}
            </RowButton>
          ))}
        </div>
      </div>
    </Popover>
  );
}

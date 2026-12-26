import { useEffect, useId, useRef, useState, type RefObject } from "react";

import { Popover } from "@/shared/ui/Popover/Popover";
import { focusAnchor } from "@/shared/ui/Popover/focusAnchor";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";

import styles from "./AddLight.module.css";

export interface Question {
  text: string;
  /** One more line, where the question alone does not say why. */
  why?: string;
  /** The last one is the likely answer. */
  answers: readonly Answer[];
}

interface Answer {
  label: string;
  testId: string;
  onAnswer: () => void;
  /** Asked before this answer takes effect. */
  next?: Question | null;
}

/** What a press has to be asked first, beside the button. Esc or a press elsewhere answers nothing. */
export function RowQuestion({ open, question: first, anchorRef, onClose }: {
  open: boolean;
  question: Question;
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const likely = useRef<HTMLButtonElement | null>(null);
  const textId = useId();
  // The one the first answer led to. A closed question starts over.
  const [next, setNext] = useState<Question | null>(null);
  if (!open && next !== null) setNext(null);
  const question = next ?? first;
  const isNext = next !== null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the second question has a likely answer of its own
  useEffect(() => {
    if (open) likely.current?.focus();
  }, [open, isNext]);
  const last = question.answers.length - 1;
  return (
    <Popover open={open} onClose={onClose} anchorRef={anchorRef} side="below" width={300} label={question.text} role="dialog" describedBy={textId}>
      <div className={styles.question} data-testid="found-question">
        <p className={styles.asked}>{question.text}</p>
        <p id={textId} className={styles.askedWhy}>
          {question.why}
        </p>
        <div className={styles.answers}>
          {question.answers.map(({ label, testId, onAnswer, next: asks }, at) => (
            <RowButton
              key={testId}
              ref={at === last ? likely : undefined}
              primary={at === last}
              data-testid={testId}
              onClick={() => {
                if (asks) {
                  setNext(asks);
                  return;
                }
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

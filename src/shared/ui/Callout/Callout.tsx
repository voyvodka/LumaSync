import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";
import styles from "./Callout.module.css";

export type CalloutTone = "error" | "warning" | "info" | "ok";

const TONE_LABEL = {
  error: "common:callout.tone.error",
  warning: "common:callout.tone.warning",
  info: "common:callout.tone.info",
  ok: "common:callout.tone.ok",
} as const satisfies Record<CalloutTone, string>;

export interface CalloutAction {
  label: string;
  onClick: () => void;
  pending?: boolean;
  /** Said while it is pending; the link keeps the wider label's width. */
  pendingLabel?: string;
  testId?: string;
}

interface CalloutProps {
  tone: CalloutTone;
  /** One sentence. */
  children: ReactNode;
  action?: CalloutAction;
  /**
   * An error is an alert and anything else a polite status. Off inside a
   * container that is already the live region, so a list is not read twice.
   */
  announce?: boolean;
  className?: string;
  testId?: string;
}

/**
 * Inline feedback under the control it is about, in the notice strip's
 * vocabulary: a tone dot whose shape survives forced colours, one sentence,
 * and at most one text-link action. No card, no side bar.
 */
export function Callout({ tone, children, action, announce = true, className, testId }: CalloutProps) {
  const { t } = useTranslation();
  const role = announce ? (tone === "error" ? "alert" : "status") : undefined;
  return (
    <div className={cx(styles.callout, className)} data-tone={tone} role={role} data-testid={testId}>
      <span className={styles.dot} aria-hidden="true" />
      <p className={styles.message}>
        <span className="sr-only">{t(TONE_LABEL[tone])}: </span>
        {children}
      </p>
      {action && (
        <button
          type="button"
          className={styles.action}
          onClick={action.onClick}
          disabled={action.pending}
          aria-busy={action.pending || undefined}
          data-testid={action.testId}
        >
          {action.pendingLabel === undefined ? (
            action.label
          ) : (
            <StateSwap fit state={action.pending ? "busy" : "idle"} faces={{ idle: action.label, busy: action.pendingLabel }} />
          )}
        </button>
      )}
    </div>
  );
}

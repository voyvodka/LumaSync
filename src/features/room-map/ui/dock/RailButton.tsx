import type { MouseEvent, ReactNode, Ref } from "react";

import { cx } from "@/shared/lib/cx";

import styles from "./RailButton.module.css";

/** At the dock's left end, in either face: opens what lists the room's things. */
export function RailButton({
  ref,
  label,
  icon,
  open,
  controls,
  testId,
  onReach,
  onClick,
}: {
  ref: Ref<HTMLButtonElement>;
  label: string;
  icon: ReactNode;
  open: boolean;
  controls?: string;
  testId: string;
  /** Pointed at or focused, before any press. */
  onReach?: () => void;
  onClick: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      className={cx(styles.railButton, open && styles.railOpen)}
      aria-label={label}
      title={label}
      aria-expanded={open}
      aria-controls={controls}
      data-testid={testId}
      onPointerEnter={onReach}
      onFocus={onReach}
      onClick={onClick}
    >
      {icon}
      <span className={styles.railWord}>{label}</span>
    </button>
  );
}

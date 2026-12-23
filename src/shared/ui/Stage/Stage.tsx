import type { ReactNode } from "react";

import { cx } from "@/shared/lib/cx";
import styles from "./Stage.module.css";

/**
 * The stage's language: one quiet surface, no card inside it, groups set apart by space. A mode's
 * controls are `StageGrid` cells (two columns where there is room) and `StageRow`s (a name with its
 * control on the same line).
 */
export function Stage({
  children,
  className,
  testId,
  dense = false,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
  /** The compact window's stage: less edge, less gap. */
  dense?: boolean;
}) {
  return (
    <section
      className={cx(styles.stage, className)}
      data-testid={testId}
      data-dense={dense || undefined}
    >
      {children}
    </section>
  );
}

export function StageGrid({
  children,
  className,
  lead = false,
}: {
  children: ReactNode;
  className?: string;
  /** The first cell is a fixed-size control: it keeps its width and the second takes the rest. */
  lead?: boolean;
}) {
  return (
    <div className={cx(styles.grid, className)} data-lead={lead || undefined}>
      {children}
    </div>
  );
}

export function StageRow({
  label,
  info,
  value,
  children,
  className,
}: {
  label: ReactNode;
  /** An `InfoTip` beside the name, outside its clipped box so its hit area and ring stay whole. */
  info?: ReactNode;
  value?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={cx(styles.row, className)}>
      <span className={styles.rowLabel}>{label}</span>
      {info !== undefined && <span className={styles.rowInfo}>{info}</span>}
      {value !== undefined && <span className={styles.rowValue}>{value}</span>}
      {children !== undefined && <span className={styles.rowControl}>{children}</span>}
    </div>
  );
}

import type { ComponentPropsWithRef } from "react";

import { cx } from "@/shared/lib/cx";
import styles from "./ValueBox.module.css";

/** A value that opens what it is chosen from. `primary` is the page's one amber action. */
export function ValueBox({
  open,
  primary = false,
  className,
  children,
  ...rest
}: Omit<ComponentPropsWithRef<"button">, "type"> & { open: boolean; primary?: boolean }) {
  return (
    <button type="button" aria-expanded={open} className={cx(styles.box, primary && styles.primary, className)} {...rest}>
      {children}
      <svg aria-hidden viewBox="0 0 12 12" className={styles.chevron} data-open={open || undefined}>
        <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}

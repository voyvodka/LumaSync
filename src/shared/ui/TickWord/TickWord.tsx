import { useRef, type ReactNode } from "react";

import { cx } from "@/shared/lib/cx";
import styles from "./TickWord.module.css";

interface TickWordProps {
  /** What it says, as a name: a new one ticks in, the same one with a new number just updates. */
  id: string;
  children: ReactNode;
  className?: string;
}

/**
 * A word that states how something is, coming in with a small rise when it changes. The one it
 * opens on stays put: only a span mounted for a new word carries the flag.
 */
export function TickWord({ id, children, className }: TickWordProps) {
  const shown = useRef({ id, changed: false });
  if (shown.current.id !== id) shown.current = { id, changed: true };
  return (
    <span key={id} className={cx(styles.word, className)} data-changed={shown.current.changed || undefined}>
      {children}
    </span>
  );
}

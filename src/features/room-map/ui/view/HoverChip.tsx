import type { Ref } from "react";
import { useTranslation } from "react-i18next";

import styles from "./HoverChip.module.css";

interface HoverChipProps {
  name: string;
  lit: boolean;
  /** Without it, the name alone. */
  level?: number;
  /** How it is while it is not lit; "Off" without one. */
  word?: string | null;
  chipRef: Ref<HTMLDivElement>;
}

/** aria-hidden: the dock lists the same lights with their state. */
export function HoverChip({ name, lit, level, word = null, chipRef }: HoverChipProps) {
  const { t } = useTranslation();
  return (
    <div ref={chipRef} className={styles.chip} data-lit={lit ? "" : undefined} aria-hidden="true">
      <span className={styles.dot} />
      <span>{name}</span>
      {level !== undefined && (
        <span className={styles.state}>
          {lit ? t("roomMap:view.hover.on", { percent: Math.round(level * 100) }) : (word ?? t("roomMap:view.hover.off"))}
        </span>
      )}
    </div>
  );
}

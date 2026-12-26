import { useLayoutEffect, useRef } from "react";

import { cx } from "@/shared/lib/cx";
import { Segmented } from "../Segmented/Segmented";
import styles from "./SwatchRow.module.css";

export interface Swatch<T extends string> {
  value: T;
  /** Its colour in a word: the tooltip, and what a reader says. */
  name: string;
  /** A CSS `background`. */
  fill: string;
  testId?: string;
}

/** Colours as discs, one of them chosen: its ring travels to the next one picked. */
export function SwatchRow<T extends string>({
  label,
  value,
  swatches,
  onChange,
  disabled,
  check = false,
  className,
}: {
  label: string;
  /** `null` marks none: a colour that is not among them. */
  value: T | null;
  swatches: readonly Swatch<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** A check in the ring as well, where the discs are plain colours. */
  check?: boolean;
  className?: string;
}) {
  return (
    <Segmented
      className={cx(styles.row, className)}
      itemClassName={styles.swatch}
      ariaLabel={label}
      value={value}
      disabled={disabled}
      onChange={onChange}
      mark={<Ring value={value} check={check} />}
      options={swatches.map(({ value: swatch, name, fill, testId }) => ({
        value: swatch,
        label: <span className={styles.disc} style={{ background: fill }} aria-hidden="true" />,
        ariaLabel: name,
        title: name,
        testId,
      }))}
    />
  );
}

/** Placed without motion the first time and where nothing was chosen before; on its way it is only sent on, so a
 *  run of picks never leaves it behind. */
function Ring({ value, check }: { value: string | null; check: boolean }) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useLayoutEffect(() => {
    const ring = ref.current;
    const row = ring?.parentElement;
    if (!ring || !row) return undefined;
    const place = () => {
      const chosen = value === null ? null : row.querySelector<HTMLElement>('[aria-checked="true"]');
      if (!chosen) {
        delete ring.dataset.placed;
        ring.hidden = true;
        return;
      }
      ring.hidden = false;
      ring.style.transform = `translate(${chosen.offsetLeft + chosen.offsetWidth / 2}px, ${chosen.offsetTop + chosen.offsetHeight / 2}px)`;
    };
    place();
    const frame = requestAnimationFrame(() => {
      if (!ring.hidden) ring.dataset.placed = "";
    });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(row);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [value]);
  return <span ref={ref} className={styles.ring} data-check={check || undefined} aria-hidden="true" />;
}

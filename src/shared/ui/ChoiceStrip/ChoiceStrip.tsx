import { useRef } from "react";

import { cx } from "@/shared/lib/cx";
import { useChoiceThumb } from "@/shared/lib/useChoiceThumb";
import { Segmented, type SegmentedOption } from "../Segmented/Segmented";
import styles from "./ChoiceStrip.module.css";

const LOOKS = {
  /** An outlined strip as wide as its words, for a setting row. */
  strip: { strip: styles.strip, group: styles.group, thumb: styles.thumb, item: styles.item },
  /** The mode stage's: fills its line in equal columns, the pick lit amber. */
  stage: { strip: styles.stageStrip, group: styles.stageGroup, thumb: styles.stageThumb, item: styles.stageItem },
};

/** A few named values side by side, with one fill that travels to the chosen one. */
export function ChoiceStrip<T extends string>({
  label,
  value,
  options,
  onChange,
  testIdPrefix = "choice-",
  look = "strip",
  disabled,
  className,
}: {
  label: string;
  value: T | null;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  /** An option without its own test id gets this plus its value. */
  testIdPrefix?: string;
  look?: keyof typeof LOOKS;
  disabled?: boolean;
  className?: string;
}) {
  // A switch that only recoloured two buttons read as nothing having happened.
  const stripRef = useRef<HTMLDivElement>(null);
  const { thumb, placed } = useChoiceThumb(stripRef, value);
  const classes = LOOKS[look];

  return (
    <div
      ref={stripRef}
      className={cx(classes.strip, className)}
      data-look={look}
      data-thumb={thumb ? true : undefined}
    >
      {thumb && (
        <span
          className={cx(classes.thumb, placed && styles.moving, thumb.toLeft ? styles.toLeft : styles.toRight)}
          style={{ left: thumb.left, right: thumb.right }}
          aria-hidden="true"
        />
      )}
      <Segmented
        className={classes.group}
        itemClassName={classes.item}
        ariaLabel={label}
        value={value}
        onChange={onChange}
        disabled={disabled}
        options={options.map((option) => ({ ...option, testId: option.testId ?? `${testIdPrefix}${option.value}` }))}
      />
    </div>
  );
}

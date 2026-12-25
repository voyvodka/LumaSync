import { useId, useRef, useState, type ReactNode } from "react";

import { cx } from "@/shared/lib/cx";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import styles from "./ValueList.module.css";

interface ValueListProps<T> {
  /** The row's name, which the open list goes by. */
  label: string;
  /** What the button is called: the row's name with the value. */
  valueLabel: string;
  /** One of `items`, or `null` where none of them is chosen. */
  value: T | null;
  items: readonly T[];
  render: (item: T) => ReactNode;
  itemKey?: (item: T) => string;
  /** What the button shows while nothing is chosen. */
  placeholder?: ReactNode;
  /** A row shown but not pickable. */
  isDisabled?: (item: T) => boolean;
  disabled?: boolean;
  /** For a list of things rather than a few values: past this it scrolls. */
  maxHeight?: number;
  className?: string;
  /** Called for another value than the current one. */
  onPick: (item: T) => void;
  testId: string;
}

/** A row's value in a quiet box, which opens the list it was picked from. */
export function ValueList<T>({
  label,
  valueLabel,
  value,
  items,
  render,
  itemKey = String,
  placeholder,
  isDisabled,
  disabled = false,
  maxHeight,
  className,
  onPick,
  testId,
}: ValueListProps<T>) {
  const listId = useId();
  const valueRef = useRef<HTMLButtonElement | null>(null);
  const [picking, setPicking] = useState(false);
  const selected = value === null ? -1 : items.findIndex((item) => itemKey(item) === itemKey(value));
  return (
    <>
      <button
        ref={valueRef}
        type="button"
        className={cx(styles.value, className)}
        aria-haspopup="listbox"
        aria-expanded={picking}
        aria-controls={picking ? listId : undefined}
        aria-label={valueLabel}
        disabled={disabled}
        onClick={() => setPicking((open) => !open)}
        data-testid={testId}
      >
        {value === null ? placeholder : render(value)}
        <svg aria-hidden viewBox="0 0 12 12" className={styles.chevron} data-open={picking || undefined}>
          <path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <PickerList
        open={picking}
        onClose={() => setPicking(false)}
        anchorRef={valueRef}
        side="below"
        id={listId}
        label={label}
        width="fit"
        items={items}
        itemKey={itemKey}
        renderItem={render}
        selectedIndex={selected}
        isDisabled={isDisabled}
        maxHeight={maxHeight}
        onPick={(index) => {
          setPicking(false);
          valueRef.current?.focus();
          const next = items[index];
          if (next !== undefined && index !== selected) onPick(next);
        }}
      />
    </>
  );
}

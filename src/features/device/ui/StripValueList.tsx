import { useId, useRef, useState } from "react";

import { PickerList } from "@/shared/ui/PickerList/PickerList";

import styles from "./StripPage.module.css";

interface StripValueListProps<T extends string | number> {
  /** The row's name, which the open list goes by. */
  label: string;
  /** What the button is called: the row's name with the value. */
  valueLabel: string;
  value: T;
  items: readonly T[];
  text: (item: T) => string;
  disabled?: boolean;
  /** Called for another value than the current one. */
  onPick: (item: T) => void;
  testId: string;
}

/** One value of a strip's hardware, which opens the list it was picked from. */
export function StripValueList<T extends string | number>({
  label,
  valueLabel,
  value,
  items,
  text,
  disabled = false,
  onPick,
  testId,
}: StripValueListProps<T>) {
  const listId = useId();
  const valueRef = useRef<HTMLButtonElement | null>(null);
  const [picking, setPicking] = useState(false);
  return (
    <>
      <button
        ref={valueRef}
        type="button"
        className={styles.choice}
        aria-expanded={picking}
        aria-controls={picking ? listId : undefined}
        aria-label={valueLabel}
        disabled={disabled}
        onClick={() => setPicking((open) => !open)}
        data-testid={testId}
      >
        {text(value)}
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
        itemKey={String}
        renderItem={text}
        selectedIndex={items.indexOf(value)}
        onPick={(index) => {
          setPicking(false);
          valueRef.current?.focus();
          const next = items[index];
          if (next !== undefined && next !== value) onPick(next);
        }}
      />
    </>
  );
}

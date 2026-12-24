import { type ReactNode, useId, useRef, useState } from "react";

import { cx } from "@/shared/lib/cx";
import { PickerList } from "@/shared/ui/PickerList/PickerList";

import { IconChevronUp } from "./dockIcons";
import styles from "./DockPicker.module.css";

export interface DockOption<T extends string> {
  value: T;
  label: string;
  /** Before the label, in the list and on the button. */
  mark?: ReactNode;
  /** Shown, not to be picked: its label says why. */
  disabled?: boolean;
}

/**
 * A value that opens a list: the choice as it stands, with a chevron that turns while the list is
 * open above it. Picking closes the list and hands focus back.
 */
export function DockPicker<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  shown,
  describedBy,
  testId,
}: {
  /** The picker's name, read out before its value. */
  label: string;
  value: T;
  options: readonly DockOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** On the button in place of the choice's own name. */
  shown?: string;
  describedBy?: string;
  testId?: string;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const current = options.find((option) => option.value === value);

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={cx(styles.button, open && styles.open)}
        aria-label={`${label}: ${current?.label ?? value}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-describedby={describedBy}
        title={current?.label}
        disabled={disabled}
        data-testid={testId}
        onClick={() => setOpen((was) => !was)}
      >
        {current?.mark && <span className={styles.mark}>{current.mark}</span>}
        <span className={styles.value}>{shown ?? current?.label ?? value}</span>
        <span className={styles.chevron}>
          <IconChevronUp />
        </span>
      </button>
      <PickerList
        open={open}
        onClose={() => setOpen(false)}
        anchorRef={anchorRef}
        side="above"
        id={listId}
        label={label}
        width="fit"
        items={options}
        itemKey={(option) => option.value}
        isDisabled={(option) => option.disabled ?? false}
        selectedIndex={options.findIndex((option) => option.value === value)}
        renderItem={(option) => (
          <>
            {option.mark && <span className={styles.mark}>{option.mark}</span>}
            <span className={styles.option}>{option.label}</span>
          </>
        )}
        onPick={(index) => {
          const picked = options[index];
          setOpen(false);
          if (picked && picked.value !== value) onChange(picked.value);
          anchorRef.current?.focus();
        }}
      />
    </>
  );
}

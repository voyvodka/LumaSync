import { type ReactNode, useId, useRef, useState } from "react";

import { cx } from "@/shared/lib/cx";
import { PickerList } from "@/shared/ui/PickerList/PickerList";
import { Popover } from "@/shared/ui/Popover/Popover";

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
  panel,
  panelWidth = 400,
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
  /** Drawn in place of the list, for a choice that a list of names does not tell apart. */
  panel?: (pick: (value: T) => void) => ReactNode;
  panelWidth?: number;
}) {
  const [open, setOpen] = useState(false);
  const anchorRef = useRef<HTMLButtonElement | null>(null);
  const listId = useId();
  const current = options.find((option) => option.value === value);
  const pick = (picked: T | undefined) => {
    setOpen(false);
    if (picked !== undefined && picked !== value) onChange(picked);
    anchorRef.current?.focus();
  };

  return (
    <>
      <button
        ref={anchorRef}
        type="button"
        className={cx(styles.button, open && styles.open)}
        aria-label={`${label}: ${current?.label ?? value}`}
        aria-haspopup={panel ? "dialog" : "listbox"}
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
      {panel ? (
        <Popover open={open} onClose={() => setOpen(false)} anchorRef={anchorRef} side="above" width={panelWidth} id={listId} label={label} role="dialog">
          {panel(pick)}
        </Popover>
      ) : (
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
          onPick={(index) => pick(options[index]?.value)}
        />
      )}
    </>
  );
}

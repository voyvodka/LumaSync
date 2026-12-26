import type { ReactNode } from "react";

import { useKeptFocus } from "@/shared/lib/useKeptFocus";
import { Menu, type MenuItem } from "@/shared/ui/Menu/Menu";
import { PageSwap } from "@/shared/ui/PageSwap/PageSwap";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StateWord, type StateTone } from "@/shared/ui/StateWord/StateWord";

import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";

interface DeviceStateRowProps {
  label: string;
  value?: ReactNode;
  hint?: string;
  testId: string;
  /** Which state it shows: a new one passes the word and its actions over, the same one updates them. */
  stateKey: string;
  word: string;
  tone: StateTone;
  /** Names the live region that reads the word out. */
  stateTestId: string;
  /** The buttons between the word and "…". */
  actions?: ReactNode;
  /** Its switch, at the row's end. Outside what passes over, or a press would lose the keyboard's place. */
  power?: ReactNode;
  /** The "…" button; with no items it is not drawn. */
  menu: { label: string; testId: string; items: readonly MenuItem[] };
  /** Why an action is off; the caller points the button's `aria-describedby` at `id`. A row that
   *  can have one passes `null` meanwhile, so the line grows in rather than appearing. */
  reason?: { id: string; text: string } | null;
  /** Notes and results that belong to the device, under the row. */
  children?: ReactNode;
}

/** A device's row: the state it is in, in a word, and what there is to do about it. */
export function DeviceStateRow({
  label,
  value,
  hint,
  testId,
  stateKey,
  word,
  tone,
  stateTestId,
  actions,
  power,
  menu,
  reason,
  children,
}: DeviceStateRowProps) {
  const focus = useKeptFocus<HTMLSpanElement>(stateKey);
  return (
    <SettingRow
      label={label}
      value={value}
      hint={hint}
      testId={testId}
      controlFills
      control={
        <span {...focus} className={pageStyles.kept}>
          <PageSwap id={stateKey} way="fade" className={pageStyles.swap}>
            <StateWord tone={tone} live={false}>
              {word}
            </StateWord>
            {actions}
            <Menu label={menu.label} testId={menu.testId} items={menu.items} />
          </PageSwap>
          {power}
        </span>
      }
    >
      {/* Outside the swap: a live region mounted with its text is not read out. */}
      <span className="sr-only" role="status" aria-live="polite" data-testid={stateTestId}>
        {word}
      </span>
      {children}
      {reason === undefined ? null : (
        <Reveal open={reason !== null}>
          {reason ? (
            <RowNote tone="status">
              <span id={reason.id}>{reason.text}</span>
            </RowNote>
          ) : null}
        </Reveal>
      )}
    </SettingRow>
  );
}

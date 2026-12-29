import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ScheduleDay } from "@/shared/contracts/lightSchedule";
import { Popover } from "@/shared/ui/Popover/Popover";
import { ValueBox } from "@/shared/ui/ValueBox/ValueBox";

import { dayName, daysSaid, EVERY_DAY, toggledDay } from "../model/schedule";
import styles from "./Schedule.module.css";

const SAID = {
  everyDay: "settings:schedule.everyDay",
  weekdays: "settings:schedule.weekdays",
  weekend: "settings:schedule.weekend",
} as const;

interface DaysChoiceProps {
  /** The entry's time, which tells one row from another. */
  name: string;
  days: readonly ScheduleDay[];
  onPick: (days: ScheduleDay[]) => void;
  testId: string;
}

/** The days of one entry, and the week they are picked from. */
export function DaysChoice({ name, days, onPick, testId }: DaysChoiceProps) {
  const { t, i18n } = useTranslation();
  const boxRef = useRef<HTMLButtonElement | null>(null);
  const popId = useId();
  const [open, setOpen] = useState(false);

  const said = daysSaid(days);
  const listed = EVERY_DAY.filter((day) => days.includes(day)).map((day) => dayName(day, i18n.language, "short"));
  const value = said === null ? listed.join(", ") : t(SAID[said]);
  const label = t("settings:schedule.days", { time: name });
  return (
    <>
      <ValueBox
        ref={boxRef}
        open={open}
        className={styles.days}
        aria-haspopup="dialog"
        aria-controls={open ? popId : undefined}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((was) => !was)}
        data-testid={testId}
      >
        <span className={styles.cut}>{value}</span>
      </ValueBox>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={boxRef} side="below" width="fit" id={popId} label={label} role="dialog">
        <div className={styles.week}>
          {EVERY_DAY.map((day) => {
            const isIn = days.includes(day);
            return (
              <button
                key={day}
                type="button"
                className={styles.day}
                aria-pressed={isIn}
                aria-label={dayName(day, i18n.language, "long")}
                // The last one stays in: an entry has a day.
                aria-disabled={(isIn && days.length === 1) || undefined}
                onClick={() => onPick(toggledDay(days, day))}
                data-testid={`${testId}-${day}`}
              >
                {dayName(day, i18n.language, "short")}
              </button>
            );
          })}
        </div>
      </Popover>
    </>
  );
}

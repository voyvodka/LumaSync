import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { focusByTestId } from "@/features/scenes/ui/focusByTestId";
import { LaunchAtLoginRow } from "@/features/settings/ui/rows/GeneralRows";
import type { StoredScheduleEntry } from "@/shared/contracts/lightSchedule";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { isEditableTarget } from "@/shared/lib/editableTarget";
import { isModalOpen } from "@/shared/lib/modalOpen";
import { detectOsName } from "@/shared/lib/issueReport";
import { pressedLetter } from "@/shared/lib/pressedLetter";
import { useStableCallback } from "@/shared/lib/useStableCallback";
import { IconPlus } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RevealList } from "@/shared/ui/Reveal/RevealList";
import { RowButton, RowNote } from "@/shared/ui/SettingRow/SettingRow";

import { EVERY_DAY, shownEntries, withEdit, withEntryBack, withLight, withLights, withoutEntry, type StoredSchedule } from "../model/schedule";
import { editSchedule, useSchedule } from "../state/scheduleStore";
import styles from "./Schedule.module.css";
import { ScheduleRow } from "./ScheduleRow";

/** What an entry is added with: the lights go off for the night. */
const FIRST_TIME = "23:00";

interface Removed {
  entry: StoredScheduleEntry;
  /** The one it stood behind. */
  after: string | null;
}

/** The times at which the lights change by themselves. */
export function Schedule() {
  const { t } = useTranslation();
  const entries = shownEntries(useSchedule());
  const [removed, setRemoved] = useState<Removed | null>(null);
  const [saveFailed, setSaveFailed] = useState(false);

  /** `undo` is what the line offers after it: only the last change can be taken back. */
  const edit = (change: (list: StoredSchedule) => StoredSchedule, undo: Removed | null = null) => {
    setSaveFailed(false);
    setRemoved(undo);
    editSchedule(change).catch(() => {
      setRemoved(null);
      setSaveFailed(true);
    });
  };

  const add = () => {
    const entry: StoredScheduleEntry = { id: crypto.randomUUID(), on: true, time: FIRST_TIME, days: [...EVERY_DAY], kind: LIGHTING_MODE_KIND.OFF };
    edit((list) => [...list, entry]);
    focusByTestId(`schedule-time-${entry.id}`);
  };
  const remove = (entry: StoredScheduleEntry) => {
    const after = entries[entries.indexOf(entry) - 1]?.id ?? null;
    edit((list) => withoutEntry(list, entry.id), { entry, after });
    focusByTestId("schedule-undo");
  };
  const undo = useStableCallback(() => {
    if (!removed) return;
    const { entry, after } = removed;
    edit((list) => withEntryBack(list, entry, after));
    focusByTestId(`schedule-time-${entry.id}`);
  });

  const offersUndo = removed !== null;
  useEffect(() => {
    if (!offersUndo) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.metaKey || event.ctrlKey) || event.shiftKey || pressedLetter(event) !== "z") return;
      if (isEditableTarget(event.target) || isModalOpen()) return;
      event.preventDefault();
      undo();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [offersUndo, undo]);

  const isEmpty = entries.length === 0;
  return (
    <>
      <div data-testid="schedule-list">
        <RevealList items={entries} keyOf={({ id }) => id}>
          {(entry) => (
            <ScheduleRow
              entry={entry}
              onEdit={(change) => edit((list) => withEdit(list, entry.id, change))}
              onLights={(lights) => edit((list) => withLights(list, entry.id, lights))}
              onLight={(light, lights) => edit((list) => withLight(list, entry.id, light, lights))}
              onRemove={() => remove(entry)}
            />
          )}
        </RevealList>
      </div>
      <Reveal open={isEmpty}>
        <p className={styles.empty}>{t("settings:schedule.empty")}</p>
      </Reveal>
      <div className={styles.addLine}>
        <RowButton primary={isEmpty} onClick={add} className={styles.add} data-testid="schedule-add">
          <IconPlus />
          {t("settings:schedule.add")}
        </RowButton>
        {/* There before it says anything, so it is read out as it does. */}
        <div className={styles.undo} role="status">
          {removed ? (
            <>
              <span className={styles.undoText}>{t("settings:apps.removed", { name: removed.entry.time })}</span>
              <RowButton onClick={undo} data-testid="schedule-undo">
                {t("settings:apps.undo")}
              </RowButton>
            </>
          ) : null}
        </div>
      </div>
      <Reveal open={saveFailed}>
        {saveFailed ? (
          <RowNote tone="error" testId="schedule-save-failed">
            {t("settings:apps.saveFailed")}
          </RowNote>
        ) : null}
      </Reveal>
      <Reveal open={!isEmpty}>
        <div className={styles.running}>
          <p className={styles.runningNote}>
            {t("settings:schedule.hasToRun")}
            {detectOsName() === "Linux" ? ` ${t("settings:schedule.noLockOnLinux")}` : null}
          </p>
          <LaunchAtLoginRow />
        </div>
      </Reveal>
    </>
  );
}

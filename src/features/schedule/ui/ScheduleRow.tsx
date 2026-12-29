import { useState } from "react";
import { useTranslation } from "react-i18next";

import { findLight, readLight } from "@/features/app-light/model/appRules";
import { LightChoice } from "@/features/app-light/ui/LightChoice";
import type { LightId } from "@/shared/contracts/lights";
import type { ScheduledLight, StoredScheduleEntry } from "@/shared/contracts/lightSchedule";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { hasDevice } from "@/features/lights/model/lights";
import { useLights } from "@/features/lights/state/lights";
import { useOptionalLightingState } from "@/features/mode/state/lightingControl";
import { useScenes } from "@/features/scenes/state/scenesStore";
import { choiceFailureReason } from "@/features/shell/notices/choiceFailureMessage";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { IconClose } from "@/shared/ui/icons";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote } from "@/shared/ui/SettingRow/SettingRow";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import { isTime, type EntryEdit } from "../model/schedule";
import { useEntryRefusal } from "../state/scheduleStore";
import { DaysChoice } from "./DaysChoice";
import { LightsChoice } from "./LightsChoice";
import styles from "./Schedule.module.css";

/** The time in the system's own way of writing it. It applies on leaving the field or Enter; Esc puts it back. */
function TimeField({ time, label, onChange, testId }: { time: string; label: string; onChange: (time: string) => void; testId: string }) {
  const [draft, setDraft] = useState<string | null>(null);
  const apply = () => {
    if (draft !== null && isTime(draft) && draft !== time) onChange(draft);
    setDraft(null);
  };
  return (
    <input
      type="time"
      className={styles.time}
      aria-label={label}
      value={draft ?? time}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={apply}
      onKeyDown={(event) => {
        if (event.key === "Enter") apply();
        if (event.key !== "Escape" || draft === null) return;
        event.stopPropagation();
        setDraft(null);
      }}
      data-testid={testId}
    />
  );
}

interface ScheduleRowProps {
  entry: StoredScheduleEntry;
  onEdit: (edit: EntryEdit) => void;
  onLights: (lights: LightId[] | null) => void;
  onLight: (light: ScheduledLight, lights: LightId[] | null) => void;
  onRemove: () => void;
}

/** One entry: when, on which days, for which lights, and what happens. */
export function ScheduleRow({ entry, onEdit, onLights, onLight, onRemove }: ScheduleRowProps) {
  const { t } = useTranslation();
  const scenes = useScenes();
  const refusal = useEntryRefusal(entry.id);
  const transport = useOptionalLightingState((state) => state?.localSink?.transport ?? null);
  const there = useLights().filter(hasDevice);
  const { id, on, time, days, lights } = entry;

  const light = readLight(entry);
  const found = findLight(light, scenes);
  let wrong: string | null = null;
  if (found.is === "gone") wrong = t("settings:apps.sceneGone");
  else if (found.is === "newer") wrong = t("lights:state.needsUpdate");
  else if (refusal) wrong = refusal.why === null ? t("settings:schedule.lightsGone") : (choiceFailureReason(refusal.why, t, transport) ?? t("settings:apps.notStarted"));
  const isOff = found.is === "mode" && found.kind === LIGHTING_MODE_KIND.OFF;

  const pick = (next: ScheduledLight) => {
    if ("kind" in next && next.kind === LIGHTING_MODE_KIND.OFF) return onLight(next, null);
    if (lights !== undefined || !isOff) return onLight(next, lights ?? null);
    // One the user keeps off does not come on by itself: the list starts as they are now.
    const lit = there.filter((light) => light.on).map((light) => light.id);
    onLight(next, lit.length === 0 || lit.length === there.length ? null : lit);
  };

  return (
    <div className={styles.entry} data-off={!on || undefined} data-testid={`schedule-${id}`}>
      <div className={styles.line}>
        <TimeField time={time} label={t("settings:schedule.time")} onChange={(next) => onEdit({ time: next })} testId={`schedule-time-${id}`} />
        <DaysChoice name={time} days={days} onPick={(next) => onEdit({ days: next })} testId={`schedule-days-${id}`} />
        <span className={styles.what}>
          <IconButton
            className={styles.remove}
            label={t("settings:apps.remove", { name: time })}
            icon={<IconClose />}
            onClick={onRemove}
            data-testid={`schedule-remove-${id}`}
          />
          {isOff ? null : <LightsChoice name={time} lights={lights} onPick={onLights} testId={`schedule-lights-${id}`} />}
          <LightChoice name={time} light={light} onPick={(next) => next && pick(next as ScheduledLight)} testId={`schedule-light-${id}`} />
          <Toggle checked={on} onChange={(next) => onEdit({ on: next })} label={t("settings:schedule.entry", { time })} data-testid={`schedule-on-${id}`} />
        </span>
      </div>
      <Reveal open={wrong !== null}>
        {wrong !== null ? (
          <RowNote tone="error" testId={`schedule-refused-${id}`}>
            {wrong}
          </RowNote>
        ) : null}
      </Reveal>
    </div>
  );
}

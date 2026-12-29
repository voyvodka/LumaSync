import { useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { hasDevice, lightName, type Light } from "@/features/lights/model/lights";
import { useLights } from "@/features/lights/state/lights";
import type { LightId } from "@/shared/contracts/lights";
import { Popover } from "@/shared/ui/Popover/Popover";
import { ValueBox } from "@/shared/ui/ValueBox/ValueBox";

import styles from "./Schedule.module.css";

const NONE_NAMED: readonly LightId[] = [];

interface LightsChoiceProps {
  /** The entry's time, which tells one row from another. */
  name: string;
  lights: readonly LightId[] | undefined;
  onPick: (lights: LightId[] | null) => void;
  testId: string;
}

/** Which lights an entry is for. Not there for somebody with one light. */
export function LightsChoice({ name, lights, onPick, testId }: LightsChoiceProps) {
  const { t } = useTranslation();
  const boxRef = useRef<HTMLButtonElement | null>(null);
  const popId = useId();
  const [open, setOpen] = useState(false);
  const all = useLights().filter(hasDevice);
  const named = lights ?? NONE_NAMED;
  const there = all.filter(({ id }) => named.includes(id));
  if (all.length < 2 && lights === undefined) return null;

  const everyLight = t("settings:schedule.allLights");
  let value = everyLight;
  if (lights !== undefined) {
    const [first] = there;
    if (first === undefined) value = t("settings:schedule.noneLeft");
    else value = there.length === 1 ? t("settings:schedule.onlyLight", { name: lightName(first, t) }) : t("settings:schedule.lightCount", { count: there.length });
  }

  const pick = (light: Light) => {
    // One that is gone leaves the list with the next change of it.
    const next = all.filter(({ id }) => (id === light.id ? !named.includes(id) : named.includes(id))).map(({ id }) => id);
    onPick(next.length === 0 ? null : next);
  };
  const label = t("settings:schedule.lights", { time: name });
  return (
    <>
      <ValueBox
        ref={boxRef}
        open={open}
        className={styles.lights}
        aria-haspopup="dialog"
        aria-controls={open ? popId : undefined}
        aria-label={`${label}: ${value}`}
        onClick={() => setOpen((was) => !was)}
        data-testid={testId}
      >
        <span className={styles.cut}>{value}</span>
      </ValueBox>
      <Popover open={open} onClose={() => setOpen(false)} anchorRef={boxRef} side="below" width="fit" id={popId} label={label} role="dialog">
        <div className={styles.lightList}>
          <label className={styles.lightRow}>
            <input type="checkbox" checked={lights === undefined} onChange={() => onPick(null)} data-testid={`${testId}-all`} />
            <span className={styles.lightName}>{everyLight}</span>
          </label>
          {all.map((light) => (
            <label key={light.id} className={styles.lightRow}>
              <input type="checkbox" checked={named.includes(light.id)} onChange={() => pick(light)} data-testid={`${testId}-${light.id}`} />
              <span className={styles.lightName}>{lightName(light, t)}</span>
            </label>
          ))}
          <p className={styles.lightNote}>{t("settings:schedule.othersOff")}</p>
        </div>
      </Popover>
    </>
  );
}

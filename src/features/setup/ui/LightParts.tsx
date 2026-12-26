import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { AddProblem } from "@/features/device/state/addLight";
import { cx } from "@/shared/lib/cx";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import type { FoundRow } from "../model/foundRows";
import { isCount } from "../model/lightNumber";
import type { ChosenPart } from "../state/useBrandSteps";
import styles from "./AddLight.module.css";
import { RowMark } from "./drawings";

export type PartRow = Extract<FoundRow, { kind: "light" }>;

interface LightPartsProps {
  /** The lights of the device that are none in the list yet. */
  parts: readonly PartRow[];
  isBusy: boolean;
  problemOf: (key: string) => AddProblem | null;
  /** One press for all that are switched on, one after another. */
  onLight: (chosen: readonly ChosenPart[]) => void;
}

/** A device with several lights, a computer's say: all of them are meant until one is switched off. */
export function LightParts({ parts, isBusy, problemOf, onLight }: LightPartsProps) {
  const { t } = useTranslation();
  const [left, setLeft] = useState<ReadonlySet<string>>(new Set());
  const [counts, setCounts] = useState<Readonly<Record<string, string>>>({});
  const [isAsked, setIsAsked] = useState(false);
  const chosen = parts.filter(({ key }) => !left.has(key));
  const names = parts.map(({ found }) => found.deviceName ?? t("setup:parts.nameless"));
  /** Two of one name are told apart by a number. */
  const nameAt = (at: number) => {
    const name = names[at]!;
    const isAlone = names.indexOf(name) === names.lastIndexOf(name);
    return isAlone ? name : `${name} ${names.slice(0, at + 1).filter((each) => each === name).length}`;
  };
  const lacks = ({ key, found }: PartRow) => found.needs === "zones" && !isCount(counts[key] ?? "");
  const light = () => {
    if (isBusy || chosen.length === 0) return;
    setIsAsked(true);
    if (chosen.some(lacks)) return;
    onLight(chosen.map(({ key, found }) => ({ foundId: key, ...(found.needs === "zones" ? { settings: { zones: Number(counts[key]) } } : {}) })));
  };
  return (
    <>
      <ul className={styles.rows} data-testid="light-parts">
        {parts.map((part, at) => {
          const { key, found } = part;
          const isOn = !left.has(key);
          const problem = problemOf(key);
          const name = nameAt(at);
          return (
            <li key={key} className={styles.row} data-testid="light-part" data-row={key}>
              <span className={styles.mark}>
                <RowMark row={part} />
              </span>
              <span className={styles.text}>
                <span className={styles.name}>
                  {name}
                  {problem === null ? null : <InfoTip label={t("device:strip.codeTip")}>{t(problem.message)}</InfoTip>}
                </span>
                {problem !== null ? (
                  <span className={styles.place} data-tone="fault">
                    {t(problem.word)}
                  </span>
                ) : found.deviceZones !== null ? (
                  <span className={styles.place}>{t("lights:dock.rows.leds", { count: found.deviceZones })}</span>
                ) : null}
              </span>
              {found.needs === "zones" ? (
                <input
                  className={cx(pageStyles.input, styles.partCount)}
                  value={counts[key] ?? ""}
                  onChange={(event) => setCounts((was) => ({ ...was, [key]: event.target.value }))}
                  disabled={!isOn}
                  placeholder={t("device:strip.row.ledCount")}
                  aria-label={`${t("device:strip.row.ledCount")}: ${name}`}
                  aria-invalid={(isAsked && isOn && lacks(part)) || undefined}
                  inputMode="numeric"
                  autoComplete="off"
                  data-testid="part-count"
                />
              ) : null}
              <Toggle
                checked={isOn}
                label={name}
                disabled={isBusy}
                onChange={(on) =>
                  setLeft((was) => {
                    const next = new Set(was);
                    if (on) next.delete(key);
                    else next.add(key);
                    return next;
                  })
                }
              />
            </li>
          );
        })}
      </ul>
      <div className={styles.done}>
        <RowButton primary aria-disabled={isBusy || chosen.length === 0 || undefined} aria-busy={isBusy || undefined} onClick={light} data-testid="parts-light">
          <StateSwap fit state={isBusy ? "busy" : "idle"} faces={{ idle: t("setup:parts.light", { count: chosen.length }), busy: t("setup:opening") }} />
        </RowButton>
      </div>
    </>
  );
}

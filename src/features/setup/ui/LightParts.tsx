import { useState } from "react";
import { useTranslation } from "react-i18next";

import type { AddProblem } from "@/features/device/state/addLight";
import { FLASH_PROBLEM_KEYS, flashFound } from "@/features/device/state/stripFlash";
import type { TranslationKey } from "@/features/i18n/catalogue";
import type { LightPartKind } from "@/shared/contracts/lights";
import { cx } from "@/shared/lib/cx";
import { IconButton } from "@/shared/ui/IconButton/IconButton";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RowButton } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import { StateSwap } from "@/shared/ui/StateSwap/StateSwap";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

import type { FoundRow } from "../model/foundRows";
import { isCount } from "../model/lightNumber";
import type { ChosenPart } from "../state/useBrandSteps";
import styles from "./AddLight.module.css";
import { BulbMark, RowMark } from "./drawings";

const KIND = {
  keyboard: "setup:parts.kind.keyboard",
  mouse: "setup:parts.kind.mouse",
  graphicsCard: "setup:parts.kind.graphicsCard",
  memory: "setup:parts.kind.memory",
  motherboard: "setup:parts.kind.motherboard",
  mousePad: "roomMap:view.family.mousePad",
  headset: "roomMap:view.family.headset",
  headsetStand: "roomMap:view.family.headsetStand",
  gamepad: "roomMap:view.family.gamepad",
  speakers: "roomMap:view.family.speakers",
  microphone: "roomMap:view.family.microphone",
  case: "roomMap:view.family.pcTower",
} as const satisfies Record<LightPartKind, TranslationKey>;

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
  const [blinking, setBlinking] = useState<string | null>(null);
  const [notBlinked, setNotBlinked] = useState<{ key: string; why: TranslationKey } | null>(null);
  const names = parts.map(({ found }) => found.deviceName ?? t("setup:parts.nameless"));
  const isAlone = (at: number) => names.indexOf(names[at]!) === names.lastIndexOf(names[at]!);
  /** Two of one name are told apart by a number. */
  const nameAt = (at: number) => {
    const name = names[at]!;
    return isAlone(at) ? name : `${name} ${names.slice(0, at + 1).filter((each) => each === name).length}`;
  };
  const lacks = ({ key, found }: PartRow) => found.needs === "zones" && !isCount(counts[key] ?? "");
  const light = () => {
    if (isBusy || chosen.length === 0) return;
    setIsAsked(true);
    if (chosen.some(lacks)) return;
    onLight(chosen.map(({ key, found }) => ({ foundId: key, ...(found.needs === "zones" ? { settings: { zones: Number(counts[key]) } } : {}) })));
  };
  const blink = async (key: string) => {
    if (blinking !== null) return;
    setNotBlinked(null);
    setBlinking(key);
    const outcome = await flashFound(key);
    setBlinking(null);
    if (outcome !== "lit") setNotBlinked({ key, why: outcome === "notSent" ? "device:light.blinkNotSent" : FLASH_PROBLEM_KEYS[outcome] });
  };
  /** What it is, and how many LEDs it has: under its name. */
  const about = ({ key, found }: PartRow) => {
    if (blinking === key) return t("device:strip.action.flashing");
    const kind = found.partKind === null ? null : t(KIND[found.partKind]);
    const leds = found.deviceZones === null ? null : t("lights:dock.rows.leds", { count: found.deviceZones });
    return [kind, leds].filter(Boolean).join(" · ");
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
                ) : notBlinked?.key === key ? (
                  <span className={styles.place} data-tone="fault" role="status">
                    {t(notBlinked.why)}
                  </span>
                ) : about(part) !== "" ? (
                  <span className={styles.place}>{about(part)}</span>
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
              {/* A number tells two of one name apart in the list, and only the light itself which is which. */}
              {isAlone(at) ? null : (
                <IconButton
                  label={`${t("device:strip.action.flash")}: ${name}`}
                  icon={<BulbMark />}
                  className={styles.blink}
                  aria-disabled={blinking !== null || isBusy || undefined}
                  aria-busy={blinking === key || undefined}
                  onClick={() => (isBusy ? undefined : void blink(key))}
                  data-testid="part-blink"
                />
              )}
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

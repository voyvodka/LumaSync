import { useId, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { cx } from "@/shared/lib/cx";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { Segmented } from "@/shared/ui/Segmented/Segmented";

import { DENSITIES, pickDensity, typeLeds, typeMetres, type TapeEntry } from "../model/tapeEntry";
import styles from "./TapeFields.module.css";

interface TapeFieldsProps {
  entry: TapeEntry;
  onChange: (next: TapeEntry) => void;
  /** The typed length is one the strip cannot have. */
  invalid: boolean;
  large?: boolean;
  /** Names the LED field where a question over it does. */
  ledsId?: string;
  /** A field was left, or Enter pressed in it. */
  onLeave?: () => void;
  onCancel?: () => void;
  /** With it a density that is not among those sold most can be typed. */
  onDensity?: (next: TapeEntry) => void;
}

/** How long a strip is, in LEDs or in metres, and how close its LEDs are: two fields that follow each other. */
export function TapeFields({ entry, onChange, invalid, large = false, ledsId, onLeave, onCancel, onDensity }: TapeFieldsProps) {
  const { t } = useTranslation();
  const ownId = useId();
  const known: number[] = [...DENSITIES];
  const other = entry.density !== undefined && !known.includes(entry.density);
  if (other && !onDensity) known.push(entry.density!);
  const pick = (density: number) => {
    const next = pickDensity(entry, density);
    onChange(next);
    onDensity?.(next);
  };
  const keys = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && onLeave) {
      event.preventDefault();
      onLeave();
    } else if (event.key === "Escape") onCancel?.();
  };
  const input = { type: "text", autoComplete: "off", onBlur: onLeave, onKeyDown: keys } as const;
  return (
    <div className={cx(styles.fields, large && styles.large)}>
      <div className={styles.row}>
        <label className={styles.field} data-invalid={invalid || undefined}>
          <input
            {...input}
            id={ledsId ?? ownId}
            inputMode="numeric"
            value={entry.leds}
            placeholder="0"
            aria-label={ledsId ? undefined : t("calibration:setup.totalField")}
            aria-invalid={invalid || undefined}
            onChange={(e) => onChange(typeLeds(entry, e.target.value))}
          />
          <span aria-hidden>{t("calibration:setup.ledUnit")}</span>
        </label>
        <label className={styles.field}>
          <input
            {...input}
            inputMode="decimal"
            value={entry.metres}
            placeholder="–"
            aria-label={t("calibration:setup.metresField")}
            onChange={(e) => onChange(typeMetres(entry, e.target.value))}
          />
          <span aria-hidden>m</span>
        </label>
      </div>
      <div className={styles.row}>
        <span className={styles.caption}>{t("calibration:setup.perMetre")}</span>
        <Segmented
          className={styles.chips}
          itemClassName={styles.chip}
          ariaLabel={t("calibration:setup.densityLabel")}
          options={known.sort((a, b) => a - b).map((density) => ({ value: String(density), label: String(density) }))}
          value={entry.density === undefined ? null : String(entry.density)}
          onChange={(density) => pick(Number(density))}
        />
        {onDensity && <OtherDensity density={other ? entry.density : undefined} onPick={pick} onCancel={onCancel} />}
        <InfoTip label={t("calibration:setup.lengthHelp")}>{t("calibration:setup.countHint")}</InfoTip>
      </div>
    </div>
  );
}

/** One that no chip has, taken as the field is left. */
function OtherDensity({ density, onPick, onCancel }: { density: number | undefined; onPick: (density: number) => void; onCancel?: () => void }) {
  const { t } = useTranslation();
  const back = (input: HTMLInputElement) => {
    input.value = density === undefined ? "" : String(density);
  };
  const take = (input: HTMLInputElement) => {
    const typed = Number.parseInt(input.value, 10);
    if (Number.isFinite(typed) && typed > 0 && typed !== density) onPick(typed);
    else back(input);
  };
  return (
    <input
      key={density ?? "none"}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      maxLength={3}
      defaultValue={density ?? ""}
      placeholder="…"
      aria-label={t("calibration:setup.densityOther")}
      title={t("calibration:setup.densityOther")}
      className={styles.other}
      data-on={density !== undefined || undefined}
      onChange={(e) => {
        e.target.value = e.target.value.replace(/[^0-9]/g, "");
      }}
      onBlur={(e) => take(e.target)}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          back(e.currentTarget);
          onCancel?.();
        } else if (e.key === "Enter") {
          e.preventDefault();
          take(e.currentTarget);
        }
      }}
    />
  );
}

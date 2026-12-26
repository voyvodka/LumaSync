import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { changeLight } from "@/features/lights/state/lightCommands";
import { isCount } from "@/features/setup/model/lightNumber";
import { UPDATE_LIGHT_STATUS, type LightId } from "@/shared/contracts/lights";
import { Reveal } from "@/shared/ui/Reveal/Reveal";
import { RowNote, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import pageStyles from "@/shared/ui/SettingRow/SettingPage.module.css";
import { ValueList } from "@/shared/ui/ValueList/ValueList";

interface LightNumberRowProps {
  light: LightId;
  field: "zones" | "universe";
  label: string;
  hint?: string;
  /** What to look at while it is chosen. */
  ask?: string;
  value: number | null;
  /** The numbers it can have; none: any. */
  choices?: readonly number[];
}

/** A number a light cannot say of itself. */
export function LightNumberRow({ light, field, label, hint, ask, value, choices = [] }: LightNumberRowProps) {
  const { t } = useTranslation();
  const [isFailed, setIsFailed] = useState(false);
  const save = (next: number) => {
    setIsFailed(false);
    changeLight(light, { settings: { [field]: next } }).then(
      (code) => setIsFailed(code !== UPDATE_LIGHT_STATUS.UPDATED),
      (error: unknown) => {
        console.error(`[LumaSync] saving the light's ${field} failed:`, error);
        setIsFailed(true);
      },
    );
  };
  return (
    <SettingRow
      label={label}
      hint={hint}
      value={ask}
      testId={`light-${field}`}
      control={
        choices.length > 0 ? (
          <ValueList
            label={label}
            valueLabel={`${label}: ${value ?? "–"}`}
            value={value}
            items={choices}
            render={String}
            placeholder="–"
            onPick={save}
            testId={`light-${field}-value`}
          />
        ) : (
          <NumberInput label={label} value={value} onSave={save} testId={`light-${field}-input`} />
        )
      }
    >
      <Reveal open={isFailed}>{isFailed ? <RowNote tone="error">{t("device:light.notSaved")}</RowNote> : null}</Reveal>
    </SettingRow>
  );
}

/** Applies on Enter and on leaving it; Esc and what is no number put the saved one back. */
function NumberInput({ label, value, onSave, testId }: { label: string; value: number | null; onSave: (next: number) => void; testId: string }) {
  const [typed, setTyped] = useState<string | null>(null);
  const isDropped = useRef(false);
  const close = () => {
    const next = Number(typed);
    if (!isDropped.current && typed !== null && isCount(typed) && next !== value) onSave(next);
    isDropped.current = false;
    setTyped(null);
  };
  return (
    <input
      className={pageStyles.input}
      data-short
      value={typed ?? (value === null ? "" : String(value))}
      onChange={(event) => setTyped(event.target.value)}
      onKeyDown={(event) => {
        if (event.key !== "Enter" && event.key !== "Escape") return;
        event.preventDefault();
        isDropped.current = event.key === "Escape";
        event.currentTarget.blur();
      }}
      onBlur={close}
      aria-label={label}
      inputMode="numeric"
      autoComplete="off"
      data-testid={testId}
    />
  );
}

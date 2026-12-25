import { useCallback, useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import {
  DARK_THRESHOLD_RANGE,
  DEFAULT_COLOR_CORRECTION,
  DEFAULT_TINT,
  GAMMA_RANGE,
  KELVIN_RANGE_K,
  SATURATION_RANGE,
  TINT_RANGE,
  type ColorCorrectionConfig,
} from "@/shared/contracts/device";
import { resolveColorCorrection } from "@/shared/contracts/mode";
import { retuneLighting } from "@/features/mode/modeApi";
import { createRetuneCoalescer } from "@/features/mode/state/retuneCoalescer";
import { shellStore } from "@/features/persistence/shellStore";
import { withColorCorrection } from "@/features/strips/model/stripWrites";
import { formatNumber } from "@/shared/lib/formatNumber";
import { clamp } from "@/shared/lib/math";
import { Popover } from "@/shared/ui/Popover/Popover";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";
import { RowButton, SettingRow } from "@/shared/ui/SettingRow/SettingRow";
import { StageSwap } from "@/shared/ui/StageSwap/StageSwap";
import styles from "./ColorCorrectionRow.module.css";

const PERSIST_DEBOUNCE_MS = 200;

/** Tint as the slider shows it: from 100 towards green to 100 towards magenta. */
const TINT_STEPS = 100;

const GAMMA_LABEL = {
  gammaR: "lights:led.colorCorrection.gammaR",
  gammaG: "lights:led.colorCorrection.gammaG",
  gammaB: "lights:led.colorCorrection.gammaB",
} as const;
const GAMMAS = ["gammaR", "gammaG", "gammaB"] as const;

function isDefault(config: ColorCorrectionConfig, ...keys: (keyof ColorCorrectionConfig)[]): boolean {
  const shown = resolveColorCorrection(config);
  const standard = resolveColorCorrection(DEFAULT_COLOR_CORRECTION);
  return keys.every((key) => Math.abs(shown[key] - standard[key]) < (key === "kelvin" ? 1 : 1e-3));
}

export function isDefaultCorrection(config: ColorCorrectionConfig): boolean {
  return isDefault(config, ...GAMMAS, "kelvin", "saturation", "tint", "darkThreshold");
}

/** `+40`, `−40`, `0`: which way and how far. */
const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0");

/**
 * A light's colour calibration, on every strip's page and the bridge's: white point and tint, a
 * saturation trim that matches this output to the others, how dark a picture may get before the light
 * goes out, and gamma per channel for who needs it. The look of a mode stays on Lights. One value for
 * every output until each has its own — the ⓘ says so. The lights follow a drag through a retune, and
 * what it comes to rest on is saved.
 */
export function ColorCorrectionRow() {
  const { t } = useTranslation();
  // As stored, never resolved: a slider saves this object back, and a default filled in here would
  // be saved as the user's own choice. `null` until the store answers: the row keeps its value empty
  // rather than showing a default.
  const [config, setConfig] = useState<ColorCorrectionConfig | null>(null);
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const popoverId = useId();
  const persistTimer = useRef<number | null>(null);
  const pending = useRef<ColorCorrectionConfig | null>(null);
  const [tunes] = useState(() => createRetuneCoalescer((tuning) => retuneLighting(tuning)));
  // Writes not yet answered: the echo of an older one must not put the slider back.
  const inFlight = useRef(0);

  const save = useCallback((next: ColorCorrectionConfig) => {
    inFlight.current += 1;
    shellStore
      .update((current) => withColorCorrection(current, next))
      .catch((error: unknown) => {
        console.error("[LumaSync] saving the colour correction failed:", error);
      })
      .finally(() => {
        inFlight.current -= 1;
      });
  }, []);

  useEffect(() => {
    let cancelled = false;
    shellStore
      .load()
      .then((state) => {
        if (!cancelled) setConfig(state.colorCorrection ?? { ...DEFAULT_COLOR_CORRECTION });
      })
      .catch((error: unknown) => {
        console.error("[LumaSync] reading the colour correction failed:", error);
        if (!cancelled) setConfig({ ...DEFAULT_COLOR_CORRECTION });
      });
    const stop = shellStore.onSaved((saved) => {
      if ("colorCorrection" in saved && persistTimer.current === null && inFlight.current === 0) {
        tunes.reset();
        setConfig(saved.colorCorrection ?? { ...DEFAULT_COLOR_CORRECTION });
      }
    });
    return () => {
      cancelled = true;
      stop();
      // Leaving the page inside the debounce still saves the last value.
      if (persistTimer.current !== null) {
        window.clearTimeout(persistTimer.current);
        persistTimer.current = null;
        if (pending.current) save(pending.current);
      }
    };
  }, [save, tunes]);

  const commit = useCallback(
    (next: ColorCorrectionConfig) => {
      setConfig(next);
      tunes.push({ colorCorrection: next });
      pending.current = next;
      if (persistTimer.current !== null) window.clearTimeout(persistTimer.current);
      persistTimer.current = window.setTimeout(() => {
        persistTimer.current = null;
        pending.current = null;
        save(next);
      }, PERSIST_DEBOUNCE_MS);
    },
    [save, tunes],
  );

  const shown = config === null ? null : resolveColorCorrection(config);
  const summary =
    config === null || shown === null
      ? ""
      : isDefaultCorrection(config)
        ? t("device:strip.color.default")
        : [
            t("device:strip.color.summary", {
              kelvin: shown.kelvin,
              gamma: GAMMAS.map((key) => formatNumber(shown[key], 1)).join(" / "),
              saturation: formatNumber(shown.saturation, 2),
            }),
            isDefault(config, "tint")
              ? null
              : t("lights:led.colorCorrection.tintSummary", { value: signed(Math.round(shown.tint * TINT_STEPS)) }),
            isDefault(config, "darkThreshold")
              ? null
              : shown.darkThreshold === 0
                ? t("lights:led.colorCorrection.darkKeptSummary")
                : t("lights:led.colorCorrection.darkSummary", { percent: shown.darkThreshold }),
          ]
            .filter(Boolean)
            .join(" · ");

  return (
    <SettingRow
      label={t("device:strip.row.color")}
      hint={t("device:strip.color.hint")}
      value={<span data-testid="strip-color-value">{summary}</span>}
      testId="strip-color"
      control={
        <>
          <RowButton
            ref={buttonRef}
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls={open ? popoverId : undefined}
            disabled={config === null}
            onClick={() => setOpen((v) => !v)}
            data-testid="strip-color-edit"
          >
            {t("device:strip.color.edit")}
          </RowButton>
          <Popover
            open={open && config !== null}
            onClose={() => setOpen(false)}
            anchorRef={buttonRef}
            side="below"
            width={420}
            id={popoverId}
            role="dialog"
            label={t("device:strip.row.color")}
          >
            {config ? <CorrectionControls config={config} onChange={commit} /> : null}
          </Popover>
        </>
      }
    />
  );
}

function CorrectionControls({
  config,
  onChange,
}: {
  /** As stored. */
  config: ColorCorrectionConfig;
  onChange: (next: ColorCorrectionConfig) => void;
}) {
  const { t } = useTranslation();
  const shown = resolveColorCorrection(config);
  const [advanced, setAdvanced] = useState(false);
  const tint = Math.round(shown.tint * TINT_STEPS);
  return (
    <div className={styles.controls} data-testid="strip-color-controls">
      <StageSwap stageKey={advanced ? "advanced" : "colour"} order={advanced ? 1 : 0}>
        {advanced ? (
          <div className={styles.grid}>
            {GAMMAS.map((key) => (
              <RangeRow
                key={key}
                label={t(GAMMA_LABEL[key])}
                min={GAMMA_RANGE.min}
                max={GAMMA_RANGE.max}
                step={0.1}
                value={shown[key]}
                valueLabel={formatNumber(shown[key], 1)}
                onChange={(next) => onChange({ ...config, [key]: clamp(next, GAMMA_RANGE.min, GAMMA_RANGE.max) })}
                testId={`strip-color-${key}`}
              />
            ))}
          </div>
        ) : (
          <div className={styles.grid}>
            <RangeRow
              label={t("lights:led.colorCorrection.kelvin")}
              ariaLabel={`${t("lights:led.colorCorrection.kelvin")} — ${t("lights:led.colorCorrection.kelvinHint")}`}
              min={KELVIN_RANGE_K.min}
              max={KELVIN_RANGE_K.max}
              step={100}
              value={shown.kelvin}
              valueLabel={`${shown.kelvin} K`}
              onChange={(next) =>
                onChange({ ...config, kelvin: clamp(Math.round(next / 100) * 100, KELVIN_RANGE_K.min, KELVIN_RANGE_K.max) })
              }
              testId="strip-color-kelvin"
            />
            <RangeRow
              label={t("lights:led.colorCorrection.tint")}
              ariaLabel={`${t("lights:led.colorCorrection.tint")} — ${t("lights:led.colorCorrection.tintHint")}`}
              title={t("lights:led.colorCorrection.tintHint")}
              min={TINT_RANGE.min * TINT_STEPS}
              max={TINT_RANGE.max * TINT_STEPS}
              step={5}
              value={tint}
              valueLabel={signed}
              neutral={{ value: DEFAULT_TINT * TINT_STEPS, label: t("lights:led.colorCorrection.tintNeutral") }}
              onChange={(next) => onChange({ ...config, tint: clamp(next / TINT_STEPS, TINT_RANGE.min, TINT_RANGE.max) })}
              testId="strip-color-tint"
            />
            <RangeRow
              label={t("lights:led.colorCorrection.saturation")}
              min={SATURATION_RANGE.min}
              max={SATURATION_RANGE.max}
              step={0.05}
              value={shown.saturation}
              valueLabel={`×${formatNumber(shown.saturation, 2)}`}
              onChange={(next) =>
                onChange({ ...config, saturation: clamp(next, SATURATION_RANGE.min, SATURATION_RANGE.max) })
              }
              testId="strip-color-saturation"
            />
            <RangeRow
              label={t("lights:led.colorCorrection.dark")}
              ariaLabel={`${t("lights:led.colorCorrection.dark")} — ${t("lights:led.colorCorrection.darkHint")}`}
              title={t("lights:led.colorCorrection.darkHint")}
              min={DARK_THRESHOLD_RANGE.min}
              max={DARK_THRESHOLD_RANGE.max}
              step={1}
              value={shown.darkThreshold}
              valueLabel={(value) =>
                value === 0 ? t("lights:led.colorCorrection.darkKept") : t("lights:led.colorCorrection.darkOff", { percent: value })
              }
              onChange={(next) =>
                onChange({ ...config, darkThreshold: clamp(next, DARK_THRESHOLD_RANGE.min, DARK_THRESHOLD_RANGE.max) })
              }
              testId="strip-color-dark"
            />
          </div>
        )}
      </StageSwap>
      <div className={styles.foot}>
        <RowButton onClick={() => setAdvanced((shown) => !shown)} data-testid="strip-color-advanced">
          {advanced ? t("lights:led.colorCorrection.basic") : t("lights:led.colorCorrection.advanced")}
        </RowButton>
        <RowButton
          onClick={() => onChange({ ...DEFAULT_COLOR_CORRECTION })}
          disabled={isDefaultCorrection(config)}
          data-testid="strip-color-reset"
        >
          {t("lights:led.colorCorrection.reset")}
        </RowButton>
      </div>
    </div>
  );
}

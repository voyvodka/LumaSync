import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import {
  EFFECT_DEFAULTS,
  EFFECT_DIRECTIONS,
  EFFECT_RANGES,
  type EffectDirection,
  type EffectId,
} from "@/shared/contracts/effects";
import type { EffectPayload } from "@/shared/contracts/mode";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { StageGrid, StageRow } from "@/shared/ui/Stage/Stage";
import { paramValue, usesParam } from "../../model/effectEdits";
import styles from "./EffectControls.module.css";

const SIZE_LABEL = {
  wave: "lights:effect.sizeFor.wave",
  fireplace: "lights:effect.sizeFor.fireplace",
  gradient: "lights:effect.sizeFor.gradient",
  ocean: "lights:effect.sizeFor.ocean",
  comet: "lights:effect.sizeFor.comet",
  scanner: "lights:effect.sizeFor.scanner",
  chase: "lights:effect.sizeFor.chase",
  plasma: "lights:effect.sizeFor.plasma",
} as const satisfies Partial<Record<EffectId, string>>;

const INTENSITY_LABEL = {
  candle: "lights:effect.intensityFor.candle",
  fireplace: "lights:effect.intensityFor.fireplace",
  aurora: "lights:effect.intensityFor.aurora",
  twinkle: "lights:effect.intensityFor.twinkle",
} as const satisfies Partial<Record<EffectId, string>>;

/** One stroke, one size: text arrows came in different sizes by font, and ⤢ read as a dot. */
function DirectionIcon({ paths, dot = false }: { paths: string[]; dot?: boolean }) {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths.map((d) => (
        <path key={d} d={d} />
      ))}
      {dot ? <circle cx="8" cy="8" r="1.2" fill="currentColor" stroke="none" /> : null}
    </svg>
  );
}

const DIRECTION_ICON = {
  leftToRight: <DirectionIcon paths={["M2.5 8h11", "M9.5 4l4 4-4 4"]} />,
  rightToLeft: <DirectionIcon paths={["M13.5 8h-11", "M6.5 4l-4 4 4 4"]} />,
  bottomToTop: <DirectionIcon paths={["M8 13.5v-11", "M4 6.5l4-4 4 4"]} />,
  topToBottom: <DirectionIcon paths={["M8 2.5v11", "M4 9.5l4 4 4-4"]} />,
  outward: <DirectionIcon dot paths={["M5.5 8H1.5", "M3.5 6 1.5 8l2 2", "M10.5 8h4", "M12.5 6l2 2-2 2"]} />,
  around: <DirectionIcon paths={["M12.8 9.2A5 5 0 1 1 11.5 4.5", "M11.8 1.8v3h-3"]} />,
} as const satisfies Record<EffectDirection, ReactNode>;

interface EffectParamsProps {
  effect: EffectPayload;
  /** Compact shows speed and brightness only. */
  compact?: boolean;
  disabled?: boolean;
  brightnessDisabled?: boolean;
  brightnessTitle?: string;
  onChange: (next: EffectPayload) => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  /** Settings that have just appeared with a new effect: they fade in. */
  entering?: ReadonlySet<string>;
  onEntered?: (id: string) => void;
}

const pct = (v: number) => Math.round(v * 100);
const percentLabel = (v: number) => `${Math.round(v)}%`;

/**
 * The settings an effect shows, in order, as the ids its cells carry: what changes when the effect
 * does, so the block can grow or fold to fit and a setting both effects share can slide.
 */
export function effectSettingIds(id: EffectId, compact: boolean): string[] {
  const shown = (param: "speed" | "size" | "intensity" | "durationMinutes" | "direction", full = false) =>
    usesParam(id, param) && (!full || !compact);
  return [
    ...(shown("speed") ? ["speed"] : []),
    ...(shown("size", true) ? ["size"] : []),
    ...(shown("intensity", true) ? ["intensity"] : []),
    ...(shown("durationMinutes") ? ["durationMinutes"] : []),
    "brightness",
    ...(shown("direction", true) ? ["direction"] : []),
  ];
}

/** The running effect's own settings — only the ones it declares — and brightness. */
export function EffectParams({
  effect,
  compact = false,
  disabled = false,
  brightnessDisabled = false,
  brightnessTitle,
  onChange,
  onDragStart,
  onDragEnd,
  entering,
  onEntered,
}: EffectParamsProps) {
  const { t } = useTranslation();
  const id = effect.id;
  const drag = { onDragStart, onDragEnd };
  const sizeKey = (SIZE_LABEL as Partial<Record<EffectId, (typeof SIZE_LABEL)[keyof typeof SIZE_LABEL]>>)[id];
  const intensityKey = (
    INTENSITY_LABEL as Partial<Record<EffectId, (typeof INTENSITY_LABEL)[keyof typeof INTENSITY_LABEL]>>
  )[id];
  const [minMinutes, maxMinutes] = EFFECT_RANGES.durationMinutes;
  const minutes = paramValue(effect, "durationMinutes");
  // One cell per setting, carrying its id: it slides when the effect changes, and fades in when new.
  const cell = (key: string, node: ReactNode) => (
    <div
      key={key}
      className={styles.setting}
      data-flip-id={key}
      data-entering={entering?.has(key) || undefined}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onEntered?.(key);
      }}
    >
      {node}
    </div>
  );
  const percentCell = (
    key: string,
    label: string,
    value: number,
    change: (fraction: number) => EffectPayload,
    testId: string,
    lock: { disabled: boolean; title?: string } = { disabled },
  ) =>
    cell(
      key,
      <RangeRow
        label={label}
        valueLabel={percentLabel}
        min={0}
        max={100}
        step={1}
        value={pct(value)}
        disabled={lock.disabled}
        title={lock.title}
        onChange={(v) => onChange(change(v / 100))}
        testId={testId}
        {...drag}
      />,
    );

  return (
    <>
      <StageGrid>
        {usesParam(id, "speed")
          ? percentCell("speed", t("lights:effect.speed"), effect.speed, (speed) => ({ ...effect, speed }), "effect-speed")
          : null}
        {!compact && usesParam(id, "size")
          ? percentCell(
              "size",
              t(sizeKey ?? "lights:effect.size"),
              paramValue(effect, "size"),
              (size) => ({ ...effect, size }),
              "effect-size",
            )
          : null}
        {!compact && usesParam(id, "intensity")
          ? percentCell(
              "intensity",
              t(intensityKey ?? "lights:effect.intensity"),
              paramValue(effect, "intensity"),
              (intensity) => ({ ...effect, intensity }),
              "effect-intensity",
            )
          : null}
        {usesParam(id, "durationMinutes")
          ? cell(
              "durationMinutes",
              <RangeRow
                label={t("lights:effect.duration")}
                valueLabel={(v) => t("lights:effect.durationValue", { count: Math.round(v) })}
                min={minMinutes}
                max={maxMinutes}
                step={1}
                value={minutes}
                disabled={disabled}
                onChange={(v) => onChange({ ...effect, durationMinutes: v })}
                testId="effect-duration"
                {...drag}
              />,
            )
          : null}
        {percentCell(
          "brightness",
          t("lights:effect.brightness"),
          effect.brightness,
          (brightness) => ({ ...effect, brightness }),
          "effect-brightness",
          { disabled: disabled || brightnessDisabled, title: brightnessTitle },
        )}
      </StageGrid>
      {!compact && usesParam(id, "direction")
        ? cell(
            "direction",
            <StageRow label={t("lights:effect.direction")}>
              <ChoiceStrip
                look="stage"
                label={t("lights:effect.direction")}
                value={effect.direction ?? EFFECT_DEFAULTS.direction}
                disabled={disabled}
                onChange={(direction) => onChange({ ...effect, direction })}
                options={Object.values(EFFECT_DIRECTIONS).map((direction) => ({
                  value: direction,
                  label: DIRECTION_ICON[direction],
                  ariaLabel: t(`lights:effect.directions.${direction}`),
                  title: t(`lights:effect.directions.${direction}`),
                  testId: `effect-direction-${direction}`,
                }))}
              />
            </StageRow>,
          )
        : null}
    </>
  );
}

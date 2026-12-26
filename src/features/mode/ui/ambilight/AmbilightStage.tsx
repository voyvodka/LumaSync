import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { setOnScreen, useIsOnScreen } from "@/features/light-area/state/onScreenStore";
import { useResponse } from "@/features/mode/state/useResponse";
import type { LightingSmoothingPreset } from "@/shared/contracts/lighting";
import { OUTPUT_DELAY_RANGE_MS, type AmbilightPayload } from "@/shared/contracts/mode";
import { Callout } from "@/shared/ui/Callout/Callout";
import { InfoTip } from "@/shared/ui/InfoTip/InfoTip";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { Stage, StageGrid, StageNote, StageRow } from "@/shared/ui/Stage/Stage";
import { Toggle } from "@/shared/ui/Toggle/Toggle";

const SMOOTHING_LABEL = {
  subtle: "lights:signal.smoothing.subtle",
  moderate: "lights:signal.smoothing.moderate",
  intense: "lights:signal.smoothing.intense",
} as const satisfies Record<LightingSmoothingPreset, string>;
const SMOOTHING_ORDER = Object.keys(SMOOTHING_LABEL) as LightingSmoothingPreset[];

interface AmbilightStageProps {
  ambilight: AmbilightPayload;
  /** The compact window: brightness and smoothing only; the fine settings are on Lights. */
  dense?: boolean;
  disabled?: boolean;
  /** The serial link's frame ceiling, said when it holds the strip back. */
  linkNote?: string | null;
  /** What is opened over the screen; for the page alone. */
  screenRows?: ReactNode;
  onChange: (next: AmbilightPayload) => void;
}

const pct = (v: number | null | undefined, fallback: number) => Math.round((v ?? fallback) * 100);

/** Ambilight's stage: how bright and how vivid the screen's colours land, how fast they follow, and how
 *  much later, for a screen that shows its picture late. */
export function AmbilightStage({
  ambilight: payload,
  dense = false,
  disabled = false,
  linkNote = null,
  screenRows,
  onChange,
}: AmbilightStageProps) {
  const { t } = useTranslation();
  const isOnScreen = useIsOnScreen();
  const { response, choose } = useResponse(payload.lightingSmoothingPreset ?? undefined);
  // Under an app's light a nudge carries the response too, and what runs can be a press behind.
  const ambilight = payload.lightingSmoothingPreset ? { ...payload, lightingSmoothingPreset: response } : payload;
  const brightness = pct(ambilight.brightness, 1);
  const saturation = pct(ambilight.saturation, 1);
  const blackBorder = ambilight.blackBorderDetection ?? false;

  return (
    <Stage dense={dense} testId="ambilight-stage">
      <StageGrid>
        <RangeRow
          label={t("lights:signal.profile.brightness")}
          valueLabel={(v) => t("common:percent", { value: Math.round(v) })}
          min={0}
          max={100}
          step={1}
          value={brightness}
          disabled={disabled}
          onChange={(v) => onChange({ ...ambilight, brightness: v / 100 })}
          testId="ambilight-brightness"
        />
        {dense ? null : (
          <RangeRow
            label={t("lights:signal.profile.saturation")}
            valueLabel={(v) => t("common:percent", { value: Math.round(v) })}
            min={50}
            max={200}
            step={1}
            value={saturation}
            disabled={disabled}
            neutral={{ value: 100, label: t("lights:signal.profile.saturationNeutral") }}
            onChange={(v) => onChange({ ...ambilight, saturation: v / 100 })}
            testId="ambilight-saturation"
          />
        )}
        <StageRow label={t("lights:signal.smoothing.title")}>
          <ChoiceStrip
            look="stage"
            label={t("lights:signal.smoothing.title")}
            value={response}
            disabled={disabled}
            onChange={choose}
            options={SMOOTHING_ORDER.map((preset) => ({
              value: preset,
              label: t(SMOOTHING_LABEL[preset]),
              testId: `smoothing-${preset}`,
            }))}
          />
        </StageRow>
        {dense ? null : (
          <StageRow
            label={t("lights:signal.profile.blackBorder")}
            info={
              <InfoTip label={t("lights:signal.profile.blackBorderTipLabel")}>
                {t("lights:signal.profile.blackBorderTip")}
              </InfoTip>
            }
          >
            <Toggle
              checked={blackBorder}
              disabled={disabled}
              label={t("lights:signal.profile.blackBorder")}
              onChange={(next) => onChange({ ...ambilight, blackBorderDetection: next })}
              data-testid="ambilight-black-border"
            />
          </StageRow>
        )}
        {dense ? null : (
          <RangeRow
            label={t("lights:signal.profile.delay")}
            title={t("lights:signal.profile.delayHint")}
            valueLabel={(v) => t("lights:signal.profile.delayValue", { ms: Math.round(v) })}
            min={OUTPUT_DELAY_RANGE_MS.min}
            max={OUTPUT_DELAY_RANGE_MS.max}
            step={10}
            value={ambilight.outputDelayMs ?? 0}
            disabled={disabled}
            onChange={(v) => onChange({ ...ambilight, outputDelayMs: v })}
            action={{ label: t("lights:delay.try"), onPress: () => void setOnScreen({ show: "delay" }), disabled: isOnScreen, testId: "ambilight-delay-try" }}
            testId="ambilight-delay"
          />
        )}
        {screenRows}
      </StageGrid>
      {/* role="status", never "alert": the ceiling is derived once at worker start, a steady fact. */}
      <StageNote open={Boolean(linkNote)}>{linkNote ? <Callout tone="warning">{linkNote}</Callout> : null}</StageNote>
    </Stage>
  );
}

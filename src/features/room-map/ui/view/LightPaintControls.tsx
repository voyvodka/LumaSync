import { useRef } from "react";
import { useTranslation } from "react-i18next";

import { modeKind } from "@/features/mode/model/modeKinds";
import { DEFAULT_WHITE_KELVIN, KelvinSlider } from "@/features/mode/ui/solid/SolidWhite";
import { LIGHTING_MODE_KIND } from "@/shared/contracts/mode";
import { parseHex, rgbToHex } from "@/shared/lib/color";
import { ChoiceStrip } from "@/shared/ui/ChoiceStrip/ChoiceStrip";
import { HsvColorPicker } from "@/shared/ui/HsvColorPicker/HsvColorPicker";
import { useRecentColors } from "@/shared/ui/HsvColorPicker/recentColors";
import { RangeRow } from "@/shared/ui/RangeRow/RangeRow";

import styles from "./LightPaintControls.module.css";
import type { LightPaint } from "./useLightPaint";

/** How much shorter a white is than the wheel, by the heights and margins of `.wheel` and `.white`. */
export const WHITE_LESS_PX = 104;

/** The colour of what is picked, in the place under the list; in a film or an effect the way to where it is seen. */
export function LightPaintControls({ paints }: { paints: LightPaint }) {
  const { t } = useTranslation();
  const { elsewhere, look } = paints;
  if (elsewhere) {
    const mode = modeKind(elsewhere.mode);
    return (
      <div className={styles.elsewhere}>
        <span>{elsewhere.mode === LIGHTING_MODE_KIND.OFF ? t("roomMap:view.list.colourWhileOff") : t("roomMap:view.list.colourElsewhere", { mode: t(mode.labelKey) })}</span>
        <button type="button" className={styles.solid} onClick={elsewhere.onSolid} data-testid="list-to-solid">
          {t("roomMap:view.list.toSolid")}
        </button>
      </div>
    );
  }
  return look && <Look key={paints.of} look={look} />;
}

function Look({ look }: { look: NonNullable<LightPaint["look"]> }) {
  const { t } = useTranslation();
  const { now, level, onColour, onKelvin, onLevel } = look;
  const isWhite = now.kelvin !== undefined;
  // Each reopens at what it had.
  const kelvin = useRef(DEFAULT_WHITE_KELVIN);
  const colour = useRef({ r: now.r, g: now.g, b: now.b });
  if (now.kelvin !== undefined) kelvin.current = now.kelvin;
  else colour.current = { r: now.r, g: now.g, b: now.b };
  const [recent] = useRecentColors();
  const pick = (hex: string) => {
    const rgb = parseHex(hex);
    if (rgb) onColour(rgb);
  };

  return (
    <div className={styles.look} data-testid="list-colour">
      <ChoiceStrip
        look="stage"
        label={t("lights:solid.tone")}
        value={isWhite ? "white" : "colour"}
        onChange={(next) => (next === "white" ? onKelvin(kelvin.current) : onColour(colour.current))}
        options={[
          { value: "colour", label: t("lights:solid.colour"), testId: "list-tone-colour" },
          { value: "white", label: t("lights:solid.white"), testId: "list-tone-white" },
        ]}
      />
      {isWhite ? (
        <div className={styles.white}>
          <KelvinSlider kelvin={now.kelvin!} onChange={onKelvin} />
        </div>
      ) : (
        <div className={styles.wheel}>
          <HsvColorPicker compact hideHex hideRecent value={rgbToHex(now)} onChange={pick} ariaLabel={t("common:mode.solidColor")} />
          <div className={styles.recent} role="group" aria-label={t("common:ui.colorPicker.recentColors")}>
            {recent.map((hex) => (
              <button key={hex} type="button" style={{ background: hex }} aria-label={t("common:ui.colorPicker.recentItemAriaLabel", { hex })} title={hex.toUpperCase()} onClick={() => pick(hex)} />
            ))}
          </div>
        </div>
      )}
      <RangeRow
        label={t("common:mode.brightness")}
        valueLabel={(value) => t("common:percent", { value: Math.round(value) })}
        min={0}
        max={100}
        step={1}
        value={level}
        onChange={onLevel}
        testId="list-brightness"
      />
    </div>
  );
}

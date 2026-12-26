import { useTranslation } from "react-i18next";

import { metresText } from "@/features/calibration/model/tapeEntry";
import { lapLeds, litLeds } from "@/features/strips/model/stripLaps";
import { readTape, saidLeds, tapeMetres } from "@/features/strips/model/stripTape";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import type { StripTape } from "@/shared/contracts/strips";
import { RowButton, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

/** Edges a layout lights, for the row's value. */
function edgesOf({ counts }: LedCalibrationConfig): number {
  return Object.values(counts).filter((count) => count > 0).length;
}

interface StripLayoutRowProps {
  /** `null` until its LEDs are set up. */
  layout: LedCalibrationConfig | null;
  tape?: StripTape | null;
  /** The page's amber when nothing before it asks for one. */
  primary: boolean;
  /** The captured display, named when there is more than one: the screen this layout is drawn on. */
  display?: string | null;
  onOpen?: () => void;
}

/** How many LEDs the strip has, along how many edges, whether twice, and what of it is dark; drawn in LED Setup. */
export function StripLayoutRow({ layout, tape: saved = null, primary, display = null, onOpen }: StripLayoutRowProps) {
  const { t } = useTranslation();
  const needsLayout = layout === null;
  const value = () => {
    if (layout === null) return t("device:strip.layoutNone");
    const tape = readTape(saved);
    const again = lapLeds(layout, tape);
    const count = saidLeds(layout.totalLeds, tape);
    const spare = count - litLeds(layout, tape);
    const metres = tapeMetres(count, tape.ledsPerMeter);
    const laid = tape.rows === undefined ? t("device:strip.layoutValue", { count, edges: edgesOf(layout) }) : `${t("roomMap:inspector.usbLeds", { count })} · ${t("calibration:setup.rows", { count: tape.rows })}`;
    const parts = [display, laid, metres !== undefined && `${metresText(metres)} m`, again > 0 && t("calibration:setup.laps"), spare > 0 && t(again > 0 ? "calibration:setup.dark" : "calibration:setup.spare", { count: spare })];
    return parts.filter(Boolean).join(" · ");
  };
  return (
    <SettingRow
      label={t("device:strip.row.layout")}
      value={value()}
      testId="strip-layout"
      control={
        onOpen ? (
          <RowButton primary={primary && needsLayout} onClick={onOpen} data-testid="strip-layout-open">
            {t(needsLayout ? "device:strip.action.setUp" : "device:strip.action.edit")} ›
          </RowButton>
        ) : null
      }
    />
  );
}

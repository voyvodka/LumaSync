import { useTranslation } from "react-i18next";

import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { RowButton, SettingRow } from "@/shared/ui/SettingRow/SettingRow";

/** Edges a layout lights, for the row's value. */
function edgesOf({ counts }: LedCalibrationConfig): number {
  return Object.values(counts).filter((count) => count > 0).length;
}

interface StripLayoutRowProps {
  /** `null` until its LEDs are set up. */
  layout: LedCalibrationConfig | null;
  /** The page's amber when nothing before it asks for one. */
  primary: boolean;
  /** The captured display, named when there is more than one: the screen this layout is drawn on. */
  display?: string | null;
  onOpen?: () => void;
}

/** How many LEDs the strip has and along how many edges; drawn in LED Setup. */
export function StripLayoutRow({ layout, primary, display = null, onOpen }: StripLayoutRowProps) {
  const { t } = useTranslation();
  const needsLayout = layout === null;
  return (
    <SettingRow
      label={t("device:strip.row.layout")}
      value={
        layout === null
          ? t("device:strip.layoutNone")
          : [display, t("device:strip.layoutValue", { count: layout.totalLeds, edges: edgesOf(layout) })]
              .filter(Boolean)
              .join(" · ")
      }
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

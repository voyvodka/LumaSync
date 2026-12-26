import { useTranslation } from "react-i18next";

import { tapeMetres } from "@/features/strips/model/stripTape";
import type { LedChipType } from "@/shared/contracts/device";
import { estimateStripPower } from "../../model/powerEstimate";
import { metresText } from "../../model/tapeEntry";
import { NumberField } from "./NumberField";

interface TotalControlProps {
  /** On the whole strip, lit or left over. */
  leds: number;
  min: number;
  max: number;
  ledsPerMeter: number | undefined;
  /** What a bound WLED panel reports, offered while editing when it differs. */
  knownTotal: number | null;
  chipType: LedChipType;
  /** A changed number, for the edges or for what is left over. */
  onLeds: (leds: number) => void;
  /** A valid number being typed, for the canvas to preview; null when there is none. */
  onPreview: (leds: number | null) => void;
}

/** The strip's LEDs. A new number is shared out over the lit edges, or changes what is left over; the canvas shows it first. */
export function TotalControl({ leds, min, max, ledsPerMeter, knownTotal, chipType, onLeds, onPreview }: TotalControlProps) {
  const { t } = useTranslation();
  const lengthPower = (n: number) => {
    const { watts } = estimateStripPower(n, chipType);
    const metres = tapeMetres(n, ledsPerMeter);
    return metres === undefined ? t("calibration:setup.power", { watts }) : t("calibration:setup.lengthPower", { meters: metresText(metres), watts });
  };

  return (
    <NumberField
      value={leds}
      min={min}
      max={max}
      unit={t("calibration:setup.ledUnit")}
      labels={{
        edit: t("calibration:setup.editTotal", { n: leds }),
        field: t("calibration:setup.totalField"),
        apply: t("calibration:setup.applyTotal"),
        range: t("calibration:setup.range", { min, max }),
      }}
      describe={lengthPower}
      suggestion={knownTotal === null ? null : { value: knownTotal, label: t("calibration:setup.wledTotal", { n: knownTotal }) }}
      onCommit={(n) => onLeds(n)}
      onPreview={onPreview}
    />
  );
}

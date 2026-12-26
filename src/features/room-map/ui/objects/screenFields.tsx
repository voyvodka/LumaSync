import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { setPreference, usePreference } from "@/features/persistence/preferences";
import { SCREEN_ASPECTS, type ScreenAspect, screenHeightPerWidth } from "@/shared/contracts/roomMap";

import { screenDiagonal, type SizeUnit, SIZE_UNITS, widthForDiagonal } from "../../model/screenSize";
import type { Field } from "../dock/card";

/** What a picked style of which nothing is drawn waits for. */
export const STYLE_UNSEEN = {
  desk: "roomMap:inspector.screenStyleUnseen.desk",
  raise: "roomMap:inspector.screenStyleUnseen.raise",
  lower: "roomMap:inspector.screenStyleUnseen.lower",
} as const satisfies Record<string, TranslationKey>;

/** A screen's size as it is sold and its shape, for the followed one and any other monitor. A new shape keeps the
 *  diagonal, and 16:9 is stored as nothing. */
export function useScreenFields({
  width,
  aspect,
  locked,
  testId,
  update,
}: {
  width: number;
  aspect: ScreenAspect;
  locked: boolean;
  testId: string;
  update: (patch: { width: number; screenAspect?: ScreenAspect }, held?: boolean) => void;
}): { size: Field; shape: Field } {
  const { t } = useTranslation();
  const sizeUnit = usePreference("roomMapScreenUnit");
  const unit = SIZE_UNITS[sizeUnit];
  const otherUnit: SizeUnit = sizeUnit === "inch" ? "cm" : "inch";
  const ratio = screenHeightPerWidth(aspect);
  return {
    size: {
      key: "size",
      label: t("roomMap:inspector.screenSizeLabel"),
      kind: "number",
      span: 2,
      rank: 1,
      unit: sizeUnit === "inch" ? "″" : "cm",
      unitSwitch: {
        label: t(otherUnit === "inch" ? "roomMap:inspector.screenSizeToInch" : "roomMap:inspector.screenSizeToCm"),
        onPress: () => void setPreference("roomMapScreenUnit", otherUnit),
      },
      decimals: 0,
      step: 1,
      min: unit.min,
      max: unit.max,
      value: screenDiagonal(width, ratio, sizeUnit),
      disabled: locked,
      testId,
      onCommit: (diagonal, held) => diagonal !== undefined && update({ width: widthForDiagonal(diagonal, ratio, sizeUnit) }, held),
    },
    shape: {
      key: "aspect",
      label: t("roomMap:inspector.screenAspectLabel"),
      kind: "pick",
      span: 2,
      rank: 2,
      value: aspect,
      disabled: locked,
      options: Object.values(SCREEN_ASPECTS).map((value) => ({ value, label: value })),
      onChange: (next) => {
        const to = next as ScreenAspect;
        update({
          width: widthForDiagonal(screenDiagonal(width, ratio, sizeUnit), screenHeightPerWidth(to), sizeUnit),
          screenAspect: to === SCREEN_ASPECTS.R16_9 ? undefined : to,
        });
      },
    },
  };
}

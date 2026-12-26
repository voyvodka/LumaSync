import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { setPreference, usePreference } from "@/features/persistence/preferences";
import { SCREEN_ASPECTS, SCREEN_CURVES, SCREEN_TILT_RANGE, type ScreenAspect, SCREEN_KINDS, type ScreenCurve, type ScreenKind, resolveScreenCurve, screenHeightPerWidth, type ScreenStyle } from "@/shared/contracts/roomMap";

import { screenDiagonal, type SizeUnit, SIZE_UNITS, widthForDiagonal } from "../../model/screenSize";
import { TV_ANCHOR_OBJECT_ID } from "../../model/objectId";
import { standSharedWith } from "../../model/standEdit";
import { pieceNames } from "../../model/objectList";
import type { Field, PickField } from "../dock/card";
import type { CardSource } from "../dock/DockCard";
import { curveUnsaid } from "@/features/room-view/model/furnitureModel";
import { armMates, standsIn } from "@/features/room-view/model/screenHold";
import { FOLLOWED, sharesStand } from "@/features/room-view/model/sharedStand";
import { ModelGrid, modelGridWidth } from "./ModelGrid";
import { screenPicture } from "./pictures";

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
  kind,
  curve,
  tilt,
  locked,
  testId,
  update,
}: {
  width: number;
  aspect: ScreenAspect;
  kind: ScreenKind;
  curve: unknown;
  tilt: number;
  locked: boolean;
  testId: string;
  update: (patch: { width?: number; screenAspect?: ScreenAspect; screenCurve?: ScreenCurve; screenTilt?: number }, held?: boolean) => void;
}): { size: Field; shape: Field; bend: Field; lean: Field } {
  const bent = curveUnsaid(kind, aspect);
  const shown = resolveScreenCurve(curve) ?? bent;
  // A TV is sold flat or with the one bend, which is what either word means of one.
  const curves = kind === SCREEN_KINDS.TV ? [SCREEN_CURVES.FLAT, SCREEN_CURVES.SLIGHT] : Object.values(SCREEN_CURVES);
  const curveNow = curves.find((one) => one === shown) ?? SCREEN_CURVES.SLIGHT;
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
    bend: {
      key: "curve",
      label: t("roomMap:inspector.screenCurveLabel"),
      kind: "pick",
      span: 2,
      rank: 3,
      value: curveNow,
      disabled: locked,
      testId: `${testId}-curve`,
      options: curves.map((value) => ({ value, label: t(`roomMap:inspector.screenCurve.${value}`) })),
      panel: (pick) => <ModelGrid models={curves.map((value) => ({ value, name: t(`roomMap:inspector.screenCurve.${value}`), picture: screenPicture(value) }))} picked={curveNow} onPick={(next) => pick(next ?? curveNow)} />,
      panelWidth: modelGridWidth(curves.length),
      onChange: (next) => update({ screenCurve: next === bent ? undefined : (next as ScreenCurve) }),
    },
    lean: {
      key: "tilt",
      label: t("roomMap:inspector.screenTiltLabel"),
      kind: "number",
      span: 2,
      rank: 3,
      unit: "°",
      decimals: 0,
      step: 1,
      min: SCREEN_TILT_RANGE[0],
      max: SCREEN_TILT_RANGE[1],
      value: tilt,
      disabled: locked,
      onCommit: (next, held) => next !== undefined && update({ screenTilt: next === 0 ? undefined : next }, held),
    },
  };
}

/** What holds a monitor, by pictures of it from behind. */
export function standPanel(t: TFunction, styles: readonly ScreenStyle[], picked: ScreenStyle): Pick<PickField, "panel" | "panelWidth"> {
  return {
    panel: (pick) => <ModelGrid models={styles.map((value) => ({ value, name: t(`roomMap:inspector.screenStyle.${value}`), picture: screenPicture(value) }))} picked={picked} onPick={(next) => pick(next ?? picked)} />,
    panelWidth: modelGridWidth(styles.length),
  };
}

const EMPTY = "empty";

/** Who is on the other arm of a two-arm stand; nothing for one held another way. */
export function otherArm(t: TFunction, { config, actions }: CardSource, key: string, style: ScreenStyle, locked: boolean): Field[] {
  if (!sharesStand(style)) return [];
  const names = pieceNames(config, t);
  const nameOf = (mate: string) => names.get(mate === FOLLOWED ? TV_ANCHOR_OBJECT_ID : mate)!;
  const held = standsIn(config).get(key)?.other ?? null;
  return [
    {
      key: "otherArm",
      label: t("roomMap:inspector.otherArmLabel"),
      kind: "pick",
      span: 3,
      rank: 3,
      value: held ?? EMPTY,
      disabled: locked,
      testId: "other-arm",
      options: [{ value: EMPTY, label: t("roomMap:inspector.otherArmEmpty") }, ...armMates(config, key).map((mate) => ({ value: mate, label: nameOf(mate) }))],
      onChange: (next) => actions.onUpdateStands(standSharedWith(config, key, next === EMPTY ? null : next)),
    },
  ];
}

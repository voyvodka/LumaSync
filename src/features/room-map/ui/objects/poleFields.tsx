import type { TFunction } from "i18next";

import { resolveStripDensity, resolveStripMountHeight, resolveStripWrap, type StripWrap, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { roundTo } from "@/shared/lib/math";

import { POLE_SIZE_M, type StripCoil } from "../../model/stripWrap";
import type { Field } from "../dock/card";
import styles from "../dock/CardParts.module.css";

/** A wound strip's own values: where it starts, its pole or the column it is round, its turns, and how high it
 *  goes where its tape's length does not say. */
export function poleFields(t: TFunction, strip: UsbStripPlacement, coil: StripCoil, locked: boolean, update: (patch: Partial<UsbStripPlacement>, held?: boolean) => void): Field[] {
  const wrap = resolveStripWrap(strip)!;
  const wind = (patch: Partial<StripWrap>, held?: boolean) => update({ wrap: { ...wrap, ...patch } }, held);
  return [
    {
      key: "height",
      label: t("roomMap:inspector.usbStartHeightLabel"),
      hint: t("roomMap:inspector.usbWoundStartHint"),
      kind: "height",
      span: 4,
      narrow: 3,
      rank: 1,
      value: coil.start,
      ...coil.startRange,
      disabled: locked,
      fallback: { inUse: resolveStripMountHeight(strip) === undefined, onRestore: (held) => update({ mountHeightMeters: null }, held) },
      onChange: (mountHeightMeters, { held }) => update({ mountHeightMeters }, held),
    },
    coil.pole.column === null
      ? {
          key: "pole",
          label: t("roomMap:inspector.usbPoleSizeLabel"),
          hint: t("roomMap:inspector.usbPoleSizeHint"),
          kind: "number",
          span: 2,
          rank: 1,
          unit: "cm",
          decimals: 0,
          step: 1,
          min: POLE_SIZE_M.min * 100,
          max: POLE_SIZE_M.max * 100,
          value: wrap.diameterMeters * 100,
          disabled: locked,
          onCommit: (cm, held) => cm !== undefined && wind({ diameterMeters: cm / 100 }, held),
        }
      : {
          key: "pole",
          label: t("roomMap:inspector.usbWoundLabel"),
          hint: t("roomMap:inspector.usbPoleSizeHint"),
          kind: "node",
          span: 3,
          rank: 1,
          node: <span className={styles.plain}>{t("roomMap:inspector.usbRoundColumn")}</span>,
        },
    {
      key: "turns",
      label: t("roomMap:inspector.usbTurnsLabel"),
      hint: t("roomMap:inspector.usbTurnsHint"),
      kind: "number",
      span: 2,
      rank: 1,
      decimals: 1,
      step: 0.5,
      ...coil.turnsRange,
      value: coil.turns,
      disabled: locked,
      onCommit: (turns, held) => turns !== undefined && wind({ turns }, held),
    },
    ...(resolveStripDensity(strip) === undefined
      ? [
          {
            key: "climb",
            label: t("roomMap:inspector.usbClimbLabel"),
            hint: t("roomMap:inspector.usbClimbHint"),
            kind: "number",
            span: 2,
            rank: 1,
            unit: "m",
            min: 0.05,
            max: roundTo(coil.startRange.max + coil.climb - coil.startRange.min, 2),
            value: coil.climb,
            disabled: locked,
            onCommit: (riseMeters, held) => riseMeters !== undefined && wind({ riseMeters }, held),
          } satisfies Field,
        ]
      : []),
  ];
}

import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import type { LedSegmentKey } from "@/shared/contracts/calibration";

import { isSameReach, type LightParts, partsIn, type Reach } from "../../model/lightParts";

export const SIDE_KEY = {
  top: "roomMap:view.list.sides.top",
  right: "roomMap:view.list.sides.right",
  bottom: "roomMap:view.list.sides.bottom",
  left: "roomMap:view.list.sides.left",
} as const satisfies Record<LedSegmentKey, TranslationKey>;

/** What of a light is meant, in a word: a side by its name, else from which LED or zone to which. */
export function reachName(parts: LightParts, reach: Reach, t: TFunction): string {
  const side = parts.sides.find((one) => isSameReach(one, reach));
  if (side) return typeof side.name === "number" ? t(parts.isZoned ? "roomMap:view.list.zone" : "roomMap:view.list.row", { number: side.name }) : t(SIDE_KEY[side.name]);
  const { first, last } = partsIn(reach, parts);
  return t(parts.isZoned ? "roomMap:view.list.zonesOf" : "roomMap:view.list.ledsOf", { from: first + 1, to: last + 1 });
}

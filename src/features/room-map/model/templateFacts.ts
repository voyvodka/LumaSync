import type { TFunction } from "i18next";

import { type RoomMapConfig, resolveScreenAspect, screenHeightPerWidth } from "@/shared/contracts/roomMap";
import { formatNumber } from "@/shared/lib/formatNumber";

import { screenDiagonal } from "./screenSize";

export function templateFacts(config: RoomMapConfig, t: TFunction, language: string | undefined): string {
  const metres = (m: number) => formatNumber(m, 1, { least: 0, language });
  const w = metres(config.dimensions.widthMeters);
  const d = metres(config.dimensions.depthMeters);
  const tv = config.tvAnchor;
  if (!tv) return t("roomMap:templates.facts", { w, d });
  const inch = Math.round(screenDiagonal(tv.width, screenHeightPerWidth(resolveScreenAspect(tv.screenAspect)), "inch"));
  return t("roomMap:templates.factsScreen", { w, d, inch });
}

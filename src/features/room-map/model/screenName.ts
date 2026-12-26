// What the screen is called wherever it is named: a monitor is drawn as one, so it is not called a TV.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { screenKindOf } from "@/features/room-view/model/furnitureModel";
import type { RoomMapConfig, ScreenKind, TvAnchorPlacement } from "@/shared/contracts/roomMap";

const SCREEN_NAME = {
  tv: "roomMap:objectPanel.tvLabel",
  monitor: "roomMap:inspector.screenKind.monitor",
} as const satisfies Record<ScreenKind, TranslationKey>;

export const screenKindName = (kind: ScreenKind, t: TFunction): string => t(SCREEN_NAME[kind]);

/** The name the user gave it, or null: a file may hold anything there. */
export function screenOwnName(tv: TvAnchorPlacement | undefined): string | null {
  const label: unknown = tv?.label;
  return (typeof label === "string" && label.trim()) || null;
}

export const screenName = (config: RoomMapConfig, t: TFunction): string => screenOwnName(config.tvAnchor) ?? screenKindName(screenKindOf(config), t);

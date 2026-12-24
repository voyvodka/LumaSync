// What the screen is called wherever it is named: a monitor is drawn as one, so it is not called a TV.
import type { TFunction } from "i18next";

import type { TranslationKey } from "@/features/i18n/catalogue";
import { screenKindOf } from "@/features/room-view/model/furnitureModel";
import type { RoomMapConfig, ScreenKind } from "@/shared/contracts/roomMap";

const SCREEN_NAME = {
  tv: "roomMap:objectPanel.tvLabel",
  monitor: "roomMap:inspector.screenKind.monitor",
} as const satisfies Record<ScreenKind, TranslationKey>;

export const screenKindName = (kind: ScreenKind, t: TFunction): string => t(SCREEN_NAME[kind]);

export const screenName = (config: RoomMapConfig, t: TFunction): string => screenKindName(screenKindOf(config), t);

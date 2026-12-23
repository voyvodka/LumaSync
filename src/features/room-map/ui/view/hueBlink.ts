import type { TFunction } from "i18next";

import { HUE_IDENTIFY_STATUS } from "@/shared/contracts/hue";

import type { HueIdentify } from "../../state/useHueIdentify";
import type { Main } from "../dock/card";

export interface BlinkTarget {
  /** The room map's object id. */
  id: string;
  /** The bridge's lights behind it. */
  lightIds: readonly string[];
  /** The bridge no longer reports it in this area. */
  ghost: boolean;
}

/** Whether a light can be blinked now and how the last try went, one answer for View and Edit. */
export interface Blink {
  busy: boolean;
  /** Why it cannot be blinked, or null when it can. */
  blocked: string | null;
  failure: string | null;
  onPress: () => void;
}

export function hueBlink(
  identify: HueIdentify,
  target: BlinkTarget,
  { canIdentify, hueStreaming }: { canIdentify: boolean; hueStreaming: boolean },
  t: TFunction,
): Blink {
  const failed = identify.failure?.id === target.id ? identify.failure.code : null;
  return {
    busy: identify.busyId === target.id,
    blocked: target.ghost
      ? t("roomMap:inspector.hueGhostShort")
      : target.lightIds.length === 0
        ? t("roomMap:view.identifyUnmatched")
        : !canIdentify
          ? t("roomMap:view.identifyUnavailable")
          : hueStreaming
            ? t("hue:channelMap.identifyBlocked")
            : null,
    failure:
      failed === null
        ? null
        : failed === HUE_IDENTIFY_STATUS.BLOCKED_STREAMING
          ? t("hue:channelMap.identifyBlocked")
          : failed === HUE_IDENTIFY_STATUS.PARTIAL
            ? t("hue:channelMap.identifyPartial")
            : t("hue:channelMap.identifyFailed"),
    onPress: () => identify.identify(target.id, target.lightIds),
  };
}

export function blinkMain(blink: Blink, t: TFunction, icon: Main["icon"]): Main {
  return {
    label: blink.busy ? t("hue:channelMap.identifying") : t("roomMap:view.identify"),
    icon,
    busy: blink.busy,
    disabled: blink.blocked !== null,
    title: blink.blocked ?? t("roomMap:view.identifyHint"),
    testId: "dock-blink",
    onPress: blink.onPress,
  };
}

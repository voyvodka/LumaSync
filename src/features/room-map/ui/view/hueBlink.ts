import type { TFunction } from "i18next";

import { FLASH_PROBLEM_KEYS } from "@/features/device/state/stripFlash";
import { HUE_IDENTIFY_STATUS, HUE_RUNTIME_STATUS } from "@/shared/contracts/hue";

import type { HueIdentify } from "../../state/useHueIdentify";
import type { StripBlink } from "../../state/useStripBlink";
import type { LightNow } from "../../state/useUsbStripStatus";
import type { Card, Main } from "../dock/card";

export interface BlinkTarget {
  /** The room map's object id. */
  id: string;
  /** The bridge's lights behind it. */
  lightIds: readonly string[];
  /** The bridge no longer reports it in this area. */
  ghost: boolean;
  /** The bridge's list has not been read, so which lights are behind it is not known. */
  unread: boolean;
  /** Of another brand, and how that light is: it blinks by itself. */
  now?: LightNow;
}

/** Whether a light can be blinked and how the last try went, one answer for View and Edit. A running
 *  stream blinks its own lights, so it is no reason to hold the button; what it cannot reach it refuses. */
export interface Blink {
  busy: boolean;
  /** Why it cannot be blinked, or null when it can. */
  blocked: string | null;
  failure: string | null;
  /** The failure is that only some of its bulbs blinked. */
  partial?: boolean;
  onPress: () => void;
}

/** Of a light that blinks by itself: a strip, or one of another brand. */
export function lightBlink(blink: StripBlink, id: string, now: LightNow, t: TFunction): Blink {
  const failure = blink.failure?.id === id ? blink.failure.outcome : null;
  return {
    busy: blink.busyId === id,
    blocked: now.status === "connected" ? null : t(now.off ? "roomMap:view.blinkOff" : "roomMap:view.blinkOffline"),
    failure: failure === null ? null : t(FLASH_PROBLEM_KEYS[failure]),
    onPress: () => void blink.blink(id, now.id),
  };
}

export function hueBlink(
  identify: HueIdentify,
  target: BlinkTarget,
  canIdentify: boolean,
  t: TFunction,
): Blink {
  const failed = identify.failure?.id === target.id ? identify.failure.code : null;
  return {
    busy: identify.busyId === target.id,
    blocked: target.ghost
      ? t("roomMap:inspector.hueGhostShort")
      : target.lightIds.length === 0
        ? t(!target.unread ? "roomMap:view.identifyUnmatched" : canIdentify ? "roomMap:view.identifyUnread" : "roomMap:view.identifyUnavailable")
        : canIdentify
          ? identify.busyId !== null && identify.busyId !== target.id
            ? t("roomMap:view.identifyOther")
            : null
          : t("roomMap:view.identifyUnavailable"),
    failure:
      failed === null
        ? null
        : failed === HUE_IDENTIFY_STATUS.BLOCKED_STREAMING
          ? t("hue:channelMap.identifyBlocked")
          : failed === HUE_IDENTIFY_STATUS.PARTIAL
            ? t("hue:channelMap.identifyPartial")
            : failed === HUE_RUNTIME_STATUS.AUTH_INVALID_RE_PAIR_REQUIRED
              ? t("roomMap:view.identifyRepair")
              : t("hue:channelMap.identifyFailed"),
    partial: failed === HUE_IDENTIFY_STATUS.PARTIAL,
    onPress: () => identify.identify(target.id, target.lightIds),
  };
}

/** How a card's own state line says that a blink went wrong; null when none did. */
export function blinkStatus(blink: Blink | null, t: TFunction): Card["status"] {
  if (!blink?.failure) return null;
  return { text: blink.partial ? t("roomMap:view.blinkPartial") : t("roomMap:view.blinkFailed"), warn: true, title: blink.failure };
}

export function blinkMain(blink: Blink, t: TFunction, icon: Main["icon"]): Main {
  const words = [t("roomMap:view.identify"), t("hue:channelMap.identifying")] as const;
  return {
    label: blink.busy ? words[1] : words[0],
    otherLabel: blink.busy ? words[0] : words[1],
    icon,
    busy: blink.busy,
    disabled: blink.blocked !== null,
    title: blink.blocked ?? t("roomMap:view.identifyHint"),
    testId: "dock-blink",
    onPress: blink.onPress,
  };
}

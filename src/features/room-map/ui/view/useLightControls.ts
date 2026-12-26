import type { TFunction } from "i18next";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { FLASH_PROBLEM_KEYS } from "@/features/device/state/stripFlash";
import { useOptionalLightingActions, useOptionalLightingState } from "@/features/mode/state/lightingControl";

import type { HueChannelPlacement } from "@/shared/contracts/roomMap";

import type { ListedLight } from "../../model/lightList";
import { parseObjectId } from "../../model/objectId";
import type { HueIdentify } from "../../state/useHueIdentify";
import type { StripBlink } from "../../state/useStripBlink";
import { awayWordOf, type LightNow } from "../../state/useUsbStripStatus";
import { type Blink, hueBlink } from "./hueBlink";

export interface LightSwitch {
  on: boolean;
  busy: boolean;
  /** Said where one switch has more than this light. */
  hint: string | null;
  onChange: (on: boolean) => void;
}

export interface OnScreenPress {
  /** What keeps it from being set, or null. */
  blocked: string | null;
  onPress: () => void;
}

export function onScreenPress(now: LightNow, t: TFunction, onPress: () => void): OnScreenPress {
  const away = awayWordOf(now);
  return { blocked: now.off ? t("hue:look.turnOnFirst") : away && t(away), onPress };
}

/** What can be done with a light where it is shown, in the dock's card and under the list. */
export interface LightControls {
  blink: Blink;
  /** `null` for one that has none, and whose way on is its page on Devices. */
  turn: LightSwitch | null;
  /** Sets which part of the picture it takes its colour from, on the real screen: a Hue lamp's alone. */
  onScreen: OnScreenPress | null;
}

/** A Hue light blinks through the bridge and is on with all of Hue; a strip flashes white and has a switch of its own. */
export interface LightControlSources {
  identify: HueIdentify;
  blink: StripBlink;
  canIdentify: boolean;
  /** `null` where nothing can be set on the screen. */
  setOnScreen: ((channelId: number) => void) | null;
  channels: readonly HueChannelPlacement[];
}

export function useLightControls({ identify, blink, canIdentify, setOnScreen, channels }: LightControlSources): (one: ListedLight) => LightControls {
  const { t } = useTranslation();
  const actions = useOptionalLightingActions();
  const busy = useOptionalLightingState((state) => state?.isModeTransitioning ?? false);
  return useCallback(
    ({ id, light, lightId, group, now }) => {
      const ref = group === "hue" && !light.ghost ? parseObjectId(id) : null;
      const channelId = ref?.kind === "hue" ? channels.find((one) => one.channelIndex === ref.channelIndex)?.channelId : null;
      const failure = blink.failure?.id === id ? blink.failure.outcome : null;
      return {
        blink:
          group === "hue"
            ? hueBlink(identify, light, canIdentify, t)
            : {
                busy: blink.busyId === id,
                blocked: now.status === "connected" ? null : t(now.off ? "roomMap:view.blinkOff" : "roomMap:view.blinkOffline"),
                failure: failure === null ? null : t(FLASH_PROBLEM_KEYS[failure]),
                onPress: () => void blink.blink(id, now.id),
              },
        turn:
          now.on === null || lightId === null || actions === null
            ? null
            : {
                on: now.on,
                busy,
                hint: group === "hue" ? t("roomMap:view.list.hueTogether") : null,
                onChange: (on) => void actions.switchLight({ id: lightId }, on),
              },
        onScreen: setOnScreen && channelId != null ? onScreenPress(now, t, () => setOnScreen(channelId)) : null,
      };
    },
    [t, actions, busy, identify, blink, canIdentify, setOnScreen, channels],
  );
}

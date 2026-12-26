import { useCallback } from "react";
import { useTranslation } from "react-i18next";

import { FLASH_PROBLEM_KEYS } from "@/features/device/state/stripFlash";
import { useOptionalLightingActions, useOptionalLightingState } from "@/features/mode/state/lightingControl";

import type { ListedLight } from "../../model/lightList";
import type { HueIdentify } from "../../state/useHueIdentify";
import type { StripBlink } from "../../state/useStripBlink";
import { type Blink, hueBlink } from "./hueBlink";

export interface LightSwitch {
  on: boolean;
  busy: boolean;
  /** Said where one switch has more than this light. */
  hint: string | null;
  onChange: (on: boolean) => void;
}

/** What can be done with a light where it is shown, in the dock's card and under the list. */
export interface LightControls {
  blink: Blink;
  /** `null` for one that has none, and whose way on is its page on Devices. */
  turn: LightSwitch | null;
}

/** A Hue light blinks through the bridge and is on with all of Hue; a strip flashes white and has a switch of its own. */
export function useLightControls({ identify, blink, canIdentify }: { identify: HueIdentify; blink: StripBlink; canIdentify: boolean }): (one: ListedLight) => LightControls {
  const { t } = useTranslation();
  const actions = useOptionalLightingActions();
  const busy = useOptionalLightingState((state) => state?.isModeTransitioning ?? false);
  return useCallback(
    ({ id, light, lightId, group, now }) => {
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
      };
    },
    [t, actions, busy, identify, blink, canIdentify],
  );
}

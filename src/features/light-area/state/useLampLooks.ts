import { useCallback, useMemo } from "react";

import { useHueLampFamilies } from "@/features/room-map/state/useHueLampFamilies";
import { useRoomLights } from "@/features/room-view/state/useRoomLights";
import { useWindowPresence } from "@/features/shell/windowVisibility";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { OnScreenLamp } from "@/shared/contracts/onScreen";

import { asksOf } from "../model/lampParts";
import { setOnScreen, useCanSetOnScreen } from "./onScreenStore";
import type { ListenLampColours } from "./useOnScreenColours";
import { type LightAreas, useLightAreas } from "./useLightAreas";

export interface LampLooks {
  areas: LightAreas | null;
  /** The lamps' colours as they are now, while they have any. */
  listen: ListenLampColours;
  /** On the real screen; `null` where that is not to be had, and the drawing on the page is dragged instead. */
  setOnScreen: ((lamp: number, lamps: OnScreenLamp[]) => Promise<void>) | null;
}

/** Where the area's lamps look and what colour they have. `isLit`: the lamps are lit and their page is on screen. */
export function useLampLooks(areaId: string | undefined, channels: readonly HueAreaChannelInfo[], isLit: boolean): LampLooks {
  const { families: fixtures } = useHueLampFamilies(channels);
  const lights = useMemo(() => asksOf(channels, fixtures), [channels, fixtures]);
  const areas = useLightAreas(areaId, lights);
  const isSeen = useWindowPresence() === "visible";
  const { listen } = useRoomLights(isLit && isSeen && channels.length > 0);
  const canSet = useCanSetOnScreen();
  const open = useCallback(
    async (channelId: number, lamps: OnScreenLamp[]) => {
      if (areaId) await setOnScreen({ show: "area", areaId, channelId, lamps, lights });
    },
    [areaId, lights],
  );
  return { areas, listen, setOnScreen: canSet ? open : null };
}

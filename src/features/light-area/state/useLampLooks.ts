import { useCallback, useMemo } from "react";

import { listenToList } from "@/features/looks/state/liveColours";
import { useHueLampFamilies } from "@/features/room-map/state/useHueLampFamilies";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueFixture } from "@/shared/contracts/roomMap";
import type { OnScreenLamp } from "@/shared/contracts/onScreen";

import { asksOf } from "../model/lampParts";
import { setOnScreen, useCanSetOnScreen } from "./onScreenStore";
import type { ListenLampColours } from "./useOnScreenColours";
import { type LightAreas, useLightAreas } from "./useLightAreas";

export interface LampLooks {
  areas: LightAreas | null;
  /** What the bridge says each channel's lamp is, by its index. */
  families: ReadonlyMap<number, HueFixture>;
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
  const listen = useCallback<ListenLampColours>((draw) => (isLit ? listenToList(draw) : () => {}), [isLit]);
  const canSet = useCanSetOnScreen();
  const open = useCallback(
    async (channelId: number, lamps: OnScreenLamp[]) => {
      if (areaId) await setOnScreen({ show: "area", areaId, channelId, lamps, lights });
    },
    [areaId, lights],
  );
  return { areas, families: fixtures, listen, setOnScreen: canSet ? open : null };
}

import { useCallback, useMemo } from "react";

import { useHueLampFamilies } from "@/features/room-map/state/useHueLampFamilies";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueFixture } from "@/shared/contracts/roomMap";
import type { OnScreenLamp } from "@/shared/contracts/onScreen";

import { asksOf } from "../model/lampParts";
import { setOnScreen, useCanSetOnScreen } from "./onScreenStore";
import { type LightAreas, useLightAreas } from "./useLightAreas";

export interface LampLooks {
  areas: LightAreas | null;
  /** What the bridge says each channel's lamp is, by its index. */
  families: ReadonlyMap<number, HueFixture>;
  /** On the real screen; `null` where that is not to be had, on Linux and on an older Windows. */
  setOnScreen: ((lamp: number, lamps: OnScreenLamp[]) => Promise<void>) | null;
}

/** What the area's lamps are and where they look. */
export function useLampLooks(areaId: string | undefined, channels: readonly HueAreaChannelInfo[]): LampLooks {
  const { families: fixtures } = useHueLampFamilies(channels);
  const lights = useMemo(() => asksOf(channels, fixtures), [channels, fixtures]);
  const areas = useLightAreas(areaId, lights);
  const canSet = useCanSetOnScreen();
  const open = useCallback(
    async (channelId: number, lamps: OnScreenLamp[]) => {
      if (areaId) await setOnScreen({ show: "area", areaId, channelId, lamps, lights });
    },
    [areaId, lights],
  );
  return { areas, families: fixtures, setOnScreen: canSet ? open : null };
}

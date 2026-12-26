import { useCallback } from "react";

import { asksOf, lampsOf } from "@/features/light-area/model/lampParts";
import { setOnScreen, useCanSetOnScreen } from "@/features/light-area/state/onScreenStore";
import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import type { HueChannelPlacement, HueFixture } from "@/shared/contracts/roomMap";

import type { LightNames } from "../model/lightNames";

export interface LampOnScreenSources {
  areaId: string | null;
  areaChannels: readonly HueAreaChannelInfo[];
  /** The area's lamps as they stand in the room. */
  placed: readonly HueChannelPlacement[];
  families: ReadonlyMap<number, HueFixture>;
  names: LightNames;
}

/** Sets a lamp of the area on the real screen, for both faces of the room. `null` where that is not to be had. */
export function useLampOnScreen({ areaId, areaChannels, placed, families, names }: LampOnScreenSources): ((channelId: number) => void) | null {
  const canSet = useCanSetOnScreen();
  const set = useCallback(
    (channelId: number) => {
      if (areaId === null) return;
      const lamps = lampsOf(areaChannels).map((parts) => {
        const [first] = parts;
        const light = placed.find((one) => one.channelId === first.channelId) ?? { channelIndex: first.index, channelId: first.channelId };
        return { name: names.lamp(light), channelIds: parts.map((part) => part.channelId) };
      });
      void setOnScreen({ show: "area", areaId, channelId, lamps, lights: asksOf(areaChannels, families) });
    },
    [areaId, areaChannels, placed, families, names],
  );
  return canSet && areaId !== null ? set : null;
}

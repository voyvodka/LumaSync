import { useCallback } from "react";

import { setOnScreen, useCanSetOnScreen } from "@/features/light-area/state/onScreenStore";

import { areaOnScreen, type LampSources } from "./lampsOnScreen";

/** Sets a lamp of the area on the real screen, for both faces of the room. `null` where that is not to be had. */
export function useLampOnScreen({ areaId, areaChannels, placed, families, names }: LampSources & { areaId: string | null }): ((channelId: number) => void) | null {
  const canSet = useCanSetOnScreen();
  const set = useCallback(
    (channelId: number) => {
      if (areaId !== null) void setOnScreen(areaOnScreen(areaId, channelId, { areaChannels, placed, families, names }));
    },
    [areaId, areaChannels, placed, families, names],
  );
  return canSet && areaId !== null ? set : null;
}

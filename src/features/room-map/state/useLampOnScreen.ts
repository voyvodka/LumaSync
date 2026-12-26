import { useCallback } from "react";

import { setOnScreen, useCanSetOnScreen } from "@/features/light-area/state/onScreenStore";

import { brandOf } from "../model/brandLamps";
import { areaOnScreen, canLook, type LampSources, type SetLampOnScreen } from "./lampsOnScreen";

/** Sets a lamp of the area, or one of another brand, on the real screen, for both faces of the room. `null` where that is not to be had. */
export function useLampOnScreen({ areaId, areaChannels, placed, families, names }: LampSources & { areaId: string | null }): SetLampOnScreen | null {
  const canSet = useCanSetOnScreen();
  const set = useCallback(
    (lamp: Parameters<SetLampOnScreen>[0]) => {
      void setOnScreen(areaOnScreen(areaId ?? "", lamp, { areaChannels, placed, families, names }));
    },
    [areaId, areaChannels, placed, families, names],
  );
  return canSet && (areaId !== null || placed.some((lamp) => brandOf(lamp) !== null && canLook(lamp))) ? set : null;
}

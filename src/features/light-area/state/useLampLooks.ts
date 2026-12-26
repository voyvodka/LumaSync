import type { HueAreaChannelInfo } from "@/shared/contracts/hue";
import { useHueLampFamilies } from "@/features/room-map/state/useHueLampFamilies";
import { type RoomLights, useRoomLights } from "@/features/room-view/state/useRoomLights";
import { useWindowPresence } from "@/features/shell/windowVisibility";

import { type LightAreas, useLightAreas } from "./useLightAreas";

export interface LampLooks {
  areas: LightAreas | null;
  /** The lamps' colours as they are now, while they have any. */
  listen: RoomLights["listen"];
}

/** Where the area's lamps look and what colour they have. `isLit`: the lamps are lit and their page is on screen. */
export function useLampLooks(areaId: string | undefined, channels: readonly HueAreaChannelInfo[], isLit: boolean): LampLooks {
  const areas = useLightAreas(areaId, channels, useHueLampFamilies(channels));
  const isSeen = useWindowPresence() === "visible";
  const { listen } = useRoomLights(isLit && isSeen && channels.length > 0);
  return { areas, listen };
}

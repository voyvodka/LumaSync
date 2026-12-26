import { isSameHueChannel, resolveHueLookAt, type RoomMapConfig } from "@/shared/contracts/roomMap";

import type { NumberedLights } from "./hueLightNumbers";

/** Where the file has each light look, over the room on screen: it is set outside the editor, while the editor may
 *  hold edits nobody has saved. */
export const looksOnFile =
  (stored: RoomMapConfig) =>
  (room: RoomMapConfig): NumberedLights<RoomMapConfig> => {
    let isNew = false;
    const hueChannels = room.hueChannels.map((light) => {
      const saved = stored.hueChannels.find((one) => isSameHueChannel(one, light));
      if (!saved || JSON.stringify(resolveHueLookAt(saved)) === JSON.stringify(resolveHueLookAt(light))) return light;
      isNew = true;
      return { ...light, lookAt: resolveHueLookAt(saved) ?? null };
    });
    return { room: isNew ? { ...room, hueChannels } : room, moved: false };
  };

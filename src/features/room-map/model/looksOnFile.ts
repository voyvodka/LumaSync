import { isSameHueChannel, resolveHueLookAt, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { brandLampsOf } from "./brandLamps";
import type { NumberedLights } from "./hueLightNumbers";

/** `structures` with each lamp looking where `from` has it look; the same list where it does. */
export function lampLooksOf(from: Pick<RoomMapConfig, "structures">, structures: RoomMapConfig["structures"]): RoomMapConfig["structures"] {
  const said = new Map(brandLampsOf(from).map((lamp) => [lamp.id, resolveHueLookAt(lamp)]));
  const own = new Set<unknown>(brandLampsOf({ structures }).filter((lamp) => said.has(lamp.id) && JSON.stringify(said.get(lamp.id)) !== JSON.stringify(resolveHueLookAt(lamp))));
  return own.size === 0 ? structures : structures!.map((entry) => (own.has(entry) ? { ...entry, lookAt: said.get(entry.id) } : entry));
}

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
    const structures = lampLooksOf(stored, room.structures);
    return { room: isNew || structures !== room.structures ? { ...room, hueChannels, structures } : room, moved: false };
  };

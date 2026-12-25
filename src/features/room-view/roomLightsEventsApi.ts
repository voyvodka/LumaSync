import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { ROOM_LIGHTS_EVENTS, type RoomLightsLayout } from "@/shared/contracts/roomLights";

export type { UnlistenFn };

export function listenRoomLightsLayout(handler: (layout: RoomLightsLayout) => void): Promise<UnlistenFn> {
  return listen<RoomLightsLayout>(ROOM_LIGHTS_EVENTS.LAYOUT, (event) => handler(event.payload));
}

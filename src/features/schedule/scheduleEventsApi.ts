import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { LIGHT_SCHEDULE_EVENTS, type LightScheduleSnapshot } from "@/shared/contracts/lightSchedule";

export function listenLightScheduleChanged(handler: (snapshot: LightScheduleSnapshot) => void): Promise<UnlistenFn> {
  return listen<LightScheduleSnapshot>(LIGHT_SCHEDULE_EVENTS.CHANGED, (event) => handler(event.payload));
}

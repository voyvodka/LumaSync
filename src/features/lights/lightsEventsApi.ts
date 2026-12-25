import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { LIGHTS_EVENTS, type LightsSnapshot } from "@/shared/contracts/lights";

export function listenLightsChanged(handler: (snapshot: LightsSnapshot) => void): Promise<UnlistenFn> {
  return listen<LightsSnapshot>(LIGHTS_EVENTS.CHANGED, (event) => handler(event.payload));
}

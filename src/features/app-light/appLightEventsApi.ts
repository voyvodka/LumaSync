import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { APP_LIGHT_EVENTS, type AppLightsSnapshot } from "@/shared/contracts/appLight";

export function listenAppLightsChanged(handler: (snapshot: AppLightsSnapshot) => void): Promise<UnlistenFn> {
  return listen<AppLightsSnapshot>(APP_LIGHT_EVENTS.CHANGED, (event) => handler(event.payload));
}

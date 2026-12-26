import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { ON_SCREEN_EVENTS, type LatencyResult, type OnScreenSession } from "@/shared/contracts/onScreen";

export const listenOnScreen = (handler: (session: OnScreenSession) => void): Promise<UnlistenFn> =>
  listen<OnScreenSession>(ON_SCREEN_EVENTS.SESSION, (event) => handler(event.payload));

export const listenDelay = (handler: (result: LatencyResult) => void): Promise<UnlistenFn> =>
  listen<LatencyResult>(ON_SCREEN_EVENTS.DELAY, (event) => handler(event.payload));

import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { DISPLAY_EVENTS, type DisplaySnapshot } from "@/shared/contracts/display";

export type { UnlistenFn };

export function listenDisplaysChanged(handler: (snapshot: DisplaySnapshot) => void): Promise<UnlistenFn> {
  return listen<DisplaySnapshot>(DISPLAY_EVENTS.CHANGED, (event) => handler(event.payload));
}

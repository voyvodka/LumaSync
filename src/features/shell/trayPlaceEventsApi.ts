import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { SHELL_EVENTS, type TrayPlace } from "@/shared/contracts/shell";

/** The tray's line that says what is wrong was pressed. */
export function listenTrayPlace(handler: (place: TrayPlace) => void): Promise<UnlistenFn> {
  return listen<TrayPlace>(SHELL_EVENTS.GO_TO, (event) => handler(event.payload));
}

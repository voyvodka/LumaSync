import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { SHELL_EVENTS, type BesideNews } from "@/shared/contracts/shell";

/** The compact window beside the tray icon is asked for, over, or an ordinary one from now on. */
export function listenBeside(handler: (news: BesideNews) => void): Promise<UnlistenFn> {
  return listen<BesideNews>(SHELL_EVENTS.BESIDE, (event) => handler(event.payload));
}

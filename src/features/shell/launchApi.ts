import { SHELL_COMMANDS, type LaunchContext } from "@/shared/contracts/shell";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

// Read as `| undefined`: a mocked or older backend answers nothing, and the
// read must survive it. Each export names the command itself, so
// scripts/verify/window-grants.mjs attributes it to the export that invokes it.

/** Where a launch puts the window: `tray` leaves it hidden, `minimized` is the same with no tray to hide in. */
export type LaunchPlace = "window" | "tray" | "minimized";

/**
 * Where this launch puts the window; autostart asks for the tray. A failed read shows it: an app that
 * silently never appears is worse than one that opens at login.
 */
export async function readLaunchPlace(invoker: CommandInvoker = invokeCommand): Promise<LaunchPlace> {
  try {
    const context: LaunchContext | undefined = await invoker(SHELL_COMMANDS.GET_LAUNCH_CONTEXT);
    if (context?.startHidden === true) return "tray";
    return context?.startMinimized === true ? "minimized" : "window";
  } catch (err) {
    console.warn("[LumaSync] [startup] launch context unavailable; showing the window:", err);
    return "window";
  }
}

/** Spawns a fresh app process and exits this one. */
export async function relaunchApp(): Promise<void> {
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

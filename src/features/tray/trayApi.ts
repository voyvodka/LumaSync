import { SHELL_COMMANDS, type TrayLabels, type TrayScene } from "@/shared/contracts/shell";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

export type { TrayLabels };

/** Push the tray menu's words, the lights' names and the modes this window has disabled. */
export async function updateTrayLabels(
  labels: TrayLabels,
  invoker: CommandInvoker = invokeCommand,
): Promise<void> {
  await invoker(SHELL_COMMANDS.UPDATE_TRAY_LABELS, { labels });
}

/** Push the user's scenes, ready to play, in the order the windows list them. */
export async function updateTrayScenes(
  scenes: readonly TrayScene[],
  invoker: CommandInvoker = invokeCommand,
): Promise<void> {
  await invoker(SHELL_COMMANDS.UPDATE_TRAY_SCENES, { scenes: [...scenes] });
}

import { SHELL_COMMANDS, type BesideAnswer } from "@/shared/contracts/shell";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

/** What the page has to say to a click on the tray icon; `false` once that visit is over. */
export function answerBeside(turn: number, answer: BesideAnswer, invoker: CommandInvoker = invokeCommand): Promise<boolean> {
  return invoker(SHELL_COMMANDS.ANSWER_BESIDE, { turn, answer });
}

/** Puts the window back in its own place, on screen, before it leaves compact. */
export function leaveBeside(invoker: CommandInvoker = invokeCommand): Promise<boolean> {
  return invoker(SHELL_COMMANDS.LEAVE_BESIDE);
}

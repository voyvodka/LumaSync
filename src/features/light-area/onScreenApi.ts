/** What is set on the real screen, over IPC. A call that fails answers a coded failure and never throws. */

import { Channel } from "@tauri-apps/api/core";

import {
  type FoundStrip,
  type LightOnScreenStripStatusCode,
  ON_SCREEN_COMMANDS,
  ON_SCREEN_STATUS,
  type OnScreenResult,
  type OnScreenSession,
  type OnScreenStatusCode,
  type OpenOnScreenPayload,
  type SetOnScreenDelayPayload,
  type SetOnScreenLookPayload,
  type SetOnScreenLookStatusCode,
  type TestScene,
  type SubscribeOnScreenColorsStatusCode,
} from "@/shared/contracts/onScreen";
import { type CommandStatusOf, parseCommandError } from "@/shared/contracts/status";
import { type CommandInvoker, invokeCommand } from "@/shared/ipcApi";

function failure<C extends string>(command: string, code: C, error: unknown): CommandStatusOf<C> {
  const { message, code: details } = parseCommandError(error);
  console.error(`[LumaSync] ${command} failed: ${message}`);
  return { code, message, details: details ?? null };
}

async function told(command: string, code: OnScreenStatusCode, ask: () => Promise<OnScreenResult>): Promise<OnScreenResult> {
  try {
    return await ask();
  } catch (error) {
    return { session: { state: "closed", endedBy: null }, status: failure(command, code, error) };
  }
}

export const openOnScreen = (payload: OpenOnScreenPayload, invoker: CommandInvoker = invokeCommand) =>
  told(ON_SCREEN_COMMANDS.OPEN, ON_SCREEN_STATUS.OPEN_FAILED, () => invoker(ON_SCREEN_COMMANDS.OPEN, { payload }));

export const closeOnScreen = (found?: FoundStrip, invoker: CommandInvoker = invokeCommand) =>
  told(ON_SCREEN_COMMANDS.CLOSE, ON_SCREEN_STATUS.CLOSE_FAILED, () => invoker(ON_SCREEN_COMMANDS.CLOSE, { found }));

/** One that failed lights nothing either. */
export async function lightOnScreenStrip(from: number, to: number, invoker: CommandInvoker = invokeCommand): Promise<CommandStatusOf<LightOnScreenStripStatusCode>> {
  try {
    return await invoker(ON_SCREEN_COMMANDS.LIGHT_STRIP, { from, to });
  } catch (error) {
    return failure(ON_SCREEN_COMMANDS.LIGHT_STRIP, ON_SCREEN_STATUS.STRIP_DARK, error);
  }
}

export const setOnScreenPicture = (scene: TestScene | null, invoker: CommandInvoker = invokeCommand) =>
  told(ON_SCREEN_COMMANDS.SET_PICTURE, ON_SCREEN_STATUS.OPEN_FAILED, () => invoker(ON_SCREEN_COMMANDS.SET_PICTURE, { scene }));

/** `null` where the read failed: that says nothing about the session. */
export async function getOnScreen(invoker: CommandInvoker = invokeCommand): Promise<OnScreenSession | null> {
  try {
    return await invoker(ON_SCREEN_COMMANDS.GET);
  } catch (error) {
    console.error("[LumaSync] get_on_screen failed:", error);
    return null;
  }
}

/** Nothing to act on when it fails: the session then ends a little early. */
export async function touchOnScreen(invoker: CommandInvoker = invokeCommand): Promise<void> {
  try {
    await invoker(ON_SCREEN_COMMANDS.TOUCH);
  } catch (error) {
    console.error("[LumaSync] touch_on_screen failed:", error);
  }
}

export async function setOnScreenLook(
  payload: SetOnScreenLookPayload,
  invoker: CommandInvoker = invokeCommand,
): Promise<CommandStatusOf<SetOnScreenLookStatusCode>> {
  try {
    return await invoker(ON_SCREEN_COMMANDS.SET_LOOK, { payload });
  } catch (error) {
    return failure(ON_SCREEN_COMMANDS.SET_LOOK, ON_SCREEN_STATUS.SAVE_FAILED, error);
  }
}

export async function setOnScreenDelay(
  payload: SetOnScreenDelayPayload,
  invoker: CommandInvoker = invokeCommand,
): Promise<CommandStatusOf<SetOnScreenLookStatusCode>> {
  try {
    return await invoker(ON_SCREEN_COMMANDS.SET_DELAY, { payload });
  } catch (error) {
    return failure(ON_SCREEN_COMMANDS.SET_DELAY, ON_SCREEN_STATUS.SAVE_FAILED, error);
  }
}

/** The lamps' colours, each frame handed on as it comes. */
export async function subscribeOnScreenColors(
  onFrame: (frame: ArrayBuffer) => void,
  invoker: CommandInvoker = invokeCommand,
): Promise<CommandStatusOf<SubscribeOnScreenColorsStatusCode>> {
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = onFrame;
  try {
    return await invoker(ON_SCREEN_COMMANDS.SUBSCRIBE_COLORS, { onFrame: channel });
  } catch (error) {
    return failure(ON_SCREEN_COMMANDS.SUBSCRIBE_COLORS, ON_SCREEN_STATUS.NOT_OPEN, error);
  }
}

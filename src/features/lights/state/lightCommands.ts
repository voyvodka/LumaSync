import {
  FIREWALL_SETTINGS_STATUS,
  FORGET_LIGHT_STATUS,
  type ForgetLightStatusCode,
  type LightChange,
  type LightCommandResult,
  type LightId,
  type LightsSnapshot,
} from "@/shared/contracts/lights";

import {
  addLight,
  blinkFound,
  blinkLight,
  findLightAt,
  forgetLight,
  openFirewallSettings,
  pairLight,
  replaceLight,
  reportLight,
  retryLight,
  startLightSearch,
  stopLightSearch,
  stopPairing,
  updateLight,
} from "../lightsApi";
import { lightPuttingBack } from "./lightPuttingBack";
import { lightsStore } from "./lightsStore";

/** Every answer brings the list as it is by then, so the pages need not wait for the event. */
async function answered<TCode extends string>(command: Promise<LightCommandResult<TCode>>): Promise<TCode> {
  const { status, snapshot } = await command;
  lightsStore.ingest(snapshot);
  if (status.details) console.warn(`[LumaSync] ${status.code}:`, status.details);
  return status.code;
}

/** What the user sets on one light. The pages read it back from the list. */
export const changeLight = (id: LightId, change: LightChange) => answered(updateLight(id, change));
export const blinkOneLight = (id: LightId) => answered(blinkLight(id));
/** One that was found and is no light yet. */
export const blinkFoundLight = (foundId: string) => answered(blinkFound(foundId));
/** Whether the page of Windows is there now. */
export async function showFirewallSettings(): Promise<boolean> {
  try {
    return (await answered(openFirewallSettings())) === FIREWALL_SETTINGS_STATUS.OPENED;
  } catch (error) {
    console.error("[LumaSync] opening the firewall's settings failed:", error);
    return false;
  }
}
export const retryOneLight = (id: LightId) => answered(retryLight(id));
/** `name`: what the user knew it by, for the word on one that is still being put back. */
export async function forgetOneLight(id: LightId, name: string): Promise<ForgetLightStatusCode> {
  const code = await answered(forgetLight(id));
  if (code === FORGET_LIGHT_STATUS.PARTIAL) lightPuttingBack.emit(name);
  return code;
}

/** Out of the list again, a light that was added a moment ago and that nobody saw. False where it is still there. */
export async function takeBackLight(id: LightId): Promise<boolean> {
  try {
    return (await answered(forgetLight(id))) !== FORGET_LIGHT_STATUS.NOT_SAVED;
  } catch (error) {
    console.error("[LumaSync] taking the light back failed:", error);
    return false;
  }
}

/** The whole answer of a command that says more than a code; its list is taken like any other. */
async function taken<T extends { snapshot: LightsSnapshot }>(command: Promise<T>): Promise<T> {
  const result = await command;
  lightsStore.ingest(result.snapshot);
  return result;
}

export const addFoundLight = (...device: Parameters<typeof addLight>) => taken(addLight(...device));
export const replaceLightDevice = (...given: Parameters<typeof replaceLight>) => taken(replaceLight(...given));
export const askAddress = (...asked: Parameters<typeof findLightAt>) => taken(findLightAt(...asked));
export const reportOnLight = (...asked: Parameters<typeof reportLight>) => taken(reportLight(...asked));
/** Waits for the button of a light, up to a minute. */
export const giveKey = async (of: Parameters<typeof pairLight>[0]) => (await taken(pairLight(of))).status;
export const stopWaitingForKey = async () => void lightsStore.ingest(await stopPairing());
export const searchLights = async () => void lightsStore.ingest(await startLightSearch());
export const endLightSearch = async () => void lightsStore.ingest(await stopLightSearch());

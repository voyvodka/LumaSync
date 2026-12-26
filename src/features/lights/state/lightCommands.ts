import {
  FORGET_LIGHT_STATUS,
  type ForgetLightStatusCode,
  type LightBrand,
  type LightChange,
  type LightCommandResult,
  type LightId,
  type LightsSnapshot,
} from "@/shared/contracts/lights";

import {
  addLight,
  blinkLight,
  findLightAt,
  forgetLight,
  replaceLight,
  retryLight,
  startLightSearch,
  stopLightSearch,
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
export const retryOneLight = (id: LightId) => answered(retryLight(id));
export async function forgetOneLight(id: LightId): Promise<ForgetLightStatusCode> {
  const code = await answered(forgetLight(id));
  if (code === FORGET_LIGHT_STATUS.PARTIAL) lightPuttingBack.emit(true);
  return code;
}

/** The whole answer of a command that says more than a code; its list is taken like any other. */
async function taken<T extends { snapshot: LightsSnapshot }>(command: Promise<T>): Promise<T> {
  const result = await command;
  lightsStore.ingest(result.snapshot);
  return result;
}

export const addFoundLight = (...device: Parameters<typeof addLight>) => taken(addLight(...device));
export const replaceLightDevice = (...given: Parameters<typeof replaceLight>) => taken(replaceLight(...given));
export const askAddress = (brand: LightBrand, address: string) => taken(findLightAt(brand, address));
export const searchLights = async () => void lightsStore.ingest(await startLightSearch());
export const endLightSearch = async () => void lightsStore.ingest(await stopLightSearch());

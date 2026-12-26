import {
  LIGHTS_COMMANDS,
  type AddLightStatusCode,
  type BlinkLightStatusCode,
  type FindLightResult,
  type ForgetLightStatusCode,
  type LightChange,
  type LightCommandResult,
  type LightDeviceResult,
  type LightId,
  type LightsSnapshot,
  type NetworkLightBrand,
  type ReplaceLightStatusCode,
  type RetryLightStatusCode,
  type UpdateLightStatusCode,
  type UsbLightBrand,
} from "@/shared/contracts/lights";
import { invokeCommand } from "@/shared/ipcApi";

export async function getLights(): Promise<LightsSnapshot> {
  return invokeCommand(LIGHTS_COMMANDS.GET_LIGHTS);
}

export async function startLightSearch(): Promise<LightsSnapshot> {
  return invokeCommand(LIGHTS_COMMANDS.START_LIGHT_SEARCH);
}

export async function stopLightSearch(): Promise<LightsSnapshot> {
  return invokeCommand(LIGHTS_COMMANDS.STOP_LIGHT_SEARCH);
}

export async function findLightAt(brand: NetworkLightBrand, address: string): Promise<FindLightResult> {
  return invokeCommand(LIGHTS_COMMANDS.FIND_LIGHT_AT, { brand, address });
}

export async function addLight(foundId: string, brand?: UsbLightBrand): Promise<LightDeviceResult<AddLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.ADD_LIGHT, { foundId, brand });
}

export async function replaceLight(
  id: LightId,
  foundId: string,
  brand?: UsbLightBrand,
): Promise<LightDeviceResult<ReplaceLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.REPLACE_LIGHT, { id, foundId, brand });
}

export async function updateLight(id: LightId, change: LightChange): Promise<LightCommandResult<UpdateLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.UPDATE_LIGHT, { id, change });
}

export async function blinkLight(id: LightId): Promise<LightCommandResult<BlinkLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.BLINK_LIGHT, { id });
}

export async function retryLight(id: LightId): Promise<LightCommandResult<RetryLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.RETRY_LIGHT, { id });
}

export async function forgetLight(id: LightId): Promise<LightCommandResult<ForgetLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.FORGET_LIGHT, { id });
}

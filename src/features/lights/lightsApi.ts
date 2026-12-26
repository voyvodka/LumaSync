import type { UsbBoard } from "@/shared/contracts/device";
import {
  LIGHTS_COMMANDS,
  type AddLightStatusCode,
  type BlinkLightStatusCode,
  type FirewallSettingsStatusCode,
  type FindLightResult,
  type ForgetLightStatusCode,
  type LightChange,
  type LightCommandResult,
  type LightDeviceResult,
  type LightId,
  type LightsSnapshot,
  type LightBrand,
  type LightBrandOffer,
  type LightReportResult,
  type LightSeen,
  type LightSettings,
  type PairLightStatusCode,
  type ReplaceLightStatusCode,
  type RetryLightStatusCode,
  type UpdateLightStatusCode,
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

/** With no `brand`, whoever is there. `settings`: what a brand that never answers has to be told. */
export async function findLightAt(brand: LightBrand | undefined, address: string, settings?: LightSettings): Promise<FindLightResult> {
  return invokeCommand(LIGHTS_COMMANDS.FIND_LIGHT_AT, { brand, address, settings });
}

export async function getLightBrands(): Promise<LightBrandOffer[]> {
  return invokeCommand(LIGHTS_COMMANDS.GET_LIGHT_BRANDS);
}

/** Answers once the button was pressed, a minute is over, or it was stopped. */
export async function pairLight(of: { foundId: string } | { id: LightId }): Promise<LightCommandResult<PairLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.PAIR_LIGHT, of);
}

export async function stopPairing(): Promise<LightsSnapshot> {
  return invokeCommand(LIGHTS_COMMANDS.STOP_PAIRING);
}

export async function reportLight(id: LightId, seen: LightSeen): Promise<LightReportResult> {
  return invokeCommand(LIGHTS_COMMANDS.REPORT_LIGHT, { id, seen });
}

/** `allowBoard`: the yes to a board nobody knows. `said`: the user's word for what the device cannot say. */
export async function addLight(
  foundId: string,
  allowBoard?: UsbBoard,
  said: { brand?: LightBrand; settings?: LightSettings } = {},
): Promise<LightDeviceResult<AddLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.ADD_LIGHT, { foundId, allowBoard, ...said });
}

export async function replaceLight(
  id: LightId,
  foundId: string,
  allowBoard?: UsbBoard,
): Promise<LightDeviceResult<ReplaceLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.REPLACE_LIGHT, { id, foundId, allowBoard });
}

export async function updateLight(id: LightId, change: LightChange): Promise<LightCommandResult<UpdateLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.UPDATE_LIGHT, { id, change });
}

export async function blinkLight(id: LightId): Promise<LightCommandResult<BlinkLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.BLINK_LIGHT, { id });
}

export async function blinkFound(foundId: string): Promise<LightCommandResult<BlinkLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.BLINK_FOUND, { foundId });
}

export async function openFirewallSettings(): Promise<LightCommandResult<FirewallSettingsStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.OPEN_FIREWALL_SETTINGS);
}

export async function retryLight(id: LightId): Promise<LightCommandResult<RetryLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.RETRY_LIGHT, { id });
}

export async function forgetLight(id: LightId): Promise<LightCommandResult<ForgetLightStatusCode>> {
  return invokeCommand(LIGHTS_COMMANDS.FORGET_LIGHT, { id });
}

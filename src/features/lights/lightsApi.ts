import {
  LIGHTS_COMMANDS,
  type BlinkLightStatusCode,
  type ForgetLightStatusCode,
  type LightChange,
  type LightCommandResult,
  type LightId,
  type LightsSnapshot,
  type RetryLightStatusCode,
  type UpdateLightStatusCode,
} from "@/shared/contracts/lights";
import { invokeCommand } from "@/shared/ipcApi";

export async function getLights(): Promise<LightsSnapshot> {
  return invokeCommand(LIGHTS_COMMANDS.GET_LIGHTS);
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

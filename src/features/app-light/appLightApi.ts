import { APP_LIGHT_COMMANDS, type AppLightsHold, type AppLightsSnapshot, type OpenAppList } from "@/shared/contracts/appLight";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

/** While `held` no app's light starts or ends. */
export async function holdAppLights(held: boolean, reason: AppLightsHold, invoker: CommandInvoker = invokeCommand): Promise<void> {
  try {
    await invoker(APP_LIGHT_COMMANDS.HOLD_APP_LIGHTS, { held, reason });
  } catch (error) {
    console.error("[LumaSync] hold_app_lights failed:", error);
  }
}

export async function listOpenApps(): Promise<OpenAppList> {
  return invokeCommand(APP_LIGHT_COMMANDS.LIST_OPEN_APPS);
}

export async function getAppLights(): Promise<AppLightsSnapshot> {
  return invokeCommand(APP_LIGHT_COMMANDS.GET_APP_LIGHTS);
}

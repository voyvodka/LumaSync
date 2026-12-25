import { APP_LIGHT_COMMANDS } from "@/shared/contracts/appLight";
import { invokeCommand, type CommandInvoker } from "@/shared/ipcApi";

/** While `held` no app's light starts or ends. */
export async function holdAppLights(held: boolean, invoker: CommandInvoker = invokeCommand): Promise<void> {
  try {
    await invoker(APP_LIGHT_COMMANDS.HOLD_APP_LIGHTS, { held });
  } catch (error) {
    console.error("[LumaSync] hold_app_lights failed:", error);
  }
}

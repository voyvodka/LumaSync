import { LIGHT_AREA_COMMANDS, type ReadLightAreasArgs, type ReadLightAreasResult } from "@/shared/contracts/lightAreas";
import { parseCommandError } from "@/shared/contracts/status";
import { type CommandInvoker, invokeCommand } from "@/shared/ipcApi";

/** `null` when the call itself failed; the log says why. */
export async function readLightAreas(args: ReadLightAreasArgs, invoker: CommandInvoker = invokeCommand): Promise<ReadLightAreasResult | null> {
  try {
    return await invoker(LIGHT_AREA_COMMANDS.READ, args);
  } catch (error) {
    console.error(`[LumaSync] where the lights look could not be read: ${parseCommandError(error).message}`);
    return null;
  }
}

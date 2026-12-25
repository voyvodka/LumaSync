import type { LightChange, LightCommandResult, LightId } from "@/shared/contracts/lights";

import { blinkLight, forgetLight, retryLight, updateLight } from "../lightsApi";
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
export const forgetOneLight = (id: LightId) => answered(forgetLight(id));

import { changeLight } from "@/features/lights/state/lightCommands";
import { type LightId, UPDATE_LIGHT_STATUS } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";

/** What the user says a light is, for every list and the room. `null` goes back to what it says itself. `false`: it was
 *  not kept. */
export async function setLook(id: LightId, look: HueFixture | null): Promise<boolean> {
  try {
    const code = await changeLight(id, { look });
    if (code === UPDATE_LIGHT_STATUS.UPDATED) return true;
    console.error(`[LumaSync] what the light is was not kept: ${code}`);
  } catch (error) {
    console.error("[LumaSync] what the light is was not kept:", error);
  }
  return false;
}

import { changeLight } from "@/features/lights/state/lightCommands";
import { type LightId, UPDATE_LIGHT_STATUS } from "@/shared/contracts/lights";
import type { HueFixture } from "@/shared/contracts/roomMap";

/** What the user says a light is, for every list and the room. `null` goes back to what it says itself. */
export function setLook(id: LightId, look: HueFixture | null): void {
  changeLight(id, { look }).then(
    (code) => {
      if (code !== UPDATE_LIGHT_STATUS.UPDATED) console.error(`[LumaSync] what the light is was not kept: ${code}`);
    },
    (error: unknown) => console.error("[LumaSync] what the light is was not kept:", error),
  );
}

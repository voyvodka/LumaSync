import { blinkFoundLight, blinkOneLight } from "@/features/lights/state/lightCommands";
import { BLINK_LIGHT_STATUS, type BlinkLightStatusCode, type LightId } from "@/shared/contracts/lights";
import { createStore, useStoreSelector } from "@/shared/lib/store";

export type FlashOutcome = "lit" | "notSent" | "busy" | "failed";

export const FLASH_PROBLEM_KEYS = {
  notSent: "device:strip.flash.notSent",
  busy: "device:strip.flash.busy",
  failed: "device:strip.flash.failed",
} as const satisfies Record<Exclude<FlashOutcome, "lit">, string>;

const OUTCOME = {
  [BLINK_LIGHT_STATUS.BLINKED]: "lit",
  [BLINK_LIGHT_STATUS.NOT_REACHED]: "notSent",
  [BLINK_LIGHT_STATUS.BUSY]: "busy",
  [BLINK_LIGHT_STATUS.NOT_FOUND]: "failed",
  [BLINK_LIGHT_STATUS.UNSUPPORTED]: "failed",
} as const satisfies Record<BlinkLightStatusCode, FlashOutcome>;

/** Blinks this strip alone, over whatever runs, which goes on after. Only a blink the strip took is worth
 *  asking about. */
export const flashStrip = (id: LightId): Promise<FlashOutcome> => flashed(blinkOneLight(id));

/** The same for one that was found and is no light yet, which is as it was after. */
export const flashFound = (foundId: string): Promise<FlashOutcome> => flashed(blinkFoundLight(foundId));

async function flashed(blinked: Promise<BlinkLightStatusCode>): Promise<FlashOutcome> {
  try {
    return OUTCOME[await blinked];
  } catch (error) {
    console.error("[LumaSync] blinking a strip failed:", error);
    return "failed";
  }
}

/** Strips the user said did not light, until one lights. For the session: a restart asks again. */
const unlitStore = createStore<ReadonlySet<string>>(new Set());

export function markStripLit(stripId: string, lit: boolean): void {
  const current = unlitStore.get();
  if (current.has(stripId) === !lit) return;
  const next = new Set(current);
  if (lit) next.delete(stripId);
  else next.add(stripId);
  unlitStore.set(next);
}

export function useStripUnlit(stripId: string): boolean {
  return useStoreSelector(unlitStore, (unlit) => unlit.has(stripId));
}

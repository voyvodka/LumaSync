import type { LightId } from "@/shared/contracts/lights";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

/** The user made a found device a light, or gave it to one that is there. A light that comes back at a launch
 *  or on a replug is none. */
export interface LightAdded {
  id: LightId;
  /** It only got another device: whoever had the lights off keeps them off. */
  replaced?: boolean;
}

export const lightAdded: EventBus<LightAdded> = createEventBus("lightAdded");

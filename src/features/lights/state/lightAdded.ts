import type { LightId, LightRow } from "@/shared/contracts/lights";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

/** The user made a found device a light, or gave it to one that is there. A light that comes back at a launch
 *  or on a replug is none. */
export interface LightAdded {
  id: LightId;
  /** The list as it was before it, for what went off beside it. */
  before: readonly LightRow[];
}

export const lightAdded: EventBus<LightAdded> = createEventBus("lightAdded");

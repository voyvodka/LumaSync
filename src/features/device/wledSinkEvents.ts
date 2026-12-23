/** Module-level holder for the boot restore outcome. Retained, not just broadcast: the WLED picker mounts long after the restore settled and still has to explain a failure. */
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

import type { WledRestoreOutcome } from "./wledSinkRestore";

export interface WledSinkEventBus {
  publish(outcome: WledRestoreOutcome): void;
  latest(): WledRestoreOutcome;
  subscribe: EventBus<WledRestoreOutcome>["subscribe"];
}

export function createWledSinkEventBus(): WledSinkEventBus {
  const bus = createEventBus<WledRestoreOutcome>("wledSinkEvents");
  let current: WledRestoreOutcome = { kind: "idle" };

  return {
    publish(outcome) {
      current = outcome;
      bus.emit(outcome);
    },
    latest: () => current,
    subscribe: bus.subscribe,
  };
}

/** Process-wide bus, mirroring `connectionEvents`. */
export const wledSinkEvents: WledSinkEventBus = createWledSinkEventBus();

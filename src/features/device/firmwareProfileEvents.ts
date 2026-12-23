// Broadcasts what the firmware last said about itself — on a connect's PING
// or a health check. Separate from connectionEvents.ts, whose every emit
// drives a re-poll neither has any reason to trigger.
import type { FirmwarePixelLayout, FirmwareProfile } from "@/shared/contracts/device";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

export interface FirmwareProfileEvent {
  // Mirrors HealthCheckResult.advertisedFirmwareProfile's absence semantics verbatim.
  readonly advertisedFirmwareProfile: FirmwareProfile | undefined;
  // Same absence rule: undefined is unknown firmware, never "RGB".
  readonly advertisedPixelLayout: FirmwarePixelLayout | undefined;
}

export type FirmwareProfileEventBus = EventBus<FirmwareProfileEvent>;

export function createFirmwareProfileEventBus(): FirmwareProfileEventBus {
  return createEventBus("firmwareProfileEvents");
}

/** Default process-wide bus — same lifetime contract as `connectionEvents`. */
export const firmwareProfileEvents: FirmwareProfileEventBus = createFirmwareProfileEventBus();

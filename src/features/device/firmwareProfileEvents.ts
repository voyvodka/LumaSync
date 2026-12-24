// Broadcasts what a health check found the firmware to be. What a connect's
// PING was answered is in the registry's entry for the port.
import type { FirmwarePixelLayout, FirmwareProfile } from "@/shared/contracts/device";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

export interface FirmwareProfileEvent {
  /** The port that was checked; every strip's page hears the event. */
  readonly portName: string;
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

// Broadcasts "the persisted Hue pairing or area selection just changed" so the
// App-level `hueStartConfig` mirror can re-project it.

import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

/** Carried for the log, not for dispatch: subscribers re-read the store. */
export type HueCredentialChangeReason =
  | "paired"
  | "area-selected"
  | "credentials-migrated"
  | "forgotten";

export interface HueCredentialEvent {
  readonly reason: HueCredentialChangeReason;
}

export type HueCredentialEventBus = EventBus<HueCredentialEvent>;

export function createHueCredentialEventBus(): HueCredentialEventBus {
  return createEventBus("hueCredentialEvents");
}

/** Default process-wide bus — same lifetime contract as `connectionEvents`. */
export const hueCredentialEvents: HueCredentialEventBus = createHueCredentialEventBus();

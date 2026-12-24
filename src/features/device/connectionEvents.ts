/**
 * What a connect the user asked for sets off elsewhere: the LED Setup nudge and the `usb` output.
 * What is connected is the registry's to say, never this bus's — see docs/architecture/device-output.md.
 */
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

/** The user's own connect succeeded. A launch or a replug that Rust brings a strip back on emits none. */
export interface ConnectionEvent {
  readonly portName: string;
}

export type ConnectionEventBus = EventBus<ConnectionEvent>;

export function createConnectionEventBus(): ConnectionEventBus {
  return createEventBus("connectionEvents");
}

/**
 * Default process-wide bus. Browser-tab lifetime — disposed implicitly on
 * window unload. Each subscriber unsubscribes on unmount, so a stale one
 * never lives past its React tree.
 */
export const connectionEvents: ConnectionEventBus = createConnectionEventBus();

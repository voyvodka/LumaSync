/**
 * What a connect the user asked for sets off elsewhere: the LED Setup nudge (a strip) and the `usb`
 * output (a strip or a WLED device).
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

/** The user's own connect to a WLED device, never the launch's bind. Apart from the strip's: LED Setup's
 *  nudge names a port. */
export type WledConnectionEventBus = EventBus<{ readonly ip: string }>;

export function createWledConnectionEventBus(): WledConnectionEventBus {
  return createEventBus("wledConnectionEvents");
}

export const wledConnectionEvents: WledConnectionEventBus = createWledConnectionEventBus();

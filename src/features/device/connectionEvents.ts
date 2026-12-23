/**
 * Module-level pub-sub keeping the three `useDeviceConnection` mounts in
 * sync without a WebView reload — see docs/architecture/device-output.md.
 */

/**
 * Bug 10D — boot-time auto-reconnect rejection codes that signal "the
 * persisted USB target is no longer usable", so the App-level subscriber
 * can drop "usb" from `selectedOutputTargets` and avoid the silent
 * `DEVICE_NOT_CONNECTED` mode-change gate. Limited to boot-time auto-
 * reconnect; runtime disconnects flow through the `wasConnected → false`
 * transition in `useUsbTargetReconciler` and the `usb-disconnected` shell notice.
 *
 * `PORT_UNSUPPORTED` — Rust rejected the persisted port up-front (e.g.
 *   `/dev/cu.Bluetooth-Incoming-Port` after the WS2812B-only allowlist
 *   tightened in commit 72fba5b).
 * `PORT_NOT_FOUND` — port name no longer enumerates (cable unplugged
 *   before launch).
 */
import type { DEVICE_ERROR_CODES } from "@/shared/contracts/device";
import { createEventBus, type EventBus } from "@/shared/lib/eventBus";

export type ConnectionRejectionCode =
  | typeof DEVICE_ERROR_CODES.PORT_UNSUPPORTED
  | typeof DEVICE_ERROR_CODES.PORT_NOT_FOUND;

export interface ConnectionEvent {
  readonly portName: string;
  readonly connected: boolean;
  /**
   * Optional rejection reason — only populated by the boot-time
   * `tryAutoReconnect` path when `connected === false` AND the rejection
   * means USB is structurally unavailable for this session. Other
   * rejection paths (CONNECT_TIMEOUT, CONNECT_IO_ERROR, CONNECT_FAILED) deliberately do
   * NOT set this so the caller doesn't strip USB on transient failures.
   */
  readonly unsupportedReason?: ConnectionRejectionCode;
  /**
   * `true` only on the success of a connect the user asked for
   * (`connectSelectedPort`); absent for the boot auto-reconnect and recovery.
   * The LED Setup nudge keys on it.
   */
  readonly userInitiated?: boolean;
}

export type ConnectionEventBus = EventBus<ConnectionEvent>;

export function createConnectionEventBus(): ConnectionEventBus {
  return createEventBus("connectionEvents");
}

/**
 * Default process-wide bus. Browser-tab lifetime — disposed implicitly on
 * window unload. Each `useDeviceConnection` hook instance subscribes on
 * mount and unsubscribes on unmount, so a stale subscriber never lives
 * past its React tree.
 */
export const connectionEvents: ConnectionEventBus = createConnectionEventBus();

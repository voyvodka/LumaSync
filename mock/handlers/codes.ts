/**
 * Coded-status injection.
 *
 * Commands in this app never throw — they return a status code inside a
 * well-formed response, and the UI branches on that code. So the panel's first
 * failure mechanism was wrong in a way that mattered: rejecting the promise
 * exercised a path the app does not actually take, which is worse than no
 * control because it looks like a test and is not one.
 *
 * The code a command may carry is read off its own response type rather than
 * restated, so a picker can only offer codes that command can actually
 * produce, and a contract change breaks the build instead of leaving a stale
 * list behind.
 */

import type { CommandStatusOf } from "../../src/shared/contracts/status";
import type { CommandName, CommandResult } from "../../src/shared/contracts/ipc";

/**
 * The status code an envelope carries, wherever it keeps it.
 *
 * Three arms because the tree has exactly three envelope shapes: the shared
 * `CommandStatusOf<T>`; an inline `status: { code, message, details? }`; and a
 * flat top-level `code`, which the preview and capture results use.
 */
export type StatusCodeOf<R> = R extends { status: CommandStatusOf<infer C> }
  ? C
  : R extends { status: { code: infer C extends string } }
    ? C
    : R extends { code: infer C extends string }
      ? C
      : never;

export type InjectableCode<C extends CommandName> = StatusCodeOf<CommandResult<C>>;

/**
 * The codes worth offering, per command.
 *
 * Deliberately a curated subset rather than every declared code. Most codes in
 * a family are indistinguishable on screen, and a picker with forty entries is
 * a picker nobody reads. Each entry below drives a visibly different path —
 * and each is typed, so a code that a command cannot produce will not compile.
 */
export const OFFERED_CODES = {
  list_serial_ports: ["LIST_PORTS_OK", "LIST_PORTS_FAILED"],
  connect_serial_port: [
    "CONNECT_OK",
    "CONNECT_FAILED",
    "CONNECT_PERMISSION_DENIED",
    "CONNECT_TIMEOUT",
    "CONNECT_REPLUG_REQUIRED",
    "PORT_UNSUPPORTED",
  ],
  find_light_at: ["LIGHT_FOUND", "LIGHT_NO_ANSWER", "LIGHT_OTHER_DEVICE"],
  add_light: ["LIGHT_ADDED", "LIGHT_GONE", "LIGHT_LIMIT_REACHED", "LIGHT_NOT_SAVED"],
  replace_light: ["LIGHT_REPLACED", "LIGHT_GONE", "LIGHT_NOT_SAVED"],
  update_light: ["LIGHT_UPDATED", "LIGHT_NOT_SAVED"],
  blink_light: ["LIGHT_BLINKED", "LIGHT_NOT_REACHED", "LIGHT_BUSY"],
  forget_light: ["LIGHT_FORGOTTEN", "LIGHT_NOT_SAVED"],
  discover_wled_devices: ["WLED_DISCOVERY_OK", "WLED_DISCOVERY_TIMEOUT", "WLED_DISCOVERY_UNREACHABLE"],
  browse_wled_devices: ["WLED_BROWSE_OK", "WLED_BROWSE_UNSUPPORTED", "WLED_BROWSE_FAILED"],
  connect_wled_sink: ["WLED_CONNECT_OK", "WLED_BRIDGE_UNREACHABLE", "WLED_LED_COUNT_MISMATCH"],
  // Three live outcomes, and only one means the device echoed `live: true`.
  // Conflating them is the worst lie available here, because it is the code
  // the UI trusts most.
  test_wled_bridge: [
    "WLED_TEST_LIVE_CONFIRMED",
    "WLED_TEST_SENT_UNCONFIRMED",
    "WLED_TEST_SEND_FAILED",
  ],
  choose_capture_display: ["CAPTURE_DISPLAY_SAVED", "CAPTURE_DISPLAY_NOT_FOUND"],
  discover_hue_bridges: ["HUE_DISCOVERY_OK", "HUE_DISCOVERY_EMPTY", "HUE_DISCOVERY_FAILED"],
  pair_hue_bridge: [
    "HUE_PAIRING_OK",
    "HUE_PAIRING_LINK_BUTTON_NOT_PRESSED",
    "HUE_PAIRING_FAILED",
    "HUE_BRIDGE_IDENTITY_MISMATCH",
  ],
  get_hue_area_channels: [
    "HUE_AREA_CHANNELS_OK",
    "HUE_AREA_CHANNELS_EMPTY",
    "HUE_AREA_CHANNELS_UNREACHABLE",
    "AUTH_INVALID_RE_PAIR_REQUIRED",
  ],
  create_hue_area: [
    "HUE_AREA_CREATED",
    "HUE_AREA_IN_PART",
    "HUE_AREA_LIST_CHANGED",
    "HUE_AREA_REFUSED",
    "HUE_AREA_BRIDGE_FULL",
    "HUE_AREA_OUTCOME_UNKNOWN",
  ],
  save_hue_area: [
    "HUE_AREA_SAVED",
    "HUE_AREA_IN_PART",
    "HUE_AREA_CHANGED_ELSEWHERE",
    "HUE_AREA_STILL_LIT",
    "HUE_AREA_REFUSED",
  ],
  delete_hue_area: ["HUE_AREA_DELETED", "HUE_AREA_STILL_LIT", "HUE_AREA_REFUSED", "HUE_AREA_OUTCOME_UNKNOWN"],
  undo_hue_area_change: ["HUE_AREA_UNDONE", "HUE_AREA_IN_PART", "HUE_AREA_CHANGED_ELSEWHERE", "HUE_AREA_NOT_KEPT"],
  update_hue_channel_positions: [
    "HUE_CHANNEL_POSITIONS_UPDATED",
    "CHAN_WB_AREA_NOT_FOUND",
    "CHAN_WB_SCHEMA_REJECTED",
    "AUTH_INVALID_RE_PAIR_REQUIRED",
  ],
} satisfies { [K in CommandName]?: InjectableCode<K>[] };

export type InjectableCommand = keyof typeof OFFERED_CODES;

/**
 * Rewrites the status code on a fixture's answer, leaving the rest of the
 * payload alone.
 *
 * That rule is deliberate: a status code is not a whole response, and
 * `get_hue_area_channels` returning `UNREACHABLE` still has to hand back a
 * well-formed object with a `channels` field, because the UI reads both. An
 * injected code that emptied the payload would be testing a shape the backend
 * never sends.
 */
export function applyForcedCode(response: unknown, code: string): unknown {
  if (response === null || typeof response !== "object") return response;
  const record = response as Record<string, unknown>;

  if (typeof record.status === "object" && record.status !== null) {
    return { ...record, status: { ...(record.status as object), code } };
  }
  if (typeof record.code === "string") {
    return { ...record, code };
  }
  return response;
}

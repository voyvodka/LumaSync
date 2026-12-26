/**
 * Commands whose *effect* cannot exist in a browser tab, answered anyway.
 *
 * These address a second webview window or an OS surface — a tray menu, a
 * notification, a Finder window. None of that is reachable here, and that part
 * is a real limit rather than a gap to close.
 *
 * What was a gap: `INTENTIONALLY_UNMAPPED` claimed these were "answered, the
 * calling state machine advances and the buttons are exercisable". They were
 * not. The list feeds the compile-time coverage guard and nothing else, so
 * `handlerFor` returned `undefined` and `boot.ts` threw — which meant
 * `update_tray_labels` blew up during bootstrap on **every** browser launch,
 * and the eleven surfaces the comment described as exercisable all failed on
 * the first click.
 *
 * So they are answered here, honestly: a success-shaped result of the type the
 * caller declares, so the state machine really does advance. Nothing appears,
 * which is the documented and unavoidable half.
 */

import { DISPLAY_OVERLAY_COMMANDS, DISPLAY_OVERLAY_STATUS } from "../../src/shared/contracts/display";
import {
  NOTIFICATION_RESULT_CODES,
  PLATFORM_COMMANDS,
  type NotificationResult,
} from "../../src/shared/contracts/platform";
import { SHELL_COMMANDS } from "../../src/shared/contracts/shell";
import { getWorld } from "../state";
import type { TypedHandlers } from "./types";

/** `notifications.rs` folds a prompt into `denied`, as the real command does. */
function notificationResult(): NotificationResult {
  return getWorld().shell.notificationPermission === "granted"
    ? { status: "shown" }
    : {
        status: "denied",
        code: NOTIFICATION_RESULT_CODES.PERMISSION_DENIED,
        message: "Notification permission not yet granted",
      };
}

export const windowlessHandlers = {
  [DISPLAY_OVERLAY_COMMANDS.OPEN_DISPLAY_OVERLAY]: ({ displayId }) =>
    getWorld().displays.some((d) => d.id === displayId)
      ? {
          ok: true,
          code: DISPLAY_OVERLAY_STATUS.OPENED,
          message: "Overlay opened (no second window in a browser tab)",
          reason: null,
        }
      : {
          ok: false,
          code: DISPLAY_OVERLAY_STATUS.DISPLAY_NOT_FOUND,
          message: "The display is not connected.",
          reason: `asked for ${displayId}`,
        },
  [DISPLAY_OVERLAY_COMMANDS.CLOSE_DISPLAY_OVERLAY]: () => ({
    ok: true,
    code: DISPLAY_OVERLAY_STATUS.CLOSED,
    message: "Overlay closed",
    reason: null,
  }),
  [DISPLAY_OVERLAY_COMMANDS.UPDATE_DISPLAY_OVERLAY_PREVIEW]: () => ({
    ok: true,
    code: DISPLAY_OVERLAY_STATUS.PREVIEW_SYNCED,
    message: "Overlay preview synced",
    reason: null,
  }),

  // `plugin:notification|*` is answered separately and drives the permission
  // state; these are the Rust-side commands, answered in `NotificationResult`
  // terms read off the same permission. They used to return `null` and the
  // raw permission string, shapes `notifications.rs` never sends.
  [PLATFORM_COMMANDS.SHOW_NOTIFICATION]: () => notificationResult(),
  [PLATFORM_COMMANDS.REQUEST_NOTIFICATION_PERMISSION]: () => notificationResult(),
  [PLATFORM_COMMANDS.OPEN_LOG_DIR]: () => null,

  /** Fired during bootstrap on every launch, which is how this was found. */
  [SHELL_COMMANDS.UPDATE_TRAY_LABELS]: () => null,
  [SHELL_COMMANDS.UPDATE_TRAY_SCENES]: () => null,
  // A browser tab has no icon to stand beside, and shows the page all the same.
  [SHELL_COMMANDS.ANSWER_BESIDE]: () => true,
  [SHELL_COMMANDS.LEAVE_BESIDE]: () => true,
  [SHELL_COMMANDS.START_WINDOW_DRAG]: () => null,
} satisfies TypedHandlers;

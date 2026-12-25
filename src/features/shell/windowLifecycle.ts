/**
 * Window Lifecycle
 *
 * Boots the main window — restore, show, listeners — and handles close-to-tray
 * interception and the one-time tray hint. The pieces it drives live beside it:
 * `persistence/windowShellState.ts` (the shell-state facade), `windowGeometry.ts` (bounds,
 * restore and persist) and `windowAnimator.ts` (the mode resize). Importers go
 * through this module, which re-exports what they use.
 *
 * Usage: call `initWindowLifecycle()` once during app bootstrap.
 */

import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import {
  resolveNotificationsPreference,
  resolveUiZoom,
  SHELL_EVENTS,
  type CloseToTray,
  type ShellState,
} from "@/shared/contracts/shell";
import { launchPlaced, markLaunchPlaced, showAtLaunch } from "./launchShow";
import { applyModeLimits, resizeToMode } from "./windowAnimator";
import { noteErrand, openingMode } from "./windowErrand";
import { noteFrame, persistWindowState, restoreWindowState, schedulePersistWindowState } from "./windowGeometry";
import { loadShellState, saveShellState } from "../persistence/windowShellState";

export {
  loadShellState,
  saveShellState,
  updateShellState,
} from "../persistence/windowShellState";
export {
  fitSizeToWorkArea,
  firstRunFullSize,
  framedUiMode,
  framedUiZoom,
  getCurrentLogicalSize,
  persistWindowState,
  restoreWindowState,
} from "./windowGeometry";
export { compactFrame, keepFrame, lendFrame, resizeToMode, takeFrameBack, type LentFrame } from "./windowAnimator";

// CI's definition of "the build launches": `scripts/verify/launch-smoke.mjs`
// greps the app's stdout for this literal, which it reads back out of this file
// — so renaming the string is safe, inlining it at the call site is not.
export const STARTUP_READY_MARKER = "[LumaSync] [startup] shell ready";

// ---------------------------------------------------------------------------
// Close-to-tray one-time hint
// ---------------------------------------------------------------------------

/** Shows the tray hint, and answers whether the user saw it. */
export type TrayHintCallback = (closed: CloseToTray) => Promise<boolean>;

let unlistenCloseToTray: UnlistenFn | null = null;
let unlistenMove: UnlistenFn | null = null;
let unlistenResize: UnlistenFn | null = null;
let lifecycleInitPromise: Promise<void> | null = null;

async function initWindowGeometryPersistence(): Promise<void> {
  const win = getCurrentWindow();

  if (unlistenMove) {
    unlistenMove();
    unlistenMove = null;
  }

  if (unlistenResize) {
    unlistenResize();
    unlistenResize = null;
  }

  unlistenMove = await win.onMoved(() => {
    schedulePersistWindowState();
  });

  unlistenResize = await win.onResized(() => {
    schedulePersistWindowState();
  });
}

/**
 * Register the shell:close-to-tray event listener that shows a one-time
 * educational hint the first time the user closes the settings window.
 *
 * @param onFirstClose Called when the user closes to tray, until it answers that the hint was shown.
 */
export async function initCloseToTrayHint(
  onFirstClose?: TrayHintCallback
): Promise<void> {
  // Clean up any previous listener
  if (unlistenCloseToTray) {
    unlistenCloseToTray();
    unlistenCloseToTray = null;
  }

  let asking = false;
  unlistenCloseToTray = await listen<CloseToTray>(SHELL_EVENTS.CLOSE_TO_TRAY, ({ payload }) => {
    void (async () => {
      try {
        await persistWindowState();

        const state = await loadShellState();
        // With notifications off the hint cannot show, so it waits for a close where it can
        // rather than being marked shown and never appearing.
        if (asking || state.trayHintShown || resolveNotificationsPreference(state.notifications) !== "on") return;
        asking = true;
        try {
          if (await onFirstClose?.(payload)) await saveShellState({ trayHintShown: true });
        } finally {
          asking = false;
        }
      } catch (err) {
        console.error("[LumaSync] close-to-tray: saving window state failed:", err);
      }
    })();
  });
}

// ---------------------------------------------------------------------------
// Full lifecycle init
// ---------------------------------------------------------------------------

/** Restores the saved place, mode and interface size. The window is hidden, so none of it is seen. */
async function placeAtLaunch(win: ReturnType<typeof getCurrentWindow>, state: ShellState): Promise<void> {
  const { uiMode, uiZoom } = state;
  const zoom = resolveUiZoom(uiZoom) / 100;
  // Compact's floor from frame 0; `resizeToMode` raises it on a toggle to full.
  await applyModeLimits(win, "compact", undefined, zoom);
  await restoreWindowState(state);
  // Grow to the persisted mode (and interface size) around the restored centre, via
  // the same path a manual toggle takes.
  if ((uiMode ?? "compact") !== "compact" || zoom !== 1) {
    await resizeToMode(uiMode ?? "compact", { animate: false, state, persist: false });
  }
}

/**
 * Initialize the full window lifecycle:
 * - Restore window state (size, position, UI mode)
 * - Show window (starts invisible to avoid flash), whether or not the restore worked
 * - Register geometry persistence + close-to-tray listeners, whether or not the restore worked
 *
 * Call once during app bootstrap after i18n is ready so hints can be translated.
 */
export async function initWindowLifecycle(opts?: {
  onFirstCloseToTray?: TrayHintCallback;
  /** The state the caller already read, so the launch does not read it again. */
  state?: ShellState;
}): Promise<void> {
  if (!lifecycleInitPromise) {
    lifecycleInitPromise = (async () => {
      const win = getCurrentWindow();
      try {
        if (launchPlaced()) {
          // A page reload of a window that is already up (Vite in dev, the error boundary's
          // fallback): it keeps its size, place and visibility. Restoring and showing it again
          // moved it and took focus from whatever the user was doing on every reload.
          const state = await loadShellState();
          const { mode } = openingMode(state);
          const zoom = resolveUiZoom(state.uiZoom) / 100;
          noteFrame(mode, zoom);
          await applyModeLimits(win, mode, undefined, zoom);
        } else {
          // The window takes the saved mode here, so one noted before is over.
          noteErrand(false);
          await placeAtLaunch(win, opts?.state ?? (await loadShellState()));
          markLaunchPlaced();
        }
      } finally {
        // Geometry is restored either way, so the tray opens the window where it
        // was left.
        try {
          await showAtLaunch();
        } finally {
          await initWindowGeometryPersistence();
          await initCloseToTrayHint(opts?.onFirstCloseToTray);
        }
      }
      // Last statement on purpose: everything above is awaited, so the beacon
      // cannot be reached by a launch that failed any step of it.
      console.info(STARTUP_READY_MARKER);
    })();
  }

  await lifecycleInitPromise;
}

/** Settles once the window has its boot size; a resize before then would race it. */
export async function windowLifecycleSettled(): Promise<void> {
  await lifecycleInitPromise?.catch(() => undefined);
}

/**
 * The main window's one show at launch. The window is created hidden, so whatever breaks before
 * `initWindowLifecycle` reaches this, bootstrap's failure path and the error boundary call it too.
 */

import { markStartup } from "@/shared/lib/startupTiming";
import { readStartHidden } from "./launchApi";
import { focusCurrentWindow, showCurrentWindow, unminimizeCurrentWindow } from "./windowApi";

/** Set once per webview: a page reload keeps it, a new launch starts without it. */
const LAUNCH_SHOWN_KEY = "lumasync:window-lifecycle-ran";

let settled = false;
let showing: Promise<void> | null = null;

/** Whether this launch has shown its window, or left it in the tray on purpose. */
export function launchShowSettled(): boolean {
  if (settled) return true;
  try {
    return sessionStorage.getItem(LAUNCH_SHOWN_KEY) !== null;
  } catch {
    // No storage to remember a launch in: every page load is a launch.
    return false;
  }
}

function settle(): void {
  settled = true;
  try {
    sessionStorage.setItem(LAUNCH_SHOWN_KEY, "1");
  } catch {
    // As above.
  }
}

/** Shows and focuses the window, once a launch, unless autostart asked for the tray. */
export function showAtLaunch(): Promise<void> {
  if (launchShowSettled()) return Promise.resolve();
  showing ??= show().finally(() => {
    showing = null;
  });
  return showing;
}

async function show(): Promise<void> {
  if (await readStartHidden()) {
    console.info("[LumaSync] [startup] launched with --tray; staying in the tray");
    settle();
    return;
  }
  await showCurrentWindow();
  settle();
  markStartup("window shown");
  // `show()` alone can reveal the window *behind* the active app on a cold
  // launch (notably macOS), leaving the user to click the dock icon.
  try {
    await unminimizeCurrentWindow();
  } catch {
    // Some platforms throw if the window isn't minimized — ignore.
  }
  try {
    // A dev build hands focus back to the app the developer was using (`macos_window.rs`).
    if (!import.meta.env.DEV) await focusCurrentWindow();
  } catch {
    // Focus is cosmetic and must never reject this promise: bootstrap awaits
    // it before calibration, targets and Hue, so a throw here would surface
    // to the user as "calibration required / Hue offline".
  }
}

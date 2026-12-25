/**
 * The main window's one show at launch. The window is created hidden, so whatever breaks before
 * `initWindowLifecycle` reaches this, bootstrap's failure path and the error boundary call it too.
 */

import { markStartup } from "@/shared/lib/startupTiming";
import { readLaunchPlace } from "./launchApi";
import { focusCurrentWindow, minimizeCurrentWindow, showCurrentWindow, unminimizeCurrentWindow } from "./windowApi";

/** Set once per webview: a page reload keeps it, a new launch starts without it. */
function launchMark(key: string) {
  let set = false;
  return {
    isSet: (): boolean => {
      if (set) return true;
      try {
        return sessionStorage.getItem(key) !== null;
      } catch {
        // No storage to remember a launch in: every page load is a launch.
        return false;
      }
    },
    set: (): void => {
      set = true;
      try {
        sessionStorage.setItem(key, "1");
      } catch {
        // As above.
      }
    },
  };
}

/** The window is shown, or left in the tray on purpose. */
const shown = launchMark("lumasync:launch-shown");
/** Apart from `shown`: a launch that failed shows a window that was never placed. */
const placed = launchMark("lumasync:launch-placed");

let showing: Promise<void> | null = null;

/** Whether this launch has given the window its saved place, mode and interface size. */
export const launchPlaced = placed.isSet;
export const markLaunchPlaced = placed.set;

/** Shows and focuses the window, once a launch, unless autostart asked for the tray. */
export function showAtLaunch(): Promise<void> {
  if (shown.isSet()) return Promise.resolve();
  showing ??= show().finally(() => {
    showing = null;
  });
  return showing;
}

async function show(): Promise<void> {
  const place = await readLaunchPlace();
  if (place === "tray") {
    console.info("[LumaSync] [startup] launched with --tray; staying in the tray");
    shown.set();
    return;
  }
  if (place === "minimized") {
    console.info("[LumaSync] [startup] launched with --tray on a desktop without one; starting minimised");
    // First, so an X window comes up minimised; and again, since a Wayland one can only be once it is up.
    const minimise = () =>
      minimizeCurrentWindow().catch((err: unknown) => {
        console.warn("[LumaSync] [startup] the window was not minimised:", err);
      });
    await minimise();
    await showCurrentWindow();
    shown.set();
    await minimise();
    return;
  }
  await showCurrentWindow();
  shown.set();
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

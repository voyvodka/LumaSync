/**
 * An errand: a link in compact opened the full window, and "‹ Compact" leads back. It lives as long as
 * the page's session, so a reload keeps it and a launch starts without: the saved window mode stays the
 * one the user chose with the window button. See docs/architecture/ui-and-shell.md, "A link in compact
 * opens the full window as an errand".
 */

import type { ShellState, UIMode } from "@/shared/contracts/shell";
import { launchPlaced } from "./launchShow";

const ERRAND_KEY = "lumasync:errand";

/** For the next page load; the running page keeps its own (`useUIMode`). */
export function noteErrand(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(ERRAND_KEY, "1");
    else sessionStorage.removeItem(ERRAND_KEY);
  } catch {
    // No storage: a reload then forgets the errand, and the page opens in the saved mode.
  }
}

function errandNoted(): boolean {
  try {
    return sessionStorage.getItem(ERRAND_KEY) !== null;
  } catch {
    // As above.
    return false;
  }
}

export interface OpeningMode {
  mode: UIMode;
  errand: boolean;
}

/** The window the page draws for: the saved one, or the full one an errand had open before a reload. */
export function openingMode({ uiMode }: Pick<ShellState, "uiMode">): OpeningMode {
  const errand = launchPlaced() && errandNoted();
  return { mode: errand ? "full" : (uiMode ?? "compact"), errand };
}

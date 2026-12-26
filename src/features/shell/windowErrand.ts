/**
 * An errand: a link in compact opened the full window, and the window button leads back. It lives as long as
 * the page's session, so a reload keeps it and a launch starts without: the saved window mode stays the
 * one the user chose with the window button. See docs/architecture/ui-and-shell.md, "A link in compact
 * opens the full window as an errand".
 */

import type { ShellState, UIMode } from "@/shared/contracts/shell";
import { launchPlaced } from "./launchShow";

const ERRAND_KEY = "lumasync:errand";

/** Compact, moved away from the tray icon by a user whose saved window is the full one. */
const KEPT = "compact";

function note(value: string | null): void {
  try {
    if (value === null) sessionStorage.removeItem(ERRAND_KEY);
    else sessionStorage.setItem(ERRAND_KEY, value);
  } catch {
    // No storage: a reload then forgets the errand, and the page opens in the saved mode.
  }
}

/** For the next page load; the running page keeps its own (`useUIMode`). */
export function noteErrand(on: boolean): void {
  note(on ? "1" : null);
}

/** The same for a compact window that is not the saved one either. */
export function noteKeptCompact(): void {
  note(KEPT);
}

function noted(): string | null {
  try {
    return sessionStorage.getItem(ERRAND_KEY);
  } catch {
    // As above.
    return null;
  }
}

export interface OpeningMode {
  mode: UIMode;
  errand: boolean;
}

/** The window the page draws for: the saved one, or the full one an errand had open before a reload. */
export function openingMode({ uiMode }: Pick<ShellState, "uiMode">): OpeningMode {
  const mark = launchPlaced() ? noted() : null;
  if (mark === KEPT) return { mode: "compact", errand: false };
  return mark === null ? { mode: uiMode ?? "compact", errand: false } : { mode: "full", errand: true };
}

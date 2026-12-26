import type { LightRow } from "@/shared/contracts/lights";
import type { ShellState } from "@/shared/contracts/shell";

/** What the first start leaves behind, so the next one is none. */
export const openedOnce = { uiMode: "full", hasCompletedOnboarding: true } as const satisfies Partial<ShellState>;

/**
 * Nothing was ever set up here. An update is no first start: it finds a light, a window that was chosen, or the
 * first steps done. `lights` is `null` where Rust did not say, and then this is not known to be one.
 */
export function isFirstStart(
  { uiMode, hasCompletedOnboarding }: Pick<ShellState, "uiMode" | "hasCompletedOnboarding">,
  lights: readonly LightRow[] | null,
): boolean {
  return uiMode === undefined && hasCompletedOnboarding !== true && lights !== null && lights.length === 0;
}

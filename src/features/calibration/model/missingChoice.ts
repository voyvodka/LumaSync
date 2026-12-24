import { CAPTURE_DISPLAY_STATE, type CaptureDisplayStatus } from "@/shared/contracts/display";

import type { DisplayAspect } from "./ledLayout";

/** The display the lights were set to follow, while it is not there to be shown. */
export interface MissingChoice {
  /** `null` when it was never seen with a name. */
  name: string | null;
  /** As last seen: the strip is still laid out around it. */
  shape: DisplayAspect | null;
  /** Several connected ones look like it. */
  unsure: boolean;
}

/** `null` while the choice is connected, or where nothing is known of it (`earlierMissing`). */
export function missingChoice(capture: CaptureDisplayStatus | null): MissingChoice | null {
  if (capture === null) return null;
  const { state, width, height } = capture;
  const name = capture.name?.trim() || null;
  const shape = width !== null && height !== null ? { width, height } : null;
  switch (state) {
    case CAPTURE_DISPLAY_STATE.WAITING:
      // No display at all, with nothing chosen: no choice is missing.
      return name === null && shape === null ? null : { name, shape, unsure: false };
    case CAPTURE_DISPLAY_STATE.MISSING:
      return { name, shape, unsure: false };
    case CAPTURE_DISPLAY_STATE.UNSURE:
      return { name, shape, unsure: true };
    default:
      return null;
  }
}

import { useEffect } from "react";

import { holdPreview } from "../previewApi";

/**
 * LED Setup draws LEDs of its own, so the preview's are off the screen while it is open. Told when
 * it changes and once at the start: a reload can leave Rust with the word of the page before it.
 */
export function useHoldPreview(held: boolean): void {
  useEffect(() => {
    void holdPreview(held);
  }, [held]);
}

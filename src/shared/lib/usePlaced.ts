import { useEffect, useState } from "react";

/**
 * True one frame after `ready`: a mark stands where it belongs first and moves only for what changes
 * later, so opening a page is not read as a change. `ready` is false while what it marks is unread.
 */
export function usePlaced(ready = true): boolean {
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    if (!ready) return;
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => {
      cancelAnimationFrame(frame);
      setPlaced(false);
    };
  }, [ready]);
  return ready && placed;
}

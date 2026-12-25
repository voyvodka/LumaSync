import { useEffect, useState } from "react";

/**
 * True one frame after the mount: a mark stands where it belongs first and moves only for what changes
 * later, so opening a page is not read as a change.
 */
export function usePlaced(): boolean {
  const [placed, setPlaced] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setPlaced(true));
    return () => {
      cancelAnimationFrame(frame);
      setPlaced(false);
    };
  }, []);
  return placed;
}

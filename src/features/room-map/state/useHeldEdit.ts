import { useEffect, useRef, useState } from "react";

/** A field or slider dragged across: each step is shown without being saved, and release saves once. */
export function useHeldEdit<T extends object>({
  stored,
  preview,
  same,
  commit,
}: {
  /** The record the value belongs to; the same object after a commit means the map kept it as it was. */
  stored: object;
  /** Shows the value without saving it, `null` the stored one; false when nothing can show it. */
  preview: (next: T | null) => boolean;
  /** Whether the held value is the stored one, so release has nothing to save. */
  same: (held: T) => boolean;
  commit: (held: T) => void;
}) {
  const [held, setHeld] = useState<T | null>(null);
  const putBack = useRef(preview);
  putBack.current = preview;
  const holding = useRef(false);
  holding.current = held !== null;
  // A card that goes away mid-drag never sees the release: the preview goes back, unsaved.
  useEffect(
    () => () => {
      if (holding.current) putBack.current(null);
    },
    [],
  );
  const committedOn = useRef<object | null>(null);
  useEffect(() => {
    const was = committedOn.current;
    committedOn.current = null;
    // Clamped back or refused, no room comes to take the preview's place.
    if (was === stored) putBack.current(null);
  });
  /** False when the value could not be shown held: the caller saves the step instead. */
  const hold = (next: T) => {
    if (!preview(next)) {
      // The view it was held in is gone; kept, release would save it over the steps saved since.
      setHeld(null);
      return false;
    }
    setHeld(next);
    return true;
  };
  // Saved, the preview stays until the room is built with it: putting it back first flashed the old value.
  const release = () => {
    if (!held) return;
    setHeld(null);
    if (same(held)) {
      preview(null);
      return;
    }
    committedOn.current = stored;
    commit(held);
  };
  /** Drops what is held, unsaved; false when nothing is. */
  const cancel = () => {
    if (!held) return false;
    setHeld(null);
    preview(null);
    return true;
  };
  return { held, hold, release, cancel };
}

import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from "react";

/** Says whether anyone can see the notice; the countdown runs only while they can. */
export interface NoticeVisibility {
  isVisible: () => boolean;
  subscribe: (listener: (visible: boolean) => void) => () => void;
}

export interface ExpiringNoticeOptions<T> {
  /** Which values time out. The rest stay until they are replaced. */
  expires?: (notice: T) => boolean;
  /** Must keep one identity, or the countdown restarts on every render. */
  visibility?: NoticeVisibility;
}

export interface ExpiringNotice<T> {
  notice: T | null;
  /** A plain state setter: the countdown restarts only when the value changes. */
  set: Dispatch<SetStateAction<T | null>>;
  /** A new occurrence: the countdown restarts even for the value already shown. */
  report: (notice: T) => void;
  /** Keeps the notice up with no countdown until the next `report` or `clear`. */
  hold: () => void;
  clear: () => void;
}

/**
 * A notice that takes itself down `time` ms after it is raised, or as long as `time` says for its value. The timer lives in
 * its own effect, keyed on what it clears: started by whatever raises the
 * notice, it is lost when that effect re-runs. See docs/architecture/ui-and-shell.md.
 */
export function useExpiringNotice<T>(time: number | ((notice: T) => number), options: ExpiringNoticeOptions<T> = {}): ExpiringNotice<T> {
  const { expires, visibility } = options;
  const [notice, set] = useState<T | null>(null);
  const [occurrence, setOccurrence] = useState(0);
  const [held, setHeld] = useState(false);
  const counting = notice !== null && !held && (expires?.(notice) ?? true);
  const ms = typeof time === "number" ? time : notice === null ? 0 : time(notice);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new notice or occurrence restarts the countdown.
  useEffect(() => {
    if (!counting) return;
    let timer: number | null = null;
    const stop = () => {
      if (timer !== null) window.clearTimeout(timer);
      timer = null;
    };
    const start = () => {
      timer = window.setTimeout(() => {
        timer = null;
        set(null);
      }, ms);
    };
    if (visibility === undefined) {
      start();
      return stop;
    }
    if (visibility.isVisible()) start();
    // Hidden before it ran out, it waits for the next look in full.
    const unsubscribe = visibility.subscribe((visible) => {
      if (!visible) stop();
      else if (timer === null) start();
    });
    return () => {
      unsubscribe();
      stop();
    };
  }, [counting, notice, occurrence, ms, visibility]);

  const report = useCallback((next: T) => {
    setHeld(false);
    set(next);
    setOccurrence((count) => count + 1);
  }, []);
  const hold = useCallback(() => setHeld(true), []);
  const clear = useCallback(() => {
    setHeld(false);
    set(null);
  }, []);

  return { notice, set, report, hold, clear };
}

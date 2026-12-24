import { useRef } from "react";

/** What a drag across a field began on, to work each step out from: told from the last step, a value a limit had
 *  pushed or cut on the way stayed so on the way back. */
export function useDragStart<T>(now: T) {
  const began = useRef<T | null>(null);
  return {
    /** `now` for a step that is not `held`: typed, or an arrow key's. */
    from: (held?: boolean): T => {
      const start = began.current ?? now;
      if (held) began.current = start;
      return start;
    },
    end: () => {
      began.current = null;
    },
  };
}

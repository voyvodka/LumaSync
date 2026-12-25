import { useLayoutEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";

import type { AboveFrame } from "@/features/room-view/ui/aboveView";

type Follower = (frame: AboveFrame | null) => void;

export interface AboveFeed {
  report: Follower;
  follow: (tell: Follower) => () => void;
}

/** Where the plan lies in the view from above, from the view to what is drawn over it. */
export function useAboveFeed(): AboveFeed {
  return useMemo(() => {
    let last: AboveFrame | null = null;
    const followers = new Set<Follower>();
    return {
      report(frame) {
        last = frame;
        for (const tell of followers) tell(frame);
      },
      follow(tell) {
        followers.add(tell);
        tell(last);
        return () => followers.delete(tell);
      },
    };
  }, []);
}

const same = (a: AboveFrame | null, b: AboveFrame | null): boolean =>
  a === b || (a !== null && b !== null && a.pxPerMetre === b.pxPerMetre && a.x === b.x && a.y === b.y && a.height === b.height && a.drawn === b.drawn && !a.held && !b.held && a.strip === b.strip && a.squares.length === 0 && b.squares.length === 0);

/** The frame just drawn, in time to be painted with it: a render later, the marks trailed the room as it moved. */
export function useAboveFrame({ follow }: AboveFeed): AboveFrame | null {
  const [frame, setFrame] = useState<AboveFrame | null>(null);
  useLayoutEffect(() => {
    let mounting = true;
    let shown: AboveFrame | null = null;
    const stop = follow((next) => {
      if (same(shown, next)) return;
      shown = next;
      // None is said as the view goes, from inside React's own work.
      if (mounting || next === null) setFrame(next);
      else flushSync(() => setFrame(next));
    });
    mounting = false;
    return stop;
  }, [follow]);
  return frame;
}

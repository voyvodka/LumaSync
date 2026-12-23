import { useMemo } from "react";

import type { StandingSpot } from "@/features/room-view/ui/standingSpot";

export type FollowSpot = (place: (spot: StandingSpot | null) => void) => () => void;

/** Where the selected light stands on screen, handed from the 3D view to what stands beside it
 *  without a render: the view reports after each frame it draws, and draws none while nothing moves. */
export function useStandingSpot(): { report: (spot: StandingSpot | null) => void; follow: FollowSpot } {
  return useMemo(() => {
    let last: StandingSpot | null = null;
    const followers = new Set<(spot: StandingSpot | null) => void>();
    return {
      report(spot) {
        last = spot;
        for (const place of followers) place(spot);
      },
      // The one it missed first: what appears between two frames has none coming.
      follow(place) {
        followers.add(place);
        place(last);
        return () => followers.delete(place);
      },
    };
  }, []);
}

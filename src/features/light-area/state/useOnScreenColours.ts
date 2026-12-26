import { useEffect, useRef, useState } from "react";

import { lampColours, ON_SCREEN_STATUS } from "@/shared/contracts/onScreen";

import { subscribeOnScreenColors } from "../onScreenApi";

export interface LampColours {
  /** By channel, three bytes as a screen shows them. */
  lamps: ReadonlyMap<number, Uint8Array>;
}

/** Hands on the last frame at once, then each as it comes, and `null` once none follow. */
export type ListenLampColours = (draw: (colours: LampColours | null) => void) => () => void;

/** The lamps' colours while something is set on the screen. Frames never render the page. */
export function useOnScreenColours(): ListenLampColours {
  const last = useRef<LampColours | null>(null);
  const [draws] = useState(() => new Set<(colours: LampColours | null) => void>());

  useEffect(() => {
    let alive = true;
    void subscribeOnScreenColors((frame) => {
      if (!alive) return;
      last.current = { lamps: lampColours(frame) };
      for (const draw of draws) draw(last.current);
    }).then(({ code }) => {
      if (code !== ON_SCREEN_STATUS.SUBSCRIBED) console.warn(`[LumaSync] the lamps have no colour here: ${code}`);
    });
    return () => {
      alive = false;
    };
  }, [draws]);

  const [listen] = useState<ListenLampColours>(() => (draw: Parameters<ListenLampColours>[0]) => {
    draws.add(draw);
    draw(last.current);
    return () => draws.delete(draw);
  });
  return listen;
}

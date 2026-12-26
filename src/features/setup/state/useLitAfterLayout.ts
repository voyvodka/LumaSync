import { useCallback, useEffect, useRef, useState } from "react";

import { lightAdded } from "@/features/lights/state/lightAdded";
import { useLightRows } from "@/features/lights/state/lightsStore";
import type { LightId, LightRow } from "@/shared/contracts/lights";

type Layout = "none" | "missing" | "there";

/**
 * "Light it" on a strip whose LEDs nobody has set up leads to LED Setup first. Once that is saved the press is
 * answered: the lights come on, unless a mode runs already, which the strip joins by itself.
 */
export function useLitAfterLayout({ lightsOff, turnOn }: { lightsOff: boolean; turnOn: () => void }): void {
  const [wanted, setWanted] = useState<LightId | null>(null);
  useEffect(() => lightAdded.subscribe(({ id }) => setWanted(id)), []);

  const layout = useLightRows(
    useCallback(
      (rows: readonly LightRow[] | null): Layout => {
        const light = rows?.find(({ id }) => id === wanted);
        if (light === undefined) return "none";
        return light.layout === null ? "missing" : "there";
      },
      [wanted],
    ),
  );
  const latest = useRef({ lightsOff, turnOn });
  latest.current = { lightsOff, turnOn };
  // Off by hand after the press is the newer word.
  const wasOff = useRef(lightsOff);
  useEffect(() => {
    if (lightsOff && !wasOff.current) setWanted(null);
    wasOff.current = lightsOff;
  }, [lightsOff]);
  // Only one that lacked it: a strip that was given another controller has its layout.
  const lacked = useRef<LightId | null>(null);
  useEffect(() => {
    if (wanted === null) return;
    if (layout === "missing") {
      lacked.current = wanted;
      return;
    }
    if (layout === "there" && lacked.current === wanted && latest.current.lightsOff) latest.current.turnOn();
    lacked.current = null;
    setWanted(null);
  }, [wanted, layout]);
}

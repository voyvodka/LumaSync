import { lazy, Suspense, useEffect, useRef } from "react";

import type { LightTone } from "@/features/lights/model/lightState";
import type { HueFixture } from "@/shared/contracts/roomMap";

import { type ColourOf, paintsColour } from "../state/liveColours";
import styles from "./LookMark.module.css";

const LampGlyph = lazy(() => import("@/features/room-map/ui/objects/LampGlyph").then((module) => ({ default: module.LampGlyph })));

export interface LookMarkProps {
  /** `null` while it is looked up: the place stays empty. */
  look: HueFixture | null;
  /** Whose colour it has; without one it is dark. */
  colour?: ColourOf;
  /** How the light is, as a dot on its corner. */
  tone?: LightTone;
}

/** What a light is, small and plain, in the colour it has now. The same drawings the room's lists have. */
export function LookMark({ look, colour, tone }: LookMarkProps) {
  const ref = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    const mark = ref.current;
    if (!mark || colour === undefined) return;
    return paintsColour(colour, (now) => {
      for (const part of ["--lm-lit", "--lm-burns"]) mark.style.setProperty(part, now);
    });
  }, [colour]);
  return (
    <span ref={ref} className={styles.mark} data-testid="look-mark" data-look={look ?? undefined} aria-hidden="true">
      <Suspense fallback={null}>{look && <LampGlyph look={look} />}</Suspense>
      {tone && <i className={styles.tone} data-tone={tone} />}
    </span>
  );
}

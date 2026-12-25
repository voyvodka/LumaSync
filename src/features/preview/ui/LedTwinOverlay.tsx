/**
 * LedTwinOverlay — the click-through "digital twin" of the physical strip.
 *
 * Rendered in its own borderless, transparent, click-through webview window
 * over the display Ambilight captures. `main.tsx` routes to this component when
 * the window label starts with `led-twin-overlay-`.
 *
 * Correctness contract: `twin LED #N === physical strip LED #N`. The layout is
 * the one the running mode uses (`useTwinFeed`), placed through
 * `computeTwinLedPositions`, which REUSES the canonical `buildLedSequence`
 * ordering; the frame's `leds` buffer is in that same order, so `leds[N]` is
 * the colour of the dot at `positions[N]`.
 *
 * A frame goes from the channel to the canvas (`TwinPainter`) and to the lamps'
 * own elements, and renders nothing: React only learns which lamps there are.
 */

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";

import type { TwinLamp } from "@/shared/contracts/preview";
import { useTwinFeed, type TwinView } from "../state/useTwinFeed";
import type { Rgb } from "../twinFrame";
import { TwinPainter } from "./twinPainter";
import styles from "./LedTwinOverlay.module.css";

const NO_LAMPS: readonly TwinLamp[] = [];

function colourChips(chips: ReadonlyArray<HTMLSpanElement | null>, colours: readonly Rgb[]): void {
  colours.forEach(([r, g, b], i) => {
    const chip = chips[i];
    if (chip) chip.style.background = `rgb(${r}, ${g}, ${b})`;
  });
}

export function LedTwinOverlay() {
  const { t } = useTranslation();
  const bandRef = useRef<HTMLCanvasElement>(null);
  const dotsRef = useRef<HTMLCanvasElement>(null);
  const painterRef = useRef<TwinPainter | null>(null);
  const [lamps, setLamps] = useState(NO_LAMPS);
  const chipsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const lampColoursRef = useRef<readonly Rgb[]>([]);
  const [, setFailure] = useState<null>(null);

  // Set the window title from the localized aria label so the overlay is
  // identifiable to AT / window managers even though the visual layer is
  // aria-hidden (it is a decorative ambient mirror).
  useEffect(() => {
    if (typeof document === "undefined") return;
    document.title = t("preview:twin.ariaLabel");
    // The twin lives in a transparent OS window, but index.html's global
    // styles paint an opaque app background on <body>. Neutralize it on this
    // window only so the desktop / app behind stays fully visible — the twin
    // is the edge band and its dots, never a backdrop.
    document.documentElement.style.background = "transparent";
    document.documentElement.style.colorScheme = "normal";
    document.body.style.background = "transparent";
    const root = document.getElementById("root");
    if (root) root.style.background = "transparent";
  }, [t]);

  useLayoutEffect(() => {
    if (!bandRef.current || !dotsRef.current) return;
    const painter = new TwinPainter(bandRef.current, dotsRef.current);
    painterRef.current = painter;
    const onResize = () => painter.fit();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const [view] = useState<TwinView>(() => {
    // A throw outside a render reaches no error boundary, and the next frame would throw again.
    const guarded = (draw: () => void) => {
      try {
        draw();
      } catch (error) {
        setFailure(() => {
          throw error;
        });
      }
    };
    let shown = NO_LAMPS;
    const show = (next: readonly TwinLamp[]) => {
      if (next === shown) return;
      shown = next;
      setLamps(next);
    };
    return {
      layout: (layout) =>
        guarded(() => {
          show(NO_LAMPS);
          painterRef.current?.layout(layout);
        }),
      frame: (frame, layout) =>
        guarded(() => {
          painterRef.current?.frame(frame.leds);
          // A frame cut for another set of lamps waits.
          const fits = frame.lamps.length === layout.lamps.length;
          lampColoursRef.current = fits ? frame.lamps : [];
          show(fits ? layout.lamps : NO_LAMPS);
          colourChips(chipsRef.current, lampColoursRef.current);
        }),
    };
  });
  useTwinFeed(view);
  // Chips that have just appeared, coloured before they are seen.
  useLayoutEffect(() => colourChips(chipsRef.current, lampColoursRef.current));

  return (
    <div className={styles.root} aria-hidden="true">
      <canvas ref={bandRef} className={styles.layer} data-testid="twin-band" />
      <canvas ref={dotsRef} className={styles.layer} data-testid="twin-dots" />

      {/* Each Hue lamp where the layout puts it: where it samples the screen, or in a row along the
          bottom when the room map does not place it. */}
      {lamps.map((lamp, i) => (
        <span
          key={`hue-${lamp.id}`}
          ref={(chip) => {
            chipsRef.current[i] = chip;
          }}
          className={styles.hueChip}
          data-testid="twin-lamp"
          style={{ "--lamp-x": `${lamp.x * 100}%`, "--lamp-y": `${lamp.y * 100}%` } as CSSProperties}
        >
          {lamp.name === null ? null : <span className={styles.lampName}>{lamp.name}</span>}
        </span>
      ))}
    </div>
  );
}

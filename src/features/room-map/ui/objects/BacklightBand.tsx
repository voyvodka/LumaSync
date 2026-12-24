// The strip behind the screen on the plan: a thin dark tape along the panel's back with its LEDs on it, in
// the running mode's colours. Its shape is on its card and in 3D; from above it is one line.
import { type PointerEvent, useId } from "react";

import { hexCss } from "@/features/room-view/model/roomMood";

import type { PlanBacklight } from "../../model/planBacklight";
import styles from "./BacklightBand.module.css";

/** Screen pixels, whatever the zoom: at the room's scale the tape would be under one. */
const TAPE_PX = 5;
const LED_PX = 3;
/** Clear of the panel, which is drawn 5 px deep about the screen's middle. */
const OFF_PX = 5.5;
const HIT_PX = 13;
/** LEDs closer than this run together, so they are one line. */
const APART_PX = 3;
const TAPE = "#15151a";

export function BacklightBand({
  objectId,
  band,
  stops,
  pxPerMeter,
  zoom,
  selected,
  locked,
  left,
  ...press
}: {
  objectId: string;
  band: PlanBacklight;
  /** The strip's colours, left to right. */
  stops: readonly number[];
  pxPerMeter: number;
  zoom: number;
  selected: boolean;
  locked: boolean;
  /** Being carried off: what stays is where it came from. */
  left: boolean;
  onPointerDown: (event: PointerEvent<SVGPathElement>) => void;
  onPointerMove: (event: PointerEvent<SVGPathElement>) => void;
  onPointerUp: (event: PointerEvent<SVGPathElement>) => void;
  onPointerCancel: () => void;
  onLostPointerCapture: () => void;
  onClick: (event: React.MouseEvent<SVGPathElement>) => void;
}) {
  const colours = useId();
  const px = (metres: number) => metres * pxPerMeter;
  const at = (x: number) => ({ x: px(band.x + x), y: px(band.y + band.bend * ((2 * x) / band.width) ** 2) });
  /** A piece of the screen's own curve, moved back by `off` pixels. */
  const along = (from: number, to: number, off: number) => {
    const [a, b] = [at(from), at(to)];
    const slope = (8 * band.bend * from) / band.width ** 2;
    const up = off / zoom;
    return `M${a.x} ${a.y - up} Q${(a.x + b.x) / 2} ${a.y + (slope * (b.x - a.x)) / 2 - up} ${b.x} ${b.y - up}`;
  };
  const [start, end] = [band.runs[0]!.from, band.runs[band.runs.length - 1]!.to];
  const whole = along(start, end, OFF_PX);
  return (
    <svg className={styles.band} data-object-id={objectId} data-selected={selected || undefined} data-locked={(selected && locked) || undefined} data-left={left || undefined}>
      <defs>
        <linearGradient id={colours} gradientUnits="userSpaceOnUse" x1={at(start).x} y1="0" x2={at(end).x} y2="0">
          {stops.map((stop, i) => (
            <stop key={i} offset={stops.length > 1 ? i / (stops.length - 1) : 0} stopColor={hexCss(stop)} />
          ))}
        </linearGradient>
      </defs>
      <g fill="none">
        <path className={styles.ring} d={whole} strokeWidth={(TAPE_PX + 3) / zoom} strokeLinecap="round" />
        <path d={whole} stroke={TAPE} strokeWidth={TAPE_PX / zoom} />
        {band.runs.map((run) => (
          <path
            key={run.from}
            data-leds={run.leds}
            d={along(run.from, run.to, OFF_PX)}
            stroke={`url(#${CSS.escape(colours)})`}
            strokeWidth={LED_PX / zoom}
            {...((px(run.to - run.from) * zoom) / run.leds >= APART_PX ? { pathLength: run.leds, strokeDasharray: "0.64 0.36", strokeDashoffset: -0.18 } : {})}
          />
        ))}
        <path className={styles.hit} d={along(start, end, OFF_PX + (HIT_PX - TAPE_PX) / 2)} stroke="transparent" strokeWidth={HIT_PX / zoom} {...press} />
      </g>
    </svg>
  );
}

// How a strip is laid behind the screen beside its one time round: a second one a tape's width further in, or to and
// fro across it. What `led_laps.rs` in Rust lights; one fixture holds both (`stripLaps.parity.json`).
import { buildLedSequence, SEGMENT_ORDER } from "@/features/calibration/model/indexMapping";
import { gapRightCount } from "@/features/calibration/model/startPoint";
import type { LedCalibrationConfig, LedSegmentCounts } from "@/shared/contracts/calibration";
import type { StripTape } from "@/shared/contracts/strips";

import { saidLeds } from "./stripTape";

/** How much shorter an edge of the second lap is, in metres: 12 mm further in at both of its ends. */
const SHORTER_BY_M = 0.024;

export interface SecondLap {
  /** Its own edges, start and way. */
  layout: LedCalibrationConfig;
  /** How many of them the strip has: it can end before the lap does. */
  leds: number;
}

const sum = (counts: LedSegmentCounts) => SEGMENT_ORDER.reduce((all, edge) => all + counts[edge], 0);

type Counted = Pick<LedCalibrationConfig, "counts">;

/** The edges of a second lap and how many of its LEDs the strip has, whether or not it was chosen; null where nothing
 *  is left over. */
export function lapEdges({ counts }: Counted, tape: StripTape): { counts: LedSegmentCounts; leds: number } | null {
  const first = sum(counts);
  const over = saidLeds(first, tape) - first;
  if (over <= 0 || first === 0) return null;
  const by = Math.max(Math.round(SHORTER_BY_M * (tape.ledsPerMeter ?? 0)), 1);
  const shorter = (count: number) => (count === 0 ? 0 : Math.max(count - by, 1));
  const inner = { top: shorter(counts.top), right: shorter(counts.right), bottom: shorter(counts.bottom), left: shorter(counts.left) };
  return { counts: inner, leds: Math.min(over, sum(inner)) };
}

const lapsTwice = (tape: StripTape) => tape.rows === undefined && tape.laps === 2;

/** How many LEDs of a strip that goes round twice are on its second lap. */
export const lapLeds = (layout: Counted, tape: StripTape): number => (lapsTwice(tape) ? (lapEdges(layout, tape)?.leds ?? 0) : 0);

/** How many LEDs of the strip get light. */
export const litLeds = (layout: Counted, tape: StripTape): number =>
  tape.rows === undefined ? sum(layout.counts) + lapLeds(layout, tape) : saidLeds(sum(layout.counts), tape);

/** A strip laid to and fro across the back of the screen, all of it lit. */
export interface Zigzag {
  leds: number;
  perLine: number;
  lines: number;
  /** Its lines run across; else up and down. */
  isAcross: boolean;
  fromRight: boolean;
  fromBottom: boolean;
}

/** It begins at the corner its first LED is nearest to and runs the way it leaves that along the layout. */
export function zigzagOf(layout: LedCalibrationConfig, tape: StripTape): Zigzag | null {
  const first = tape.rows === undefined ? undefined : buildLedSequence(layout)[0];
  if (!first || tape.rows === undefined) return null;
  const { segment: edge, localIndex } = first;
  const gap = edge === "bottom" && layout.counts.bottom >= 2 ? layout.bottomMissing : 0;
  const pitch = localIndex + (gap > 0 && localIndex >= gapRightCount(layout.counts.bottom) ? gap : 0);
  const isPastMiddle = 2 * pitch + 1 > layout.counts[edge] + gap;
  const [fromRight, fromBottom] = {
    top: [isPastMiddle, false],
    right: [true, isPastMiddle],
    bottom: [!isPastMiddle, true],
    left: [false, !isPastMiddle],
  }[edge] as [boolean, boolean];
  const leds = litLeds(layout, tape);
  const perLine = Math.max(Math.ceil(leds / tape.rows), 1);
  return { leds, perLine, lines: Math.ceil(leds / perLine), isAcross: (fromRight === fromBottom) === (layout.direction === "cw"), fromRight, fromBottom };
}

/** Where its LED `at` is, from 0 at the left and at the top to 1. */
export function zigzagPlace({ perLine, lines, isAcross, fromRight, fromBottom }: Zigzag, at: number): { x: number; y: number } {
  const [line, onIt] = [Math.floor(at / perLine), at % perLine];
  const there = (onIt + 0.5) / perLine;
  const along = line % 2 === 0 ? there : 1 - there;
  const down = (line + 0.5) / lines;
  const [x, y] = isAcross ? [along, down] : [down, along];
  return { x: fromRight ? 1 - x : x, y: fromBottom ? 1 - y : y };
}

/** The second lap of a strip that goes round twice. */
export function secondLap(layout: LedCalibrationConfig, tape: StripTape): SecondLap | null {
  const edges = lapsTwice(tape) ? lapEdges(layout, tape) : null;
  if (!edges) return null;
  // Past a dark edge or the stand's gap a tape in one piece cannot go on, so it turns and comes back.
  const back = layout.bottomMissing > 0 || SEGMENT_ORDER.some((edge) => layout.counts[edge] === 0);
  const first = buildLedSequence(layout);
  const from = first[back ? first.length - 1 : 0]!;
  const [was, is] = [layout.counts[from.segment], edges.counts[from.segment]];
  return {
    layout: {
      ...layout,
      counts: edges.counts,
      startAnchor: `${from.segment}-start`,
      startLocalIndex: Math.min(Math.max(from.localIndex - (Math.floor(was / 2) - Math.floor(is / 2)), 0), is - 1),
      direction: (layout.direction === "cw") !== back ? "cw" : "ccw",
      totalLeds: sum(edges.counts),
    },
    leds: edges.leds,
  };
}

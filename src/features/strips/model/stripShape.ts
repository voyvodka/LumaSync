// The strip behind a screen in its true shape: LED Setup's edge counts, gap, start and direction laid on
// the screen's back. Free of three.js, since the 3D room, the plan and the strip's card all draw from it.
import { buildLedSequence } from "@/features/calibration/model/indexMapping";
import { gapRightCount } from "@/features/calibration/model/startPoint";
import type { LedCalibrationConfig, LedSegmentKey } from "@/shared/contracts/calibration";

import { foldBeside, foldRoom } from "./stripFold";
import { type SecondLap, type Zigzag, zigzagPlace } from "./stripLaps";

/** How far in from the panel's edge the middle of the tape runs. */
export const TAPE_INSET_M = 0.016;
/** How much further in it runs the second time round. */
const LAP_INSET_M = 0.012;
/** Two runs whose ends are further apart than this are joined by a cable, not by a folded corner. */
const CORNER_M = 0.03;
/** A folded leftover: how far in from the panel's edge it stays, and its rows from each other. */
const FOLD_INSET_M = 0.04;
const FOLD_STEP_M = 0.014;
const FOLD_LEAST_M = 0.04;

/** Metres from the screen's middle, x to the right as seen from the front and y up. */
export interface ShapeLed {
  x: number;
  y: number;
  edge: LedSegmentKey;
}

/** A straight piece of tape, from where the light enters it to where it leaves. */
export interface ShapeRun {
  edge: LedSegmentKey;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  leds: number;
  /** Of the second lap. */
  inner?: true;
  /** A line of a strip that lies to and fro. */
  line?: true;
}

/** One row of the leftover, the way the tape goes on from the last LED. */
export type SpareRow = Omit<ShapeRun, "edge" | "inner" | "line">;

/** What is known of the tape beside its layout. */
export interface ShapeTape {
  ledsPerMeter?: number;
  /** What goes round again. */
  second?: SecondLap | null;
  /** It lies to and fro, and not round the screen. */
  zigzag?: Zigzag | null;
  /** LEDs past the last one that is lit. */
  spare?: number;
}

export interface StripShape {
  /** In the order the light runs. */
  leds: ShapeLed[];
  runs: ShapeRun[];
  /** Each a way from one run's end to the next one's start, as points. */
  cables: [number, number][][];
  /** The leftover folded to and fro beside the last LED; empty where nothing is left over. It is there to be seen:
   *  how it really lies nobody has said. */
  spare: SpareRow[];
}

const DIRECTION: Record<LedSegmentKey, readonly [number, number]> = { top: [1, 0], right: [0, -1], bottom: [-1, 0], left: [0, 1] };

/**
 * With the tape's density known a run has its own length, centred on its edge and squeezed only where it
 * is longer; without, its LEDs are spread evenly over the edge and nothing is claimed.
 */
export function stripShape(layout: LedCalibrationConfig, screen: { width: number; height: number }, { ledsPerMeter, second, zigzag, spare = 0 }: ShapeTape = {}): StripShape {
  const laps = [zigzag ? layToAndFro(zigzag, screen) : layRound(layout, screen, ledsPerMeter)];
  if (second) laps.push(layRound(second.layout, screen, ledsPerMeter, second.leds));
  const runs = laps.flatMap((lap) => lap.runs);
  const leds = laps.flatMap((lap) => lap.leds);

  const cables = runs.slice(1).flatMap((to, i): [number, number][][] => {
    const from = runs[i]!;
    const [dx, dy] = [to.x0 - from.x1, to.y0 - from.y1];
    if (Math.hypot(dx, dy) <= CORNER_M) return [];
    const ends: [number, number][] = [[from.x1, from.y1], [to.x0, to.y0]];
    if (Math.abs(dx) < 1e-6 || Math.abs(dy) < 1e-6) return [ends];
    // On along the edge it leaves while the way leads there, else straight off it, so it never runs back over the tape.
    const level = from.y0 === from.y1;
    const onward = (from.x1 - from.x0) * dx + (from.y1 - from.y0) * dy > 0;
    return [[ends[0]!, level === onward ? [to.x0, from.y1] : [from.x1, to.y0], ends[1]!]];
  });

  const last = leds[leds.length - 1];
  const lastRun = runs[runs.length - 1];
  const pitch = ledsPerMeter ? 1 / ledsPerMeter : laps[laps.length - 1]!.pitch;
  const fold = last && lastRun && spare > 0 ? spareRows({ x: lastRun.x1, y: lastRun.y1, edge: last.edge }, spare, pitch, screen) : [];

  return { leds, runs, cables, spare: fold };
}

function layToAndFro(zigzag: Zigzag, screen: { width: number; height: number }): Pick<StripShape, "leds" | "runs"> & { pitch: number } {
  const [W, H] = [Math.max(screen.width - 2 * TAPE_INSET_M, 0.01), Math.max(screen.height - 2 * TAPE_INSET_M, 0.01)];
  const leds = Array.from({ length: zigzag.leds }, (_, at): ShapeLed => {
    const { x, y } = zigzagPlace(zigzag, at);
    return { x: (x - 0.5) * W, y: (0.5 - y) * H, edge: y < 0.5 ? "top" : "bottom" };
  });
  const pitch = (zigzag.isAcross ? W : H) / zigzag.perLine;
  const runs = Array.from({ length: zigzag.lines }, (_, line): ShapeRun => {
    const own = leds.slice(line * zigzag.perLine, (line + 1) * zigzag.perLine);
    const [first, last] = [own[0]!, own[own.length - 1]!];
    const way = (line % 2 === 0 ? 1 : -1) * ((zigzag.isAcross ? zigzag.fromRight : !zigzag.fromBottom) ? -1 : 1) * (pitch / 2);
    const [dx, dy] = zigzag.isAcross ? [way, 0] : [0, way];
    return { edge: first.edge, x0: first.x - dx, y0: first.y - dy, x1: last.x + dx, y1: last.y + dy, leds: own.length, line: true };
  });
  return { leds, runs, pitch };
}

/** One time round the screen; with `most`, as far as that many LEDs go. */
function layRound(layout: LedCalibrationConfig, screen: { width: number; height: number }, ledsPerMeter: number | undefined, most?: number): Pick<StripShape, "leds" | "runs"> & { pitch: number } {
  const inset = TAPE_INSET_M + (most === undefined ? 0 : LAP_INSET_M);
  const W = Math.max(screen.width - 2 * inset, 0.01);
  const H = Math.max(screen.height - 2 * inset, 0.01);
  const { counts } = layout;
  const gap = counts.bottom >= 2 ? layout.bottomMissing : 0;
  const right = gapRightCount(counts.bottom);
  const pitchOf = (edge: LedSegmentKey) => {
    const pitches = Math.max(counts[edge] + (edge === "bottom" ? gap : 0), 1);
    const span = edge === "top" || edge === "bottom" ? W : H;
    return { pitches, pitch: Math.min(span, ledsPerMeter ? pitches / ledsPerMeter : span) / pitches };
  };
  /** `along` metres past the edge's middle, the way its LEDs count. */
  const at = (edge: LedSegmentKey, along: number): readonly [number, number] => {
    const [dx, dy] = DIRECTION[edge];
    return [dx * along + (edge === "right" ? W / 2 : edge === "left" ? -W / 2 : 0), dy * along + (edge === "top" ? H / 2 : edge === "bottom" ? -H / 2 : 0)];
  };

  const placed = buildLedSequence(layout).slice(0, most).map(({ segment: edge, localIndex }) => {
    const { pitches, pitch } = pitchOf(edge);
    const slot = localIndex + (edge === "bottom" && gap > 0 && localIndex >= right ? gap : 0);
    return { edge, slot, pitch, along: (slot + 0.5 - pitches / 2) * pitch };
  });

  const runs: ShapeRun[] = [];
  for (let i = 0; i < placed.length; ) {
    const first = placed[i]!;
    let j = i;
    while (placed[j + 1]?.edge === first.edge && Math.abs(placed[j + 1]!.slot - placed[j]!.slot) === 1) j++;
    const last = placed[j]!;
    // A run of one goes the way the strip does; its two ends only name its length.
    const way = Math.sign(last.along - first.along) || (layout.direction === "ccw" ? -1 : 1);
    const [x0, y0] = at(first.edge, first.along - (way * first.pitch) / 2);
    const [x1, y1] = at(first.edge, last.along + (way * first.pitch) / 2);
    runs.push({ edge: first.edge, x0, y0, x1, y1, leds: j - i + 1, ...(most !== undefined && { inner: true }) });
    i = j + 1;
  }

  const leds = placed.map(({ edge, along }) => ({ x: at(edge, along)[0], y: at(edge, along)[1], edge }));
  return { leds, runs, pitch: placed[placed.length - 1]?.pitch ?? 0 };
}

function spareRows(last: ShapeLed, leds: number, pitch: number, screen: { width: number; height: number }): SpareRow[] {
  const across = last.edge === "top" || last.edge === "bottom";
  const room = foldRoom(screen, FOLD_INSET_M);
  const length = leds * pitch;
  // About twice as high as it is wide, and wider where it would not fit the screen's height.
  const wanted = Math.max(Math.sqrt((length * FOLD_STEP_M) / 2), (length * FOLD_STEP_M) / room.height, FOLD_LEAST_M);
  const perRow = Math.max(1, Math.round(Math.min(wanted, room.width) / pitch));
  const rows = Math.ceil(leds / perRow);
  const step = Math.min(FOLD_STEP_M, room.height / rows);
  const width = Math.min(perRow, leds) * pitch;
  const middle = foldBeside(last, across, screen, { width, height: (rows - 1) * step }, FOLD_INSET_M);
  const down = last.y > 0 ? -1 : 1;
  return Array.from({ length: rows }, (_, i) => {
    const count = Math.min(perRow, leds - i * perRow);
    const way = (i % 2 === 0 ? -1 : 1) * (last.x < 0 ? -1 : 1);
    const from = middle.x - (way * width) / 2;
    const y = middle.y + down * (i - (rows - 1) / 2) * step;
    return { x0: from, y0: y, x1: from + way * count * pitch, y1: y, leds: count };
  });
}

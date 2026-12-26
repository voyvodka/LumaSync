import { TAPE_INSET_M } from "@/features/strips/model/stripShape";
import { MAX_ROWS, MIN_ROWS, readTape, saidLeds, spareLeds } from "@/features/strips/model/stripTape";
import { clamp } from "@/shared/lib/math";
import type { StripTape } from "@/shared/contracts/strips";

import { sumSegmentCounts } from "./contracts";
import { aspectOf, distribute, EDGES, minTotal, type DisplayAspect, type LayoutDraft } from "./ledLayout";

/** A screen in the room, in metres. */
export interface ScreenSize {
  width: number;
  height: number;
}

/** A screen of another shape than the display is another screen, or its size was never set. */
const SAME_SHAPE = 0.03;
/** What is over by less is the difference between a tape on a table and one on a screen's back. */
const LEAST_SPARE = 3;
const LEAST_SPARE_SHARE = 0.05;

/** About how many LEDs of a tape go along the lit edges of a screen, less what the stand's gap holds none of. */
export function ledsRound({ counts, gap }: Pick<LayoutDraft, "counts" | "gap">, screen: ScreenSize, ledsPerMeter: number): number {
  const along = { width: Math.max(0, screen.width - 2 * TAPE_INSET_M), height: Math.max(0, screen.height - 2 * TAPE_INSET_M) };
  const metres = EDGES.filter((edge) => counts[edge] > 0).reduce((sum, edge) => sum + (edge === "top" || edge === "bottom" ? along.width : along.height), 0);
  return Math.max(0, Math.floor(metres * ledsPerMeter + 1e-6) - (counts.bottom > 0 ? gap : 0));
}

export interface SpareOffer {
  fits: number;
  spare: number;
}

/** What could be taken off the edges, where the room knows the size of the screen and it is clearly too many. Never
 *  asked again once the strip's own length is there: an edge that is longer then is the user's word on it. */
export function spareOffer(draft: LayoutDraft, tape: StripTape, ledsPerMeter: number | undefined, screen: ScreenSize | null, display: DisplayAspect): SpareOffer | null {
  if (tape.leds !== undefined || tape.rows !== undefined || ledsPerMeter === undefined || !screen) return null;
  const shown = aspectOf(display);
  if (Math.abs((screen.width * shown.height) / (screen.height * shown.width) - 1) > SAME_SHAPE) return null;
  const said = sumSegmentCounts(draft.counts);
  const fits = ledsRound(draft, screen, ledsPerMeter);
  const spare = said - fits;
  if (fits < minTotal(draft) || spare < LEAST_SPARE || spare < said * LEAST_SPARE_SHARE) return null;
  return { fits, spare };
}

export interface StripDraft {
  draft: LayoutDraft;
  tape: StripTape;
}

const without = ({ leds: _leds, laps: _laps, ...tape }: StripTape): StripTape => tape;

/** `leds` stays only while something is left over: with the last of it on the edges, their total is the length again,
 *  and nothing goes round twice. */
export const tapeBeside = (tape: StripTape, lit: number): StripTape =>
  tape.leds !== undefined && tape.leds > lit ? tape : tape.leds === undefined && tape.laps === undefined ? tape : without(tape);

/** How a strip lies behind the screen. */
export type Laid = "once" | "twice" | "rows";

export const laidOf = (tape: StripTape): Laid => (tape.rows !== undefined ? "rows" : tape.laps === 2 ? "twice" : "once");

/** Twice round: the first lap as long as the screen takes, or half of the strip where nobody knows its size. The density
 *  says how much shorter the second is, so one only the room has is taken over with it. */
function withTwoLaps({ draft, tape }: StripDraft, leds: number, fits: number | undefined, ledsPerMeter: number | undefined, display: DisplayAspect): StripDraft {
  const known = { ...readTape({ ledsPerMeter: ledsPerMeter === undefined ? undefined : Math.round(ledsPerMeter) }), ...tape };
  const { rows: _rows, ...round } = known;
  const shorter = Math.max(Math.round(0.024 * (round.ledsPerMeter ?? 0)), 1) * EDGES.filter((edge) => draft.counts[edge] > 0).length;
  const half = Math.ceil((leds + shorter) / 2);
  const first = fits !== undefined && fits >= half && fits < leds ? fits : half;
  const placed = distribute(draft, Math.max(first, minTotal(draft)), display);
  return { draft: placed, tape: tapeBeside({ ...round, leds, laps: 2 }, sumSegmentCounts(placed.counts)) };
}

/** As many rows as leave them about as far apart as their LEDs, or as the strip's own length makes across the screen. */
function rowsFor(leds: number, ledsPerMeter: number | undefined, screen: ScreenSize | null, display: DisplayAspect): number {
  const { width, height } = aspectOf(display);
  const rows = ledsPerMeter !== undefined && screen ? leds / ledsPerMeter / screen.width : Math.sqrt((leds * height) / width);
  return clamp(Math.round(rows), MIN_ROWS, MAX_ROWS);
}

/** The same strip laid another way; its LEDs stay as many. The edges are kept under a zigzag, for the way back. */
export function withLaid(strip: StripDraft, laid: Laid, { ledsPerMeter, screen, display }: { ledsPerMeter: number | undefined; screen: ScreenSize | null; display: DisplayAspect }): StripDraft {
  const { draft, tape } = strip;
  const leds = saidLeds(sumSegmentCounts(draft.counts), tape);
  if (laid === "rows") {
    const { laps: _laps, ...own } = tape;
    return { draft, tape: { ...own, rows: rowsFor(leds, ledsPerMeter, screen, display) } };
  }
  if (laid === "twice") {
    // What was set aside is what goes round again.
    if (tape.rows === undefined && spareLeds(sumSegmentCounts(draft.counts), tape) > 0) return { draft, tape: { ...tape, laps: 2 } };
    const fits = screen && ledsPerMeter !== undefined ? ledsRound(draft, screen, ledsPerMeter) : undefined;
    return withTwoLaps(strip, leds, fits, ledsPerMeter, display);
  }
  const { laps, rows: _rows, ...own } = tape;
  return laps === 2 ? withSpareBack({ draft, tape: own }, display) : { draft, tape: own };
}

/** The strip has `leds`. With a leftover that is what changes, and the edges only where the strip got shorter than
 *  they are; with none the edges share them. */
export function withStripLeds({ draft, tape }: StripDraft, leds: number, display: DisplayAspect): StripDraft {
  const lit = sumSegmentCounts(draft.counts);
  if (leds > lit && (tape.leds !== undefined || tape.rows !== undefined)) return { draft, tape: { ...tape, leds } };
  if (tape.laps === 2) return withTwoLaps({ draft, tape }, leds, undefined, undefined, display);
  return { draft: distribute(draft, leds, display), tape: without(tape) };
}

/** `fits` of its LEDs on the lit edges, the rest left over. */
export function withSpareApart({ draft, tape }: StripDraft, fits: number, display: DisplayAspect): StripDraft {
  const said = saidLeds(sumSegmentCounts(draft.counts), tape);
  const placed = distribute(draft, fits, display);
  return { draft: placed, tape: tapeBeside({ ...tape, leds: said }, sumSegmentCounts(placed.counts)) };
}

/** All of it back on the edges; what they cannot hold stays left over. */
export function withSpareBack({ draft, tape }: StripDraft, display: DisplayAspect): StripDraft {
  const placed = distribute(draft, saidLeds(sumSegmentCounts(draft.counts), tape), display);
  return { draft: placed, tape: tapeBeside(tape, sumSegmentCounts(placed.counts)) };
}

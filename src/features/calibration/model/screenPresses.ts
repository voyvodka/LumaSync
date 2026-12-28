// "Set up on the screen": one LED after the other is lit, the user presses on the screen's edge where it is, and the
// layout follows. The LEDs lie evenly on the tape, so two of them say how far apart they are, and the one that is
// lit next is the one thought to be at the next corner: where it really is says where the corner is, to the LED.
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";
import { clamp } from "@/shared/lib/math";

import type { LedSegmentCounts, LedSegmentKey } from "./contracts";
import { gapRightCount } from "./startPoint";
import { anchorForLed } from "./startAnchor";
import { resetToManual } from "./templates";

/** The screen as it is pressed on, in px. */
export interface PressedScreen {
  width: number;
  height: number;
}

export type Question =
  /** Where is this LED? */
  | { ask: "led"; led: number }
  /** The LEDs from this one on are lit, to the strip's end: where is that? */
  | { ask: "end"; from: number; to: number }
  /** The same light has a hole at the stand: where are its two sides? */
  | { ask: "gap"; from: number; to: number; side: 0 | 1 };

/** `at` runs clockwise from the top left corner, in px. `null`: the LED shows nothing, or there is no hole. */
export interface Answer {
  question: Question;
  at: number | null;
}

/** LED #1 and this one say which way it runs, where nobody knows how many there are. */
const FAR_ENOUGH = 12;
/** An LED this near a corner, of all the way round, is at it. */
const AT_CORNER = 0.02;
/** So many LEDs less than there is room for are a hole, and no imprecise press. */
const LEAST_GAP = 2;
const NEXT: Record<LedSegmentKey, LedSegmentKey> = { top: "right", right: "bottom", bottom: "left", left: "top" };
const BEFORE: Record<LedSegmentKey, LedSegmentKey> = { top: "left", right: "top", bottom: "right", left: "bottom" };

const mod = (value: number, by: number) => ((value % by) + by) % by;
const roundOf = ({ width, height }: PressedScreen) => 2 * (width + height);

/** The nearest place on the screen's edge. */
export function edgeAt({ x, y }: { x: number; y: number }, { width, height }: PressedScreen): number {
  const [px, py] = [clamp(x, 0, width), clamp(y, 0, height)];
  const off = Math.min(py, width - px, height - py, px);
  if (off === py) return px;
  if (off === width - px) return width + py;
  if (off === height - py) return 2 * width + height - px;
  return mod(2 * (width + height) - py, 2 * (width + height));
}

export function placeOf(at: number, { width, height }: PressedScreen): { x: number; y: number } {
  const on = mod(at, 2 * (width + height));
  if (on <= width) return { x: on, y: 0 };
  if (on <= width + height) return { x: width, y: on - width };
  if (on <= 2 * width + height) return { x: 2 * width + height - on, y: height };
  return { x: 0, y: 2 * (width + height) - on };
}

/** The same presses on the window as it is now: each stays at its share of the edge it is on. */
export function rescaled(answers: readonly Answer[], from: PressedScreen, to: PressedScreen): readonly Answer[] {
  return answers.map(({ question, at }) => {
    if (at === null) return { question, at };
    const { x, y } = placeOf(at, from);
    return { question, at: edgeAt({ x: (x * to.width) / from.width, y: (y * to.height) / from.height }, to) };
  });
}

const cornersOf = ({ width, height }: PressedScreen) => [0, width, width + height, 2 * width + height];
const edgeUnder = (at: number, screen: PressedScreen): LedSegmentKey => {
  const [, tr, br, bl] = cornersOf(screen) as [number, number, number, number];
  const on = mod(at, roundOf(screen));
  return on < tr ? "top" : on < br ? "right" : on < bl ? "bottom" : "left";
};

interface Seen {
  led: number;
  /** From LED #1 along the strip. */
  along: number;
}

interface Read {
  isCw: boolean;
  seen: Seen[];
  corners: number[];
  /** The middle of the lower edge, where a stand is. */
  stand: number;
  /** Px from one LED to the next. */
  pitch: number;
  round: number;
}

/** What two presses and more say; null before them. */
function read(answers: readonly Answer[], screen: PressedScreen): Read | null {
  const leds = answers.flatMap(({ question, at }) => (question.ask === "led" && at !== null ? [{ led: question.led, at }] : []));
  const [first, second] = leds;
  if (!first || !second) return null;
  const round = roundOf(screen);
  // The shorter way: the second LED is never half way round.
  const isCw = mod(second.at - first.at, round) < round / 2;
  const along = (at: number) => mod(isCw ? at - first.at : first.at - at, round);
  const seen: Seen[] = [{ led: first.led, along: 0 }];
  for (const { led, at } of leds.slice(1)) {
    const before = seen[seen.length - 1]!.along;
    const on = along(at);
    // The last LED can lie at the first one, or a little past it.
    seen.push({ led, along: on < before ? round : on });
  }
  const near = AT_CORNER * round;
  const corners = cornersOf(screen).map(along).filter((on) => on > near && on < round - near).sort((a, b) => a - b);
  const stand = along(1.5 * screen.width + screen.height);
  const steps = seen.slice(1).map((to, i) => ({ from: seen[i]!, to }));
  const plain = steps.filter(({ from, to }) => stand <= from.along || stand >= to.along);
  const counted = plain.length > 0 ? plain : steps;
  const sum = (of: (step: (typeof steps)[number]) => number) => counted.reduce((all, step) => all + of(step), 0);
  const pitch = Math.max(sum(({ from, to }) => to.along - from.along) / Math.max(sum(({ from, to }) => to.led - from.led), 1), 1);
  return { isCw, seen, corners, stand, pitch, round };
}

/** The way from LED #1 to the first corner there is, either way round. */
function toCorner(at: number, screen: PressedScreen): number {
  const round = roundOf(screen);
  const ways = cornersOf(screen).flatMap((corner) => [mod(corner - at, round), mod(at - corner, round)]);
  return Math.min(...ways.filter((way) => way > AT_CORNER * round));
}

/** What is asked next, `null` once the layout is known. `leds`: how many the strip has, where somebody knows. */
export function nextQuestion(answers: readonly Answer[], leds: number | null, screen: PressedScreen): Question | null {
  const [first] = answers;
  if (!first || first.at === null) return { ask: "led", led: 0 };
  const last = answers[answers.length - 1]!;
  const known = read(answers, screen);
  if (!known) {
    if (last.question.ask === "led" && last.at === null) return { ask: "led", led: Math.max(1, Math.floor(last.question.led / 2)) };
    const far = leds === null ? FAR_ENOUGH : clamp(Math.round((leds * toCorner(first.at, screen)) / roundOf(screen)), 3, Math.max(3, Math.floor(leds * 0.4)));
    return { ask: "led", led: leds === null ? far : Math.min(far, leds - 1) };
  }
  const { seen, corners, stand, pitch, round } = known;
  const from = seen[seen.length - 1]!;
  if (last.question.ask === "gap") return last.at !== null && last.question.side === 0 ? { ...last.question, side: 1 } : null;
  if (last.question.ask === "end") {
    const end = endOf(answers, known);
    return last.at !== null && end !== null && stand > from.along && stand < end ? { ...last.question, ask: "gap", side: 0 } : null;
  }
  const isLast = leds !== null && from.led >= leds - 1;
  if (isLast) return null;
  // One that is dark lies past the strip's end.
  if (last.at === null && last.question.ask === "led") return { ask: "end", from: from.led, to: last.question.led };
  const corner = corners.find((on) => on > from.along + 1.5 * pitch);
  if (corner !== undefined) {
    const led = from.led + Math.max(1, Math.round((corner - from.along) / pitch - 0.5));
    if (leds === null || led < leds - 1) return { ask: "led", led };
  }
  if (leds === null) return { ask: "end", from: from.led, to: from.led + Math.ceil((round - from.along) / pitch) + 2 };
  const ends = from.along + (leds - 1 - from.led) * pitch;
  // Back at the first LED, or at a corner: nothing is left to ask.
  const isPlain = ends > round - 2.5 * pitch || corners.some((on) => Math.abs(on - ends) < 2 * pitch);
  return isPlain ? null : { ask: "led", led: leds - 1 };
}

/** Where the light was said to end. */
function endOf(answers: readonly Answer[], { isCw, seen, round }: Read): number | null {
  const at = answers.find(({ question }) => question.ask === "end")?.at;
  const first = answers[0]?.at;
  if (at == null || first == null) return null;
  const on = mod(isCw ? at - first : first - at, round);
  return on < seen[seen.length - 1]!.along ? round : on;
}

export interface FoundLayout {
  layout: LedCalibrationConfig;
  /** All the LEDs of the strip, what is left over among them. */
  leds: number;
}

/** The layout the answers come to; null before there are enough, and for one that cannot be. */
export function layoutOf(answers: readonly Answer[], leds: number | null, screen: PressedScreen): FoundLayout | null {
  const known = read(answers, screen);
  if (!known) return null;
  const { isCw, seen, corners, stand, pitch, round } = known;
  const far = seen[seen.length - 1]!;
  const ended = endOf(answers, known);
  const hole = answers.flatMap(({ question, at }) => (question.ask === "gap" && at !== null ? [at] : []));
  const holePx = hole.length === 2 ? Math.min(mod(hole[0]! - hole[1]!, round), mod(hole[1]! - hole[0]!, round)) : 0;

  /** How many LEDs lie before a place on the way. Counted from those beside it, and not over the stand. */
  const before = (on: number): number => {
    const same = seen.filter((one) => (one.along - stand) * (on - stand) >= 0);
    const sure = same.length > 0 ? same : seen;
    const lower = sure.filter((one) => one.along <= on).pop();
    const upper = sure.find((one) => one.along > on);
    if (lower && upper) return lower.led + 0.5 + ((on - lower.along) / (upper.along - lower.along)) * (upper.led - lower.led);
    const near = (lower ?? upper)!;
    return near.led + 0.5 + (on - near.along) / pitch;
  };

  const room = Math.round(before(round));
  const isCounted = leds !== null && ended === null;
  const lit = isCounted ? (far.led >= leds - 1 || room >= leds - 2 ? leds : room) : ended === null ? far.led + 1 : Math.round(far.led + 0.5 + (ended - far.along - holePx) / pitch);
  if (lit < 2) return null;
  const end = ended ?? (isCounted && far.led < leds - 1 ? Math.min(round, far.along + (lit - far.led - 0.5) * pitch) : far.along + pitch / 2);

  const counts: LedSegmentCounts = { top: 0, right: 0, bottom: 0, left: 0 };
  const start = answers[0]!.at!;
  const near = AT_CORNER * round;
  const firstEdge = edgeUnder(isCw ? start + near : start - near, screen);
  let edge = firstEdge;
  let laid = 0;
  /** Of the lower edge, what the strip runs along. */
  let covered = 0;
  let from = 0;
  let wrapped = 0;
  for (const [i, corner] of [...corners, round].entries()) {
    const isEnd = i === corners.length;
    const to = isEnd ? lit : clamp(Math.round(before(corner)), laid, lit);
    // The strip ends at a corner: the LEDs a press was off by are no edge of their own.
    const next = !isEnd && Math.abs(end - corner) < 2 * pitch && lit - to <= 2 ? lit : to;
    counts[edge] += next - laid;
    if (isEnd && corners.length === 4) wrapped = next - laid;
    if (edge === "bottom") covered += Math.max(0, Math.min(corner, end) - from);
    laid = next;
    from = corner;
    edge = isCw ? NEXT[edge] : BEFORE[edge];
  }
  const isOnBothSides = firstEdge === "bottom" && wrapped > 0;
  const missing = holePx > 0 ? holePx / pitch : (isOnBothSides ? screen.width : covered) / pitch - counts.bottom;
  const bottomMissing = counts.bottom >= 2 && Math.round(missing) >= LEAST_GAP ? Math.round(missing) : 0;

  let k = isCw ? wrapped : counts[firstEdge] - 1 - wrapped;
  const right = gapRightCount(counts.bottom);
  // The first LED is beside the stand: the layout has the stand in the middle of the lower edge.
  if (isOnBothSides && bottomMissing > 0 && Math.abs(wrapped - (isCw ? right : counts.bottom - right)) <= 2) k = isCw ? right : right - 1;
  const total = counts.top + counts.right + counts.bottom + counts.left;
  const layout: LedCalibrationConfig = {
    ...resetToManual(),
    counts,
    bottomMissing,
    ...anchorForLed(counts, bottomMissing, { edge: firstEdge, k }),
    direction: isCw ? "cw" : "ccw",
    totalLeds: total,
  };
  return { layout, leds: Math.max(leds !== null && ended === null ? leds : total, total) };
}

/** The strip as far as it is known, round the screen's corners; empty before its direction is. */
export function routeOf(answers: readonly Answer[], screen: PressedScreen): { x: number; y: number }[] {
  const known = read(answers, screen);
  const start = answers[0]?.at;
  if (!known || start == null) return [];
  const to = endOf(answers, known) ?? known.seen[known.seen.length - 1]!.along;
  const round = roundOf(screen);
  const turns = cornersOf(screen).map((corner) => mod(known.isCw ? corner - start : start - corner, round)).filter((on) => on > 0 && on < to);
  return [0, ...turns.sort((a, b) => a - b), to].map((on) => placeOf(known.isCw ? start + on : start - on, screen));
}

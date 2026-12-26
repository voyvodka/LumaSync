// Where a strip runs in the 3D room, for the band its stretches are chosen on. Free of three.js: the view says where a
// point of it is on screen.
import { resolveScreenAspect, resolveStripDensity, type RoomMapConfig, screenHeightPerWidth, type UsbStripPlacement } from "@/shared/contracts/roomMap";
import { PAINT_LENGTH } from "@/shared/contracts/painting";
import { roomToScene, type ScenePoint } from "@/features/room-view/model/roomSpace";
import { screenHold } from "@/features/room-view/model/screenHold";
import { type PlacedTape, placementTape, type SavedStrip } from "@/features/strips/model/placementStrip";
import { stripShape, TAPE_INSET_M } from "@/features/strips/model/stripShape";

import { backlightOf } from "./backlight";
import type { Reach } from "./lightParts";
import { isShapedStrip, legsThrough } from "./stripCorners";
import { drawnStripPath, layTape } from "./stripPath";
import { stripCoil } from "./stripWrap";

/** The band stands this far outside the screen its strip is behind. */
const HAND_M = 0.1;
/** Its second lap's lies outside that of the first, or a hand could not tell them apart. */
const SECOND_HAND_M = 0.17;

/** A straight piece of it, `from` … `to` of the strip's length. */
export interface BandRun extends Reach {
  a: ScenePoint;
  b: ScenePoint;
}

const between = (a: number, b: number, k: number) => a + (b - a) * k;

/** `runs` with how much of the strip each has, by its LEDs. The last is cut where the lit ones end: what is left over
 *  lies on there, dark. */
function shared(runs: readonly { a: ScenePoint; b: ScenePoint; leds: number }[], all: number): BandRun[] {
  let walked = 0;
  const reached = () => Math.min(Math.round((walked * PAINT_LENGTH) / all), PAINT_LENGTH);
  return runs.flatMap(({ a, b, leds }) => {
    const from = reached();
    const lit = Math.min(1, Math.max(0, all - walked) / Math.max(leds, 1));
    walked += leds;
    const to = reached();
    const end = lit < 1 ? { x: between(a.x, b.x, lit), y: between(a.y, b.y, lit), z: between(a.z, b.z, lit) } : b;
    return to > from ? [{ a, b: end, from, to }] : [];
  });
}

function roundScreen(config: RoomMapConfig, tape: PlacedTape): BandRun[] {
  const [tv, hold] = [config.tvAnchor, screenHold(config)];
  if (!tv || !hold) return [];
  const width = tv.width;
  const height = width * screenHeightPerWidth(resolveScreenAspect(tv.screenAspect));
  const { runs } = stripShape(tape.layout, { width, height }, tape);
  // Every side as much longer as the hand makes it, so they meet at the corners.
  const out = (half: number, hand: number) => (half + hand) / Math.max(half - TAPE_INSET_M, 0.005);
  const turn = ((hold.turn ?? 0) * Math.PI) / 180;
  const at = (x: number, y: number) => roomToScene(hold.x + x * Math.cos(turn), hold.y + x * Math.sin(turn), hold.mount + y, config.dimensions);
  return shared(
    runs.map(({ x0, y0, x1, y1, leds, inner, line }) => {
      // Behind the screen the lines are where they are: there is no room beside them.
      const hand = inner ? SECOND_HAND_M : HAND_M;
      const [wide, high] = line ? [1, 1] : [out(width / 2, hand), out(height / 2, hand)];
      return { a: at(x0 * wide, y0 * high), b: at(x1 * wide, y1 * high), leds };
    }),
    runs.reduce((sum, { leds }) => sum + leds, 0),
  );
}

/** It goes round the screen it is behind, so its first LED lies near its last. */
export const isRound = (config: RoomMapConfig, strip: UsbStripPlacement): boolean => backlightOf(config)?.strip === strip;

/**
 * The strip from its first LED to the last that is lit, in the scene's own metres: round the screen it is behind, else
 * along its run. Empty for one nobody laid out, which has no stretches, and for one wound round a pole, half of which
 * is always behind it: the bar in the dock is there for those.
 */
export function stripBand(config: RoomMapConfig, strips: readonly SavedStrip[], strip: UsbStripPlacement): BandRun[] {
  const tape = placementTape(strip, config.usbStrips, strips);
  if (!tape || stripCoil(config, strip)) return [];
  if (isRound(config, strip)) return roundScreen(config, tape);
  const point = (p: { x: number; y: number; z: number }) => roomToScene(p.x, p.y, p.z, config.dimensions);
  const { taped } = layTape(legsThrough(drawnStripPath(config, strip)), tape.leds, isShapedStrip(strip) ? resolveStripDensity(strip) : undefined);
  return shared(taped.map(({ leg, leds }) => ({ a: point(leg.a), b: point(leg.b), leds })), tape.leds - tape.spare);
}

export interface Spot {
  x: number;
  y: number;
}

/** A run of it as it is seen, in the view's own px. */
export interface SeenRun extends Reach {
  a: Spot;
  b: Spot;
}

const on = ({ a, b, from, to }: SeenRun, place: number): Spot => {
  const k = (place - from) / (to - from);
  return { x: between(a.x, b.x, k), y: between(a.y, b.y, k) };
};

/** Where a place on the strip is seen; null past what lies in the room. Where two runs lie apart it is the end of the
 *  one before, or with `begins` the start of the next. */
export function spotAt(runs: readonly SeenRun[], place: number, begins = false): Spot | null {
  const run = runs.find(({ from, to }) => (begins ? from <= place && place < to : from < place && place <= to));
  return run ? on(run, place) : null;
}

/** The place on the strip nearest to a spot, and how much of the strip `px` there are. */
export function placeUnder(runs: readonly SeenRun[], spot: Spot, px: number): { place: number; catches: number } {
  let best = { place: 0, catches: 0, off: Number.POSITIVE_INFINITY };
  for (const run of runs) {
    const [dx, dy] = [run.b.x - run.a.x, run.b.y - run.a.y];
    const length = Math.hypot(dx, dy);
    const k = length < 1e-6 ? 0 : Math.min(Math.max(((spot.x - run.a.x) * dx + (spot.y - run.a.y) * dy) / length ** 2, 0), 1);
    const place = between(run.from, run.to, k);
    const at = on(run, place);
    const off = Math.hypot(at.x - spot.x, at.y - spot.y);
    // Seen end on a run is a few pixels long, and all of it would be caught.
    if (off < best.off) best = { place, catches: Math.min(px / Math.max(length, 1), 0.25) * (run.to - run.from), off };
  }
  return { place: best.place, catches: best.catches };
}

const JOINED_PX = 3;

/** The line of a stretch on screen, as an SVG path; one piece where the runs meet. */
export function bandPath(runs: readonly SeenRun[], { from, to }: Reach): string {
  let last: Spot | null = null;
  let path = "";
  for (const run of runs) {
    const [low, high] = [Math.max(run.from, from), Math.min(run.to, to)];
    if (low >= high) continue;
    const [a, b] = [on(run, low), on(run, high)];
    const isOn = last !== null && Math.hypot(last.x - a.x, last.y - a.y) < JOINED_PX;
    path += `${isOn ? "" : `M${a.x.toFixed(1)} ${a.y.toFixed(1)}`}L${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    last = b;
  }
  return path;
}

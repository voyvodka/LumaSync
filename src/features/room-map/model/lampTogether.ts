// A lamp some of whose zones were carried off by themselves, before the room knew them for one lamp, and the way back.
// See docs/architecture/room-map.md.
import { FIXTURE_LIGHT, ON_FLOOR_M, SIGNE_TABLE } from "@/features/room-view/model/fixtureLight";
import type { LampFamily } from "@/features/room-view/model/lampFamily";
import { type HueChannelPlacement, replaceHueChannel, resolveRoomFootprint, type RoomCorner, type RoomMapConfig } from "@/shared/contracts/roomMap";

import { metresToHue, planMetresToHue } from "./hueChannelPosition";
import { findScopedHueChannel } from "./hueChannelScope";
import { relaidLamp, runOf, segmentsOf, segmentSpots } from "./hueLamps";
import { shiftAllInside } from "./insideWalls";
import { lightHeightMetres, pieceUnder } from "./lightSeat";
import { pointBox } from "./roomGroups";

/** A zone this far off the straight line of its lamp was put there by hand. */
const ASTRAY_M = 0.3;
/** How much further apart the bridge may say a lamp's ends are than the product is long. */
const LOOSE_M = 1;
/** A strip's zones are as far from one another all along it, straight or round a screen: one this many times as far
 *  from the next, and at least this much further, was carried off. */
const GAP_TIMES = 2;
const GAP_MORE_M = 0.5;
/** Fixtures whose lit part lies along the floor, and those whose lit part stands. Any other is lit all from one spot. */
const LYING: ReadonlySet<LampFamily> = new Set<LampFamily>(["tube", "lightstrip", "neonRope", "lightLines", "hexPanels", "squarePanels", "trianglePanels"]);
const STANDING: ReadonlySet<LampFamily> = new Set<LampFamily>(["signe", "playBar", "wall", "glowColumn", "wallWasher"]);
/** Those of them that somebody lays any way they like. */
const FOLLOWS: ReadonlySet<LampFamily> = new Set<LampFamily>(["lightstrip", "neonRope"]);
/** Where the lit part of a Signe has its middle over what it stands on: half its pole, on its foot. */
const SIGNE_MIDDLE_M = 0.74;

/** A place in the room in metres: on the plan, and up. */
interface Spot extends RoomCorner {
  z: number;
}
const apart = (a: Spot, b: Spot) => Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
const towards = (a: Spot, b: Spot, share: number): Spot => ({ x: a.x + (b.x - a.x) * share, y: a.y + (b.y - a.y) * share, z: a.z + (b.z - a.z) * share });

/** How far a strip's zones stand from one another where none was carried off: each one that was makes two gaps wide. */
function pitchOf(spots: readonly Spot[]): number {
  const gaps = spots.slice(1).map((spot, i) => apart(spots[i]!, spot));
  return gaps.sort((a, b) => a - b)[Math.floor((gaps.length - 1) / 3)]!;
}
/** Whether a strip is broken between zone `i` and the next. */
const isTorn = (spots: readonly Spot[], i: number, pitch: number) => {
  const gap = apart(spots[i]!, spots[i + 1]!);
  return gap > pitch * GAP_TIMES && gap > pitch + GAP_MORE_M;
};
/** Whether zone `i` alone was carried out of the middle of a strip: past a break to each side, or where the strip
 *  would fold back on itself. */
function isOut(spots: readonly Spot[], i: number, pitch: number): boolean {
  const [before, at, after] = [spots[i - 1], spots[i]!, spots[i + 1]];
  if (!before || !after) return false;
  const across = apart(before, after);
  if (isTorn(spots, i - 1, pitch) && isTorn(spots, i, pitch) && across <= pitch * 2.5) return true;
  const arm = Math.min(apart(before, at), apart(at, after));
  return arm > GAP_MORE_M && across < arm * 1.2;
}

/** Whether some zones of a lamp stand where its body is not. */
export function isLampApart(spots: readonly Spot[], family: LampFamily): boolean {
  if (FOLLOWS.has(family) && spots.length > 2) {
    const pitch = pitchOf(spots);
    return spots.some((_, i) => (i < spots.length - 1 && isTorn(spots, i, pitch)) || isOut(spots, i, pitch));
  }
  // Between two of a strip, nothing says that one was carried off but how far they are.
  const run = runOf(spots);
  const long = LYING.has(family) ? (FIXTURE_LIGHT[family].length ?? 0) : 0;
  return run !== null && (run.off > ASTRAY_M || run.length > long + LOOSE_M);
}

/** A torn strip's zones on it again: the longest stretch of it that is whole stays, and the others go on from there,
 *  all in one line where they would still not make one strip. Gone on through the floor or the ceiling, it lies level. */
function strippedBack(spots: readonly Spot[], ceiling: number): Spot[] {
  const mean = spots.reduce((sum, { z }) => sum + z, 0) / spots.length;
  const inRoom = (list: Spot[]) => (list.some(({ z }) => z < 0 || z > ceiling) ? list.map((spot) => ({ ...spot, z: mean })) : list);
  const pitch = pitchOf(spots);
  const laid = spots.map((spot, i) => (isOut(spots, i, pitch) ? towards(spots[i - 1]!, spots[i + 1]!, 0.5) : spot));
  let [from, to] = [0, 0];
  for (let i = 1, start = 0; i < laid.length; i++) {
    if (isTorn(laid, i - 1, pitch)) start = i;
    if (i - start > to - from) [from, to] = [start, i];
  }
  const [first, last] = [laid[from]!, laid[to]!];
  const straight = laid.map((_, i) => towards(first, last, (i - from) / (to - from || 1)));
  for (let i = to + 1; i < laid.length; i++) laid[i] = towards(laid[i - 2]!, laid[i - 1]!, 2);
  for (let i = from - 1; i >= 0; i--) laid[i] = towards(laid[i + 2]!, laid[i + 1]!, 2);
  const kept = inRoom(laid);
  return isLampApart(kept, "lightstrip") ? inRoom(straight) : kept;
}

/** Where a lamp's zones stand, first to last. */
export function lampSpots(lamp: HueChannelPlacement, config: RoomMapConfig): Spot[] {
  const heights = segmentsOf(lamp, config).map((one) => lightHeightMetres(one, config));
  return segmentSpots(lamp, config).map((spot, i) => ({ ...spot, z: heights[i]! }));
}

/** Where the `count` zones of a lamp are along what is lit of it, first to last, with its middle there: the way it lies,
 *  or up it, or all on the one spot of a round one. */
export function alongBody(family: LampFamily, count: number, middle: Spot, way: RoomCorner = { x: 1, y: 0 }, up: 1 | -1 = 1, long = FIXTURE_LIGHT[family].length ?? FIXTURE_LIGHT[family].height ?? 0): Spot[] {
  return Array.from({ length: count }, (_, i) => {
    const along = ((2 * i + 1) / count - 1) * (long / 2);
    if (LYING.has(family)) return { ...middle, x: middle.x + way.x * along, y: middle.y + way.y * along };
    return STANDING.has(family) ? { ...middle, z: middle.z + along * up } : middle;
  });
}

/**
 * The lamp's zones back where they belong along its body, which stays where it is drawn: round their middle, the way
 * they lie; a strip where most of it is. Null where they are there. The whole of it comes in from a wall, and a zone
 * that is then out of its cube is out of it.
 */
export function broughtTogether(config: RoomMapConfig, channelIndex: number, family: LampFamily, hueAreaId: string | null): Partial<RoomMapConfig> | null {
  const lamp = findScopedHueChannel(config.hueChannels, hueAreaId, channelIndex);
  if (!lamp || lamp.locked) return null;
  const spots = lampSpots(lamp, config);
  if (!isLampApart(spots, family)) return null;
  const { widthMeters, depthMeters, heightMeters } = config.dimensions;
  const n = spots.length;
  const mean = (axis: keyof Spot) => spots.reduce((sum, spot) => sum + spot[axis], 0) / n;
  const middle: Spot = { x: mean("x"), y: mean("y"), z: mean("z") };
  const body = (): Spot[] => {
    if (FOLLOWS.has(family) && n > 2) return strippedBack(spots, heightMeters);
    if (!STANDING.has(family)) return alongBody(family, n, middle, runOf(spots)!.along);
    const under = pieceUnder(config, middle.x, middle.y)?.top ?? 0;
    const on = under <= middle.z ? under : 0;
    // On a table it is the short one, as it is drawn.
    const isShort = family === "signe" && on > ON_FLOOR_M;
    const centre = family === "signe" ? on + (isShort ? SIGNE_TABLE.height / 2 + 0.015 : SIGNE_MIDDLE_M) : middle.z;
    // Lit from its foot unless its zones say otherwise, as it is drawn.
    return alongBody(family, n, { ...middle, z: centre }, undefined, spots[n - 1]!.z < spots[0]!.z ? -1 : 1, isShort ? SIGNE_TABLE.lit : undefined);
  };
  const outline = resolveRoomFootprint(config);
  const whole = body();
  let laid = whole.map((spot) => ({ ...spot, z: Math.min(Math.max(spot.z, 0), heightMeters) }));
  let by = shiftAllInside(laid.map(pointBox), outline);
  // A strip longer than the room is wide where it lies is drawn in until it fits.
  for (let share = 0.9; !by && share > 0; share -= 0.1) {
    laid = laid.map((spot, i) => ({ ...towards(middle, whole[i]!, share), z: spot.z }));
    by = shiftAllInside(laid.map(pointBox), outline);
  }
  if (!by) return null;
  const { x: dx, y: dy } = by;
  const places = laid.map(({ x, y, z }) => ({
    ...planMetresToHue(x + dx, y + dy, widthMeters, depthMeters),
    z: metresToHue(z, heightMeters),
  }));
  const { light, left } = relaidLamp(lamp, config, places);
  const area = lamp.entertainmentAreaId;
  const zones = config.zones.map((zone) => (left.length === 0 || (area && zone.entertainmentAreaId !== area) ? zone : { ...zone, channelIndices: zone.channelIndices.filter((index) => !left.includes(index)) }));
  return { hueChannels: replaceHueChannel(config.hueChannels, light), ...(left.length > 0 && { zones }) };
}

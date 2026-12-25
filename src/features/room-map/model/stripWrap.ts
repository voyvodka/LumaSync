// A strip wound round a pole, or round the room's column its middle stands in: what it is wound round, how it
// climbs, and the ways onto the pole and off it. Whether it is a column is read from where it stands, never stored.
import {
  type ColumnStructure,
  resolveRoomFootprint,
  resolveStripDensity,
  resolveStripMountHeight,
  resolveStripWrap,
  type RoomCorner,
  type RoomMapConfig,
  STRUCTURE_KINDS,
  stripCentre,
  stripLengthFromDensity,
  type StripWrap,
  translateStrip,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { clamp } from "@/shared/lib/math";

import { coveredHalf, keepStripInside, roomBoxOf } from "./pieceGeometry";
import { insideRoom, nearestInside } from "./roomFootprint";
import { legsThrough } from "./stripCorners";
import { ceilingOf, drawnStripPath, TAPE_WIDTH_M } from "./stripPath";
import { nearestWall, WALL_INSET_M } from "./stripWall";

type WrapRoom = Pick<RoomMapConfig, "dimensions" | "footprint" | "structures">;
/** With the strips that may be round a column already. */
type SharedRoom = WrapRoom & Pick<RoomMapConfig, "usbStrips">;

/** A pole's size where none was given, and the ones its card takes. */
const POLE_M = 0.1;
export const POLE_SIZE_M = { min: 0.02, max: 1 } as const;
/** Between one turn and the next where the app picks the turns, and the closest two may lie. */
const TURN_APART_M = 0.2;
const TURNS_CLOSEST_M = 0.02;
const HALF_TURN = 0.5;
/** How far a tape climbs on a pole of its own when nothing says how long it is. */
const CLIMB_M = 1.5;
/** Over the skirting, where one with no height of its own starts; a column has a skirting to clear. */
const START_M = 0.08;
/** A strip this near a column is wound round that one. */
const NEAR_COLUMN_M = 0.4;
/** Between a column and the strip taken off it. */
const OFF_COLUMN_M = 0.1;
/** Over one strip on a column, where the next one starts. */
const OVER_STRIP_M = 0.05;
/** Two tapes at least this far apart are seen as two. */
const APART_M = 3 * TAPE_WIDTH_M;

const mm = (v: number) => Math.round(v * 1000) / 1000;

/** What the tape is wound round, about its middle on the plan. `rotation` in degrees, as a column turns. */
export interface PoleOutline {
  x: number;
  y: number;
  width: number;
  depth: number;
  rotation: number;
  round: boolean;
  /** The room's column it is, else a pole of the strip's own. */
  column: string | null;
}

const outlineOf = (column: ColumnStructure): PoleOutline => ({
  x: column.x,
  y: column.y,
  width: column.width,
  depth: column.depth,
  rotation: column.rotation ?? 0,
  round: column.shape === "round",
  column: column.id,
});

/** How far a point is out of the outline, on the plan; 0 within it. */
export function outOf({ x, y, width, depth, rotation, round }: PoleOutline, at: RoomCorner): number {
  const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
  const [dx, dy] = [at.x - x, at.y - y];
  const [across, along] = [Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)];
  if (!round) return Math.hypot(Math.max(0, across - width / 2), Math.max(0, along - depth / 2));
  const share = Math.hypot(across / (width / 2), along / (depth / 2));
  return share <= 1 ? 0 : Math.hypot(across, along) * (1 - 1 / share);
}

const columnsOf = (room: WrapRoom): PoleOutline[] => resolveRoomStructures(room).flatMap((s) => (s.kind === STRUCTURE_KINDS.COLUMN ? [outlineOf(s)] : []));

export function columnAt(room: WrapRoom, at: RoomCorner): PoleOutline | null {
  return columnsOf(room).find((column) => outOf(column, at) <= 1e-6) ?? null;
}

/** What a wound strip is drawn round: the column its middle stands in, else its own pole, clear of the walls
 *  where its middle alone is in the room, or was before the room had another shape. */
export function poleOutline(room: WrapRoom, strip: UsbStripPlacement): PoleOutline | null {
  const wrap = resolveStripWrap(strip);
  if (!wrap) return null;
  const at = { x: strip.startX, y: strip.startY };
  const column = columnAt(room, at);
  if (column) return column;
  return { ...nearestInside(at, wrap.diameterMeters / 2, room), width: wrap.diameterMeters, depth: wrap.diameterMeters, rotation: 0, round: true, column: null };
}

export interface OutlinePoint extends RoomCorner {
  /** Straight out of the outline there. */
  nx: number;
  ny: number;
  /** How far round it is, 0 to 1. */
  share: number;
}

const ARC_M = 0.02;

/** The outline as points round it, `off` metres out of it, from the middle of its front and back there. On the
 *  plan's axes, about the plan's origin where `about` is not given. */
export function outlinePoints(pole: PoleOutline, off = 0): OutlinePoint[] {
  const [hw, hd] = [pole.width / 2, pole.depth / 2];
  const ring: { x: number; y: number; nx: number; ny: number }[] = [];
  if (pole.round) {
    const steps = clamp(Math.ceil((2 * Math.PI * Math.max(hw, hd)) / ARC_M), 24, 96);
    for (let i = 0; i < steps; i++) {
      const a = Math.PI / 2 + (i / steps) * 2 * Math.PI;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const length = Math.hypot(c / hw, s / hd);
      const [nx, ny] = [c / hw / length, s / hd / length];
      ring.push({ x: hw * c + nx * off, y: hd * s + ny * off, nx, ny });
    }
  } else {
    ring.push({ x: 0, y: hd + off, nx: 0, ny: 1 });
    // Round each corner in three steps, or the tape would fold on one point there.
    for (const [cx, cy, from] of [[-hw, hd, 90], [-hw, -hd, 180], [hw, -hd, 270], [hw, hd, 0]] as const) {
      for (const turn of [0, 45, 90]) {
        const a = ((from + turn) * Math.PI) / 180;
        ring.push({ x: cx + Math.cos(a) * off, y: cy + Math.sin(a) * off, nx: Math.cos(a), ny: Math.sin(a) });
      }
    }
  }
  const [c, s] = [Math.cos((pole.rotation * Math.PI) / 180), Math.sin((pole.rotation * Math.PI) / 180)];
  const lengths = ring.map((p, i) => Math.hypot(ring[(i + 1) % ring.length]!.x - p.x, ring[(i + 1) % ring.length]!.y - p.y));
  const round = lengths.reduce((sum, l) => sum + l, 0);
  let walked = 0;
  return ring.map((p, i) => {
    const share = walked / round;
    walked += lengths[i]!;
    return { x: pole.x + p.x * c - p.y * s, y: pole.y + p.x * s + p.y * c, nx: p.nx * c - p.ny * s, ny: p.nx * s + p.ny * c, share };
  });
}

/** Once round the outline, along its own face. */
export function wayRound({ width, depth, round }: PoleOutline): number {
  if (!round) return 2 * (width + depth);
  const [a, b] = [width / 2, depth / 2];
  // Ramanujan's, which is a circle's own where the two are one.
  return Math.PI * (3 * (a + b) - Math.sqrt((3 * a + b) * (a + 3 * b)));
}

export interface StripCoil {
  pole: PoleOutline;
  /** As drawn: the stored turns where the tape and the room allow them, else ones that do. */
  turns: number;
  /** The turns the app would give it there. */
  pick: number;
  /** Metres from its start up to its end. */
  climb: number;
  /** Its start over the floor. */
  start: number;
  /** Of the tape, in metres along it; what the room is too low for is over. */
  taped: number;
  over: number;
  /** What its card may set. */
  turnsRange: { min: number; max: number };
  startRange: { min: number; max: number };
}

/** The turns nearest the app's own pick from `min` to `max`: to half a turn where one is in there. */
function steadyTurns(tape: number, round: number, min: number, max: number): number {
  const wanted = tape / Math.hypot(round, TURN_APART_M);
  const [from, to] = [Math.ceil(min / HALF_TURN - 1e-9) * HALF_TURN, Math.floor(max / HALF_TURN + 1e-9) * HALF_TURN];
  return to >= from && to > 0 ? clamp(Math.round(wanted / HALF_TURN) * HALF_TURN, Math.max(from, HALF_TURN), to) : clamp(wanted, min, max);
}

/** Which turns a tape that long can take round `round` metres, climbing no more than `room`: fewer and it
 *  goes through the ceiling, more and it runs out. */
function turnsFor(tape: number, round: number, room: number): { min: number; max: number } {
  const max = tape / Math.hypot(round, TURNS_CLOSEST_M);
  return { min: Math.min(Math.sqrt(Math.max(0, tape * tape - room * room)) / round, max), max };
}

const tenths = ({ min, max }: { min: number; max: number }) => {
  const [from, to] = [Math.ceil(min * 10 - 1e-6) / 10, Math.floor(max * 10 + 1e-6) / 10];
  return from <= to && to > 0 ? { min: Math.max(from, Math.min(HALF_TURN, to)), max: to } : { min, max };
};

/** How long a wound strip's tape is, whatever it is round. */
function tapeLength(strip: UsbStripPlacement, { diameterMeters, turns, lengthMeters }: StripWrap): number {
  return stripLengthFromDensity(strip) ?? lengthMeters ?? Math.hypot(CLIMB_M, turns * Math.PI * diameterMeters);
}

/** The strip as it winds: its climb follows from its tape and its turns. Null for one on no pole. */
export function stripCoil(room: WrapRoom, strip: UsbStripPlacement): StripCoil | null {
  const wrap = resolveStripWrap(strip);
  const pole = wrap && poleOutline(room, strip);
  if (!wrap || !pole) return null;
  const top = ceilingOf(room);
  const low = pole.column === null ? mm(TAPE_WIDTH_M / 2) : START_M;
  const highest = Math.max(top - low, 0.1);
  const round = wayRound(pole);
  const tape = tapeLength(strip, wrap);
  const wantedStart = Math.max(resolveStripMountHeight(strip) ?? START_M, low);
  const done = (turns: number, climb: number, taped: number, over: number, range: { min: number; max: number }): StripCoil => {
    const startRange = { min: low, max: Math.max(low, mm(top - climb)) };
    return { pole, turns, pick: steadyTurns(tape, round, range.min, range.max), climb, start: clamp(wantedStart, startRange.min, startRange.max), taped, over, turnsRange: tenths(range), startRange };
  };
  const range = turnsFor(tape, round, highest);
  const most = highest / TURNS_CLOSEST_M;
  // So long that wound as close as it goes it reaches the ceiling: the rest of it is over.
  if (most < range.max && range.min >= range.max - 1e-9) {
    const turns = Math.min(wrap.turns, most);
    const taped = Math.hypot(highest, turns * round);
    return done(turns, highest, taped, tape - taped, { min: 0.1, max: most });
  }
  const fits = wrap.turns >= range.min - 0.05 && wrap.turns <= range.max + 1e-6;
  const turns = fits ? Math.max(wrap.turns, range.min) : steadyTurns(tape, round, range.min, range.max);
  return done(turns, Math.sqrt(Math.max(0, tape * tape - (turns * round) ** 2)), tape, 0, range);
}

/** The lowest and highest a coil may climb with the turns it has. */
export function climbRange(coil: StripCoil): { min: number; max: number } {
  const max = mm(coil.startRange.max + coil.climb - coil.startRange.min);
  return { min: Math.min(max, Math.max(0.05, Math.ceil(coil.turns * TURNS_CLOSEST_M * 100 - 1e-6) / 100)), max };
}

/** What makes a tape of no known length climb `to` metres: its length, with the turns it is drawn at. */
export function climbedTo(coil: StripCoil, to: number): Pick<StripWrap, "turns" | "lengthMeters"> {
  const turns = Math.round(coil.turns * 100) / 100;
  // Rounded up: a hair short, wound close it would no longer take its turns.
  return { turns, lengthMeters: Math.ceil(Math.hypot(to, turns * wayRound(coil.pole)) * 1e5) / 1e5 };
}

/** What a wound strip keeps when its density goes: its tape is as long as it was. */
export const keptLength = (strip: UsbStripPlacement): Pick<UsbStripPlacement, "wrap"> => {
  const wrap = resolveStripWrap(strip);
  return wrap ? { wrap: { ...wrap, lengthMeters: mm(tapeLength(strip, wrap)) } } : {};
};

/** How long the strip's tape is, or its run as it is drawn where nothing says. */
function tapeOf(room: WrapRoom, strip: UsbStripPlacement): number {
  const wrap = resolveStripWrap(strip);
  if (wrap) return tapeLength(strip, wrap);
  return stripLengthFromDensity(strip) ?? legsThrough(drawnStripPath(room, strip)).reduce((sum, leg) => sum + leg.length, 0);
}

function columnNear(room: WrapRoom, strip: UsbStripPlacement): PoleOutline | null {
  const run = legsThrough(drawnStripPath(room, strip)).flatMap(({ a, b, length }) => {
    const steps = Math.max(1, Math.ceil(length / 0.05));
    return Array.from({ length: steps + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps }));
  });
  const near = columnsOf(room).map((column) => ({ column, by: Math.min(...run.map((at) => outOf(column, at))) }));
  near.sort((a, b) => a.by - b.by);
  return near[0] && near[0].by <= NEAR_COLUMN_M ? near[0].column : null;
}

/** Where a pole of the strip's own stands for `at`, or `at` where that is in a column. */
const spotFor = (room: WrapRoom, at: RoomCorner, diameter: number) => (columnAt(room, at) ? at : nearestInside(at, diameter / 2, room));

/** The strip wound round the column it lies at, else round a thin pole where its middle is. */
export function wound<T extends UsbStripPlacement>(room: SharedRoom, strip: T): T {
  const at = columnNear(room, strip) ?? spotFor(room, stripCentre(strip), POLE_M);
  const placed = middleAt<T>({ ...strip, corners: null, rises: null, wrap: { diameterMeters: POLE_M, turns: 1 } }, at);
  const tape = Math.max(tapeOf(room, strip), 0.05);
  const round = wayRound(poleOutline(room, placed)!);
  // Up from where the strip was, as far as the ceiling lets it.
  const highest = ceilingOf(room) - START_M;
  const above = clamp(ceilingOf(room) - (resolveStripMountHeight(strip) ?? START_M), Math.min(0.5, highest), highest);
  const { min, max } = turnsFor(tape, round, above);
  const turns = Math.round(steadyTurns(tape, round, min, max) * 100) / 100;
  const wrap: StripWrap = { diameterMeters: POLE_M, turns, ...(resolveStripDensity(strip) === undefined && { lengthMeters: mm(tape) }) };
  return clearOfOthers(room, { ...placed, wrap });
}

/** How far a line across the room runs from wall to wall through `at`. */
function between(room: WrapRoom, at: RoomCorner, alongX: boolean): { from: number; to: number } {
  const corners = resolveRoomFootprint(room);
  const [own, across] = alongX ? [at.x, at.y] : [at.y, at.x];
  let [from, to] = [0, alongX ? room.dimensions.widthMeters : room.dimensions.depthMeters];
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!;
    const [wall, end, lo, hi] = alongX ? [a.x, b.x, a.y, b.y] : [a.y, b.y, a.x, b.x];
    if (wall !== end || across < Math.min(lo, hi) || across > Math.max(lo, hi)) return;
    if (wall <= own) from = Math.max(from, wall);
    else to = Math.min(to, wall);
  });
  return { from: from + WALL_INSET_M, to: to - WALL_INSET_M };
}

/** The strip off its pole: straight, as long as its tape, through where the pole stood or beside its column.
 *  Along the wall nearest it, unless only the other way has room for it; longer than the room, cut to that. */
export function unwound<T extends UsbStripPlacement>(room: SharedRoom, strip: T): T {
  const pole = poleOutline(room, strip);
  if (!pole) return strip;
  const tape = Math.max(tapeOf(room, strip), 0.05);
  const wall = nearestWall(room, pole.x, pole.y);
  const ways = wall?.alongX === false ? [false, true] : [true, false];
  const { hx, hy } = coveredHalf({ w: pole.width, h: pole.depth, r: pole.rotation });
  const { widthMeters, depthMeters } = room.dimensions;
  const through = (at: RoomCorner, alongX: boolean) => {
    const free = between(room, at, alongX);
    return { at, alongX, free, length: Math.min(tape, free.to - free.from) };
  };
  const beside = ways.flatMap((alongX) => {
    const off = (alongX ? hy : hx) + OFF_COLUMN_M;
    // Off the side of a column that the room is on.
    const inward = (alongX ? depthMeters / 2 - pole.y : widthMeters / 2 - pole.x) < 0 ? -1 : 1;
    return (pole.column === null ? [0] : [inward * off, -inward * off]).flatMap((by) => {
      const at = alongX ? { x: pole.x, y: pole.y + by } : { x: pole.x + by, y: pole.y };
      return insideRoom([at], room) ? [through(at, alongX)] : [];
    });
  });
  // A column that stands where the room was cut away has the room on no side of it: the nearest place that is.
  const near = nearestInside(pole, WALL_INSET_M, room);
  const runs = beside.length > 0 ? beside : ways.map((alongX) => through(near, alongX));
  const { at, alongX, free, length } = runs.reduce((most, run) => (most.length >= run.length - 0.01 ? most : run));
  const straight = { ...ownHeight(room, strip), corners: null, rises: null, wrap: null };
  const from = clamp((alongX ? at.x : at.y) - length / 2, free.from, free.to - length);
  const [a, b] = [mm(from), mm(from + length)];
  return alongX ? { ...straight, startX: a, endX: b, startY: mm(at.y), endY: mm(at.y) } : { ...straight, startX: mm(at.x), endX: mm(at.x), startY: a, endY: b };
}

const middleAt = <T extends UsbStripPlacement>(strip: T, { x, y }: RoomCorner): T => {
  const [startX, startY] = [mm(x), mm(y)];
  return startX === strip.startX && startY === strip.startY && strip.endX === startX && strip.endY === startY ? strip : { ...strip, startX, startY, endX: startX, endY: startY };
};

/**
 * A strip that comes onto a column another one is wound round already: it starts over that one where the ceiling
 * lets it, else as far between its turns as it goes, wound closer where there is no height for that either. Two alike were
 * drawn in one place, and a click took the first of them whichever was meant.
 */
function clearOfOthers<T extends UsbStripPlacement>(room: SharedRoom, strip: T): T {
  const own = stripCoil(room, strip);
  const wrap = resolveStripWrap(strip);
  if (!wrap || own?.pole.column == null) return strip;
  const others = room.usbStrips.flatMap((other) => {
    const coil = other.stripId === strip.stripId ? null : stripCoil(room, other);
    return coil?.pole.column === own.pole.column ? [coil] : [];
  });
  const free = (start: number) => others.every((o) => start >= o.start + o.climb || o.start >= start + own.climb);
  if (free(own.start)) return strip;
  const cm = (v: number) => Math.ceil(v * 100 - 1e-6) / 100;
  const over = others.map((o) => cm(o.start + o.climb + OVER_STRIP_M)).filter((start) => start <= own.startRange.max && free(start));
  if (over.length > 0) return { ...strip, mountHeightMeters: Math.min(...over) };
  /** How far a start is from the nearest line of another one there. */
  const apart = (start: number) =>
    Math.min(...others.map((o) => {
      const pitch = o.climb / o.turns;
      const past = (((start - o.start) % pitch) + pitch) % pitch;
      return start > o.start + o.climb ? Number.POSITIVE_INFINITY : Math.min(past, pitch - past);
    }));
  for (const closer of [null, { ...wrap, turns: own.turnsRange.max }]) {
    const to = closer ? stripCoil(room, { ...strip, wrap: closer })! : own;
    const between = others.flatMap((o) => [1 / 2, 1 / 3, 2 / 3].map((share) => cm(o.start + (share * o.climb) / o.turns)));
    const best = [...between.filter((start) => start <= to.startRange.max), Math.floor(to.startRange.max * 100) / 100].reduce((most, start) => (apart(start) > apart(most) + 1e-6 ? start : most));
    if (apart(best) >= APART_M) return { ...strip, ...(closer && { wrap: closer }), mountHeightMeters: best };
  }
  return strip;
}

/** The strip without the height it was given on its column for another strip's sake: off it that says nothing. */
function ownHeight<T extends UsbStripPlacement>(room: SharedRoom, strip: T): T {
  if (resolveStripMountHeight(strip) === undefined) return strip;
  const plain = { ...strip, mountHeightMeters: null };
  return clearOfOthers(room, plain).mountHeightMeters === strip.mountHeightMeters ? plain : strip;
}

/** `moved` onto a column or off it: turns the app picked are picked anew for what it is round now, the user's are
 *  kept. */
function withOwnTurns<T extends UsbStripPlacement>(room: WrapRoom, strip: T, moved: T): T {
  const [wrap, was, is] = [resolveStripWrap(strip), stripCoil(room, strip), stripCoil(room, moved)];
  if (!wrap || !was || !is || Math.abs(wrap.turns - was.pick) > 0.01) return moved;
  return { ...moved, wrap: { ...wrap, turns: Math.round(is.pick * 100) / 100 } };
}

/** The first place clear of a column, by steps from its middle, where a pole that thick stands; null where a wall is
 *  in the way. */
export function offColumn(room: WrapRoom, column: PoleOutline, diameter: number, dx: number, dy: number): RoomCorner | null {
  const inRoom = insideRoom([column], room);
  for (let n = 1; n <= 40; n++) {
    const to = { x: column.x + dx * n, y: column.y + dy * n };
    const at = spotFor(room, to, diameter);
    // Held back by more than the last step, it is past the wall: further on is the far side of a notch.
    if (inRoom && Math.hypot(at.x - to.x, at.y - to.y) > Math.hypot(dx, dy) + 1e-6) return null;
    if (columnAt(room, at)?.column !== column.column && outOf(column, at) >= diameter / 2) return at;
  }
  return null;
}

/** A wound strip a step on: off a column it goes as many steps as take it clear of it, since the first few
 *  would show nothing; into one, to its middle. */
function stepWound<T extends UsbStripPlacement>(room: SharedRoom, strip: T, pole: PoleOutline, dx: number, dy: number): T {
  const diameter = resolveStripWrap(strip)!.diameterMeters;
  const to = pole.column === null ? spotFor(room, { x: pole.x + dx, y: pole.y + dy }, diameter) : offColumn(room, pole, diameter, dx, dy);
  return to ? woundAt(room, strip, to) : strip;
}

/** Any strip a step on, inside the room. */
export function stepStrip<T extends UsbStripPlacement>(room: SharedRoom, strip: T, dx: number, dy: number): T {
  const pole = poleOutline(room, strip);
  return pole ? stepWound(room, strip, pole, dx, dy) : keepStripInside(translateStrip(strip, dx, dy), roomBoxOf(room));
}

/** Whether two wound strips would be drawn in each other. */
export function polesMeet(room: WrapRoom, a: UsbStripPlacement, b: UsbStripPlacement): boolean {
  const [p, q] = [poleOutline(room, a), poleOutline(room, b)];
  if (!p || !q) return false;
  if (p.column !== null || q.column !== null) return p.column === q.column;
  return Math.hypot(p.x - q.x, p.y - q.y) < (p.width + q.width) / 2;
}

/** A wound strip put down with its middle at `to`, `rise` metres over where it would start there: clear of the
 *  walls, in the middle of a column it is over and of a strip that is round that one, and no higher than its top
 *  fits under the ceiling. */
export function woundAt<T extends UsbStripPlacement>(room: SharedRoom, strip: T, to: RoomCorner, rise = 0): T {
  const at = spotFor(room, to, resolveStripWrap(strip)?.diameterMeters ?? 0);
  const [was, column] = [poleOutline(room, strip)?.column ?? null, columnAt(room, at)];
  const moved = middleAt(strip, column ?? at);
  const placed = (column?.column ?? null) === was ? moved : clearOfOthers(room, withOwnTurns(room, strip, middleAt(ownHeight(room, strip), column ?? at)));
  const coil = rise === 0 ? null : stripCoil(room, placed);
  if (!coil) return placed;
  return { ...placed, mountHeightMeters: clamp(Math.round((coil.start + rise) * 100) / 100, coil.startRange.min, coil.startRange.max) };
}

/** What each wound strip is drawn round, by its id. */
export const stripPoles = (room: Pick<RoomMapConfig, "usbStrips"> & WrapRoom): Map<string, PoleOutline> =>
  new Map(room.usbStrips.flatMap((strip): [string, PoleOutline][] => {
    const pole = poleOutline(room, strip);
    return pole ? [[strip.stripId, pole]] : [];
  }));

/** The outline as an SVG polygon's points, `scale` px to the metre. */
export const polePoints = (pole: PoleOutline, scale = 1, off = 0): string =>
  outlinePoints(pole, off)
    .map(({ x, y }) => `${x * scale},${y * scale}`)
    .join(" ");

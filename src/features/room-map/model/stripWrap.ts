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
  type StripWrap,
  type UsbStripPlacement,
} from "@/shared/contracts/roomMap";
import { resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";
import { clamp } from "@/shared/lib/math";

import { coveredHalf, keepStripInside, roomBoxOf } from "./pieceGeometry";
import { insideRoom } from "./roomFootprint";
import { legsThrough } from "./stripCorners";
import { ceilingOf, drawnStripPath, TAPE_WIDTH_M } from "./stripPath";
import { nearestWall, WALL_INSET_M } from "./stripWall";

type WrapRoom = Pick<RoomMapConfig, "dimensions" | "footprint" | "structures">;

/** A pole's size where none was given, and the ones its card takes. */
const POLE_M = 0.1;
export const POLE_SIZE_M = { min: 0.02, max: 1 } as const;
/** Between one turn and the next where the app picks the turns, and the closest two may lie. */
const TURN_APART_M = 0.2;
const TURNS_CLOSEST_M = 0.02;
const MOST_TURNS = 200;
const HALF_TURN = 0.5;
/** How far a tape climbs when neither its length nor a height says. */
const CLIMB_M = 1.5;
/** Over the skirting, where one with no height of its own starts; a column has a skirting to clear. */
const START_M = 0.08;
/** A strip this near a column is wound round that one. */
const NEAR_COLUMN_M = 0.4;
/** Between a column and the strip taken off it. */
const OFF_COLUMN_M = 0.1;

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
function outOf({ x, y, width, depth, rotation, round }: PoleOutline, at: RoomCorner): number {
  const [c, s] = [Math.cos((rotation * Math.PI) / 180), Math.sin((rotation * Math.PI) / 180)];
  const [dx, dy] = [at.x - x, at.y - y];
  const [across, along] = [Math.abs(dx * c + dy * s), Math.abs(dy * c - dx * s)];
  if (!round) return Math.hypot(Math.max(0, across - width / 2), Math.max(0, along - depth / 2));
  const share = Math.hypot(across / (width / 2), along / (depth / 2));
  return share <= 1 ? 0 : Math.hypot(across, along) * (1 - 1 / share);
}

const columnsOf = (room: WrapRoom): PoleOutline[] => resolveRoomStructures(room).flatMap((s) => (s.kind === STRUCTURE_KINDS.COLUMN ? [outlineOf(s)] : []));

function columnAt(room: WrapRoom, at: RoomCorner): PoleOutline | null {
  return columnsOf(room).find((column) => outOf(column, at) <= 1e-6) ?? null;
}

/** What a wound strip is drawn round: the column its middle stands in, else its own pole, held in the room
 *  where an older build put it against a wall by its middle alone. */
export function poleOutline(room: WrapRoom, strip: UsbStripPlacement): PoleOutline | null {
  const wrap = resolveStripWrap(strip);
  if (!wrap) return null;
  const at = { x: strip.startX, y: strip.startY };
  const column = columnAt(room, at);
  if (column) return column;
  const inside = keepStripInside(strip, roomBoxOf(room));
  return { x: inside.startX, y: inside.startY, width: wrap.diameterMeters, depth: wrap.diameterMeters, rotation: 0, round: true, column: null };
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

/** The strip as it winds: its climb follows from its tape and its turns, or is its own where the tape's length
 *  is not known. Null for one on no pole. */
export function stripCoil(room: WrapRoom, strip: UsbStripPlacement): StripCoil | null {
  const wrap = resolveStripWrap(strip);
  const pole = wrap && poleOutline(room, strip);
  if (!wrap || !pole) return null;
  const top = ceilingOf(room);
  const low = pole.column === null ? mm(TAPE_WIDTH_M / 2) : START_M;
  const highest = Math.max(top - low, 0.1);
  const round = wayRound(pole);
  const density = resolveStripDensity(strip);
  const wantedStart = Math.max(resolveStripMountHeight(strip) ?? START_M, low);
  const done = (turns: number, climb: number, taped: number, over: number, range: { min: number; max: number }): StripCoil => {
    const startRange = { min: low, max: Math.max(low, mm(top - climb)) };
    return { pole, turns, climb, start: clamp(wantedStart, startRange.min, startRange.max), taped, over, turnsRange: tenths(range), startRange };
  };
  if (density === undefined) {
    const climb = Math.min(wrap.riseMeters ?? CLIMB_M, highest);
    const range = { min: 0.1, max: Math.min(MOST_TURNS, climb / TURNS_CLOSEST_M) };
    const turns = clamp(wrap.turns, range.min, Math.max(range.min, range.max));
    return done(turns, climb, Math.hypot(climb, turns * round), 0, range);
  }
  const tape = strip.ledCount / density;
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

/** How long the strip's tape is, or its run as it is drawn where nothing says. */
function tapeOf(room: WrapRoom, strip: UsbStripPlacement): number {
  const density = resolveStripDensity(strip);
  if (density !== undefined) return strip.ledCount / density;
  return stripCoil(room, strip)?.taped ?? legsThrough(drawnStripPath(room, strip)).reduce((sum, leg) => sum + leg.length, 0);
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

/** The strip wound round the column it lies at, else round a thin pole where its middle is. */
export function wound<T extends UsbStripPlacement>(room: WrapRoom, strip: T): T {
  const at = columnNear(room, strip) ?? stripCentre(strip);
  const [x, y] = [mm(at.x), mm(at.y)];
  const base: T = { ...strip, startX: x, startY: y, endX: x, endY: y, corners: null, rises: null, wrap: { diameterMeters: POLE_M, turns: 1 } };
  const placed = keepStripInside(base, roomBoxOf(room));
  const tape = Math.max(tapeOf(room, strip), 0.3);
  const round = wayRound(poleOutline(room, placed)!);
  // Up from where the strip was, as far as the ceiling lets it.
  const highest = ceilingOf(room) - START_M;
  const above = clamp(ceilingOf(room) - (resolveStripMountHeight(strip) ?? START_M), Math.min(0.5, highest), highest);
  const { min, max } = turnsFor(tape, round, above);
  const turns = Math.round(steadyTurns(tape, round, min, max) * 100) / 100;
  const climb = Math.sqrt(Math.max(0, tape * tape - (turns * round) ** 2));
  const wrap: StripWrap = { diameterMeters: POLE_M, turns, ...(resolveStripDensity(strip) === undefined && { riseMeters: Math.max(0.05, Math.round(climb * 100) / 100) }) };
  return { ...placed, wrap };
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
export function unwound<T extends UsbStripPlacement>(room: WrapRoom, strip: T): T {
  const pole = poleOutline(room, strip);
  if (!pole) return strip;
  const tape = Math.max(tapeOf(room, strip), 0.05);
  const wall = nearestWall(room, pole.x, pole.y);
  const ways = wall?.alongX === false ? [false, true] : [true, false];
  const { hx, hy } = coveredHalf({ w: pole.width, h: pole.depth, r: pole.rotation });
  const { widthMeters, depthMeters } = room.dimensions;
  const runs = ways.flatMap((alongX) => {
    const off = (alongX ? hy : hx) + OFF_COLUMN_M;
    // Off the side of a column that the room is on.
    const inward = (alongX ? depthMeters / 2 - pole.y : widthMeters / 2 - pole.x) < 0 ? -1 : 1;
    return (pole.column === null ? [0] : [inward * off, -inward * off]).flatMap((by) => {
      const at = alongX ? { x: pole.x, y: pole.y + by } : { x: pole.x + by, y: pole.y };
      if (!insideRoom([at], room)) return [];
      const free = between(room, at, alongX);
      return [{ at, alongX, free, length: Math.min(tape, free.to - free.from) }];
    });
  });
  const best = runs.reduce<(typeof runs)[number] | null>((most, run) => (most && most.length >= run.length - 0.01 ? most : run), null);
  const straight = { ...strip, corners: null, rises: null, wrap: null };
  if (!best) return straight;
  const { at, alongX, free, length } = best;
  const from = clamp((alongX ? at.x : at.y) - length / 2, free.from, free.to - length);
  const [a, b] = [mm(from), mm(from + length)];
  return alongX ? { ...straight, startX: a, endX: b, startY: mm(at.y), endY: mm(at.y) } : { ...straight, startX: mm(at.x), endX: mm(at.x), startY: a, endY: b };
}

const middleAt = <T extends UsbStripPlacement>(strip: T, { x, y }: RoomCorner): T => {
  const [startX, startY] = [mm(x), mm(y)];
  return startX === strip.startX && startY === strip.startY && strip.endX === startX && strip.endY === startY ? strip : { ...strip, startX, startY, endX: startX, endY: startY };
};

/** A wound strip put down in a column stands in its middle, where it is drawn. Any other as it is. */
export function seatedOnColumn<T extends UsbStripPlacement>(room: WrapRoom, strip: T): T {
  const pole = poleOutline(room, strip);
  return pole?.column != null ? middleAt(strip, pole) : strip;
}

/** A wound strip a step on: off a column it goes as many steps as take it clear of it, since the first few
 *  would show nothing; into one, to its middle. */
export function stepWound<T extends UsbStripPlacement>(room: WrapRoom, strip: T, dx: number, dy: number): T {
  const pole = poleOutline(room, strip);
  const wrap = resolveStripWrap(strip);
  if (!pole || !wrap) return strip;
  const box = roomBoxOf(room);
  const to = (n: number) => keepStripInside(middleAt(strip, { x: pole.x + dx * n, y: pole.y + dy * n }), box);
  if (pole.column === null) return seatedOnColumn(room, to(1));
  for (let n = 1; n <= 40; n++) {
    const next = to(n);
    const at = { x: next.startX, y: next.startY };
    if (columnAt(room, at)?.column === pole.column || outOf(pole, at) < wrap.diameterMeters / 2) continue;
    return seatedOnColumn(room, next);
  }
  return strip;
}

/** Whether two wound strips would be drawn in each other. */
export function polesMeet(room: WrapRoom, a: UsbStripPlacement, b: UsbStripPlacement): boolean {
  const [p, q] = [poleOutline(room, a), poleOutline(room, b)];
  if (!p || !q) return false;
  if (p.column !== null || q.column !== null) return p.column === q.column;
  return Math.hypot(p.x - q.x, p.y - q.y) < (p.width + q.width) / 2;
}

/** A wound strip put down with its middle at `to`, `rise` metres over where it was drawn: inside the room, in
 *  the middle of a column it is over, and no higher than its top fits under the ceiling. */
export function woundAt<T extends UsbStripPlacement>(room: WrapRoom, strip: T, to: RoomCorner, rise = 0): T {
  const placed = seatedOnColumn(room, keepStripInside(middleAt(strip, to), roomBoxOf(room)));
  const [was, is] = [stripCoil(room, strip), stripCoil(room, placed)];
  if (rise === 0 || !was || !is) return placed;
  return { ...placed, mountHeightMeters: clamp(Math.round((was.start + rise) * 100) / 100, is.startRange.min, is.startRange.max) };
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

// Where the words over the room from above go: beside what they are about, and never over one another.
import type { RoomCorner } from "@/shared/contracts/roomMap";

import type { StripMark } from "./aboveMarks";

export interface LabelBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const CHIP_PX = 20;
/** From the middle of a strip to the near edge of its height. */
const OFF_PX = 9;
/** Out of the room, past its wall as it is drawn. */
const PAST_WALL_M = 0.1;

const meet = (a: LabelBox, b: LabelBox) => a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;

/** The longest run of a strip, which its height stands beside. */
function longestLeg(points: readonly RoomCorner[]): [RoomCorner, RoomCorner] {
  let best: [RoomCorner, RoomCorner] = [points[0]!, points[1] ?? points[0]!];
  const length = ([a, b]: [RoomCorner, RoomCorner]) => Math.hypot(b.x - a.x, b.y - a.y);
  points.slice(2).forEach((b, i) => {
    const leg: [RoomCorner, RoomCorner] = [points[i + 1]!, b];
    if (length(leg) > length(best)) best = leg;
  });
  return best;
}

/** A place in pixels for each strip's height: past the wall it is on, else beside its run, and further along
 *  that where another stands already, or one of `before`. */
export function placeHeights(strips: readonly (StripMark & { width: number })[], scale: number, before: readonly LabelBox[] = []): Map<string, LabelBox> {
  const taken: LabelBox[] = [...before];
  const placed = new Map<string, LabelBox>();
  for (const strip of strips) {
    const [a, b] = longestLeg(strip.points);
    const away = strip.pole ? { x: 1, y: 0 } : (strip.outward ?? (Math.abs(b.x - a.x) >= Math.abs(b.y - a.y) ? { x: 0, y: 1 } : { x: 1, y: 0 }));
    const off = OFF_PX + (strip.pole ? (Math.max(strip.pole.width, strip.pole.depth) / 2) * scale : strip.outward ? PAST_WALL_M * scale - OFF_PX + 5 : 0);
    const boxAt = (share: number): LabelBox => {
      const x = (a.x + (b.x - a.x) * share) * scale + away.x * off;
      const y = (a.y + (b.y - a.y) * share) * scale + away.y * off;
      return {
        left: Math.round(away.x > 0 ? x : away.x < 0 ? x - strip.width : x - strip.width / 2),
        top: Math.round(away.y > 0 ? y : away.y < 0 ? y - CHIP_PX : y - CHIP_PX / 2),
        width: strip.width,
        height: CHIP_PX,
      };
    };
    const box = [0.5, 0.25, 0.75, 0, 1].map(boxAt).find((at) => !taken.some((other) => meet(at, other))) ?? boxAt(0.5);
    taken.push(box);
    placed.set(strip.id, box);
  }
  return placed;
}

/** Between the screen's own strip, drawn behind it, and the word over that. */
const OVER_STRIP_PX = 12;
/** A frame's handles stand on its edge, its knob past the front. */
const HANDLE_PX = 14;
const KNOB_AT_PX = 18;
const KNOB_BOX_PX = 22;

/** The handles round a picked piece and its knob, in pixels, by its middle, its size and its turn in degrees. */
export function frameMarks({ x, y, width, height, turn }: { x: number; y: number; width: number; height: number; turn: number }): LabelBox[] {
  const [c, s] = [Math.cos((turn * Math.PI) / 180), Math.sin((turn * Math.PI) / 180)];
  const box = (dx: number, dy: number, size: number): LabelBox => ({ left: x + dx * c - dy * s - size / 2, top: y + dx * s + dy * c - size / 2, width: size, height: size });
  const [hw, hh] = [width / 2, height / 2];
  const handles = [-1, 0, 1].flatMap((sx) => [-1, 0, 1].flatMap((sy) => (sx || sy ? [box(sx * hw, sy * hh, HANDLE_PX)] : [])));
  return [...handles, box(0, -hh - KNOB_AT_PX, KNOB_BOX_PX)];
}

/** Where the word of the strip behind the screen goes: before the screen, else behind the strip, else beside the two,
 *  where none of `taken` stands. */
export function placeScreenWord({ x, y, width }: { x: number; y: number; width: number }, word: number, taken: readonly LabelBox[]): LabelBox {
  const box = (left: number, top: number): LabelBox => ({ left: Math.round(left), top: Math.round(top), width: word, height: CHIP_PX });
  const spots = [box(x - word / 2, y + OFF_PX), box(x - word / 2, y - OVER_STRIP_PX - CHIP_PX), box(x + width / 2 + OFF_PX, y - CHIP_PX / 2), box(x - width / 2 - OFF_PX - word, y - CHIP_PX / 2)];
  return spots.find((at) => !taken.some((other) => meet(at, other))) ?? spots[0]!;
}

const NAME_PX = 18;
const NAME_OFF_PX = 8;
/** The turn knob over a piece's front, with a gap past it. */
const KNOB_PX = 29;
const PAST_KNOB_PX = 7;

export interface NamedPiece {
  /** Its middle and half what it covers up and down the screen, in pixels. */
  cy: number;
  halfY: number;
  /** Half its depth and its turn in degrees, for one with a knob at its front. */
  knob: { half: number; turn: number } | null;
}

/** Where a picked piece's name goes: under it, or over it and its knob where that would be past `floor`. */
export function placeName({ cy, halfY, knob }: NamedPiece, floor: number): { top: number; over: boolean } {
  const under = cy + halfY + NAME_OFF_PX;
  if (under + NAME_PX <= floor) return { top: under, over: false };
  const up = knob ? (knob.half + KNOB_PX) * Math.cos((knob.turn * Math.PI) / 180) + PAST_KNOB_PX : 0;
  return { top: cy - Math.max(halfY + NAME_OFF_PX, up) - NAME_PX, over: true };
}

/** The top of a strip's height that would be past `floor`: before its run, not past the wall. */
export const heightBefore = ({ points }: Pick<StripMark, "points">, scale: number): number => {
  const [a, b] = longestLeg(points);
  return Math.round(Math.max(a.y, b.y) * scale - OFF_PX - CHIP_PX);
};

/** Where the TV wall's name starts: over its middle, or its nearer end where a strip's height stands there. */
export function placeWallName(from: number, to: number, width: number, top: number, taken: readonly LabelBox[]): number {
  const box = (left: number): LabelBox => ({ left, top, width, height: 14 });
  const free = [(from + to - width) / 2, to - width, from].find((left) => !taken.some((other) => meet(box(left), other)));
  return Math.round(free ?? (from + to - width) / 2);
}

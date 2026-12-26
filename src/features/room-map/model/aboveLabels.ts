// Where the words over the room from above go: beside what they are about, and never over one another.
import type { RoomCorner } from "@/shared/contracts/roomMap";

import type { StripMark } from "./aboveMarks";
import type { PieceGap } from "./pieceGaps";
import { coveredHalf, type PieceBox } from "./pieceGeometry";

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
 *  where none of `taken` stands and not past `floor`; with no such place, behind the strip past all that stands there. */
export function placeScreenWord({ x, y, width, tall = 0 }: { x: number; y: number; width: number; tall?: number }, word: number, taken: readonly LabelBox[], floor: number): LabelBox {
  const box = (left: number, top: number): LabelBox => ({ left: Math.round(left), top: Math.round(top), width: word, height: CHIP_PX });
  // One that stands sideways is as tall on the screen as another is wide, and its strip is beside it.
  const half = tall / 2;
  const off = OFF_PX + (tall > width ? OVER_STRIP_PX - OFF_PX : 0);
  const spots = [box(x - word / 2, y + half + OFF_PX), box(x - word / 2, y - half - OVER_STRIP_PX - CHIP_PX), box(x + width / 2 + off, y - CHIP_PX / 2), box(x - width / 2 - off - word, y - CHIP_PX / 2)];
  const free = spots.find((at) => at.top + CHIP_PX <= floor && !taken.some((other) => meet(at, other)));
  if (free) return free;
  const behind = spots[1]!;
  for (let other = taken.find((each) => meet(behind, each)); other; other = taken.find((each) => meet(behind, each))) behind.top = Math.floor(other.top) - CHIP_PX - 2;
  return behind;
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

/** Its name's line, as wide as `width`: how long the name is stands nowhere but in the name. */
export const nameLine = (piece: NamedPiece, floor: number, middle: number, width: number): LabelBox => ({ left: middle - width / 2, top: placeName(piece, floor).top, width, height: NAME_PX });

const GAP_CHIP = { width: 52, height: 22 };
/** Clear of the handles, which reach out of the piece, of the knob over it and of its name; `inside`, of its own edge. */
const CLEAR_PX = { side: 28, end: 32, named: 58, inside: 10 };

/** Where a picked piece's distance to one side goes, in pixels. */
export function placeGap(gap: PieceGap, box: PieceBox, scale: number, floor: number, { screen: isScreen, knob }: { screen: boolean; knob: boolean }): LabelBox {
  const { hx, hy } = coveredHalf(box);
  const [left, top] = [((gap.from.x + gap.until.x) / 2) * scale - GAP_CHIP.width / 2, ((gap.from.y + gap.until.y) / 2) * scale - GAP_CHIP.height / 2];
  const [cx, cy] = [(box.x + box.w / 2) * scale, (box.y + box.h / 2) * scale];
  const beside = { left: cx - hx * scale - CLEAR_PX.side - GAP_CHIP.width, right: cx + hx * scale + CLEAR_PX.side };
  const at = (): { left: number; top: number } => {
    switch (gap.side) {
      // Halfway to the wall the screen's height stick lay over it, which stands just past these.
      case "left":
        return { left: isScreen ? beside.left : Math.min(left, beside.left), top };
      case "right":
        return { left: isScreen ? beside.right : Math.max(left, beside.right), top };
      case "top": {
        const { over } = placeName({ cy, halfY: hy * scale, knob: !knob ? null : { half: (box.h / 2) * scale, turn: box.r } }, floor);
        return { left, top: Math.min(top, cy - hy * scale - (over ? CLEAR_PX.named : CLEAR_PX.end) - GAP_CHIP.height) };
      }
      case "bottom": {
        const under = Math.max(top, cy + hy * scale + CLEAR_PX.end);
        // With no room for it there it stands in the piece, at the edge it is measured from.
        return { left, top: under + GAP_CHIP.height <= floor ? under : Math.max(cy + hy * scale - CLEAR_PX.inside - GAP_CHIP.height, cy - GAP_CHIP.height / 2) };
      }
    }
  };
  return { ...at(), ...GAP_CHIP };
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

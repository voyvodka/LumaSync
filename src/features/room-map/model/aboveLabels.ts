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
 *  that where another stands already. */
export function placeHeights(strips: readonly (StripMark & { width: number })[], scale: number): Map<string, LabelBox> {
  const taken: LabelBox[] = [];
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

/** Where the TV wall's name starts: over its middle, or its nearer end where a strip's height stands there. */
export function placeWallName(from: number, to: number, width: number, top: number, taken: readonly LabelBox[]): number {
  const box = (left: number): LabelBox => ({ left, top, width, height: 14 });
  const free = [(from + to - width) / 2, to - width, from].find((left) => !taken.some((other) => meet(box(left), other)));
  return Math.round(free ?? (from + to - width) / 2);
}

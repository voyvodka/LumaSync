// A bookshelf's boards, for the 3D room that builds them and a strip laid along them.
import { clamp } from "@/shared/lib/math";

/** The foot the lowest board lies on. */
const FOOT = 0.045;
/** The sides, the top and the bottom. */
export const SHELF_WALL = 0.022;
export const SHELF_BOARD = 0.018;
/** About this apart. */
const GAP = 0.35;

/** Its height as built, how many spaces it has one over the other, and how far apart its boards are. */
export function shelfPlan(top: number): { height: number; spaces: number; gap: number; foot: number } {
  const height = clamp(top, 0.5, 3);
  const spaces = Math.max(2, Math.round((height - 0.06) / GAP));
  return { height, spaces, gap: (height - SHELF_WALL - FOOT) / spaces, foot: FOOT };
}

/** How high the middle of each board between two spaces is, lowest first. */
export function shelfBoards(top: number): number[] {
  const { spaces, gap, foot } = shelfPlan(top);
  return Array.from({ length: spaces - 1 }, (_, i) => foot + (i + 1) * gap + SHELF_BOARD / 2);
}

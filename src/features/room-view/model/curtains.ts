// Where a window's curtains hang, along its wall from the window's middle. One reading for what is drawn from above and the
// 3D room.
import { BETWEEN_OPENINGS, type Walls } from "@/features/room-map/model/openings";
import { anchorWallItem, rightOn, type WallAnchor } from "@/features/room-map/model/roomStructures";
import { CURTAIN_STYLES, STRUCTURE_KINDS, type WindowStructure } from "@/shared/contracts/roomMap";
import { isWallStructure, resolveRoomStructures } from "@/shared/contracts/roomStructureResolver";

/** How far off the wall they hang: clear of the sill they are given. */
export const CURTAIN_OUT = 0.085;
/** Half the depth of a fold. */
export const CURTAIN_FOLD = 0.026;
/** How far the rod runs past the window, where the wall does. */
const PAST = 0.32;
const KNOB = 0.02;

export interface CurtainRun {
  rod: { from: number; to: number };
  panels: { from: number; to: number; folds: number }[];
}

/** How high over the floor it ends. */
const HEM = 0.08;
/** Where its cloth ends: over the floor, or over the `before` that stands there. */
export const clothFoot = (sill: number, before: number): number => Math.max(Math.min(sill, HEM), Math.min(before + 0.02, sill - 0.05));

/** The run on its own wall: as far as the next opening's casing or board, and halfway to a window with curtains of its own. */
export function curtainsAt(config: Walls, window: WindowStructure, on: WallAnchor): CurtainRun {
  const [from, to] = [on.centre - on.width / 2, on.centre + on.width / 2];
  let [lo, hi] = [on.lo, on.hi];
  for (const s of resolveRoomStructures(config)) {
    if (!isWallStructure(s) || s.kind === STRUCTURE_KINDS.PICTURE || s.id === window.id) continue;
    const next = anchorWallItem(s, config);
    if (next?.edge !== on.edge) continue;
    const curtained = s.kind === STRUCTURE_KINDS.WINDOW && s.curtains !== undefined;
    const reach = (edge: number, own: number) => (curtained ? (edge + own) / 2 : edge + (Math.sign(own - edge) * BETWEEN_OPENINGS) / 2);
    if (next.centre < on.centre) lo = Math.max(lo, reach(next.centre + next.width / 2, from));
    else hi = Math.min(hi, reach(next.centre - next.width / 2, to));
  }
  const [low, high] = [from - lo, hi - to];
  return rightOn(on) > 0 ? curtainRun(window, on.width, low, high) : curtainRun(window, on.width, high, low);
}

/** `left` and `right`: how much wall there is past the window's two sides. */
export function curtainRun(window: Pick<WindowStructure, "curtains">, width: number, left: number, right: number): CurtainRun {
  const from = -width / 2 - Math.max(Math.min(PAST, left - KNOB), 0);
  const to = width / 2 + Math.max(Math.min(PAST, right - KNOB), 0);
  const [a, b] = [from + 0.035, to - 0.035];
  if (window.curtains === CURTAIN_STYLES.CLOSED) {
    const mid = (a + b) / 2;
    const folds = Math.max(3, Math.round((mid - a) / 0.12));
    return { rod: { from, to }, panels: [{ from: a, to: mid + 0.004, folds }, { from: mid - 0.004, to: b, folds }] };
  }
  // Gathered past the glass; with no wall to stand before, over its edge.
  const gathered = 0.14;
  return {
    rod: { from, to },
    panels: [
      { from: a, to: Math.max(-width / 2 + 0.03, a + gathered), folds: 5 },
      { from: Math.min(width / 2 - 0.03, b - gathered), to: b, folds: 5 },
    ],
  };
}

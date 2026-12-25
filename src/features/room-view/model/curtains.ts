// Where a window's curtains hang, along its wall from the window's middle. One reading for what is drawn from above and the
// 3D room.
import { CURTAIN_STYLES, type WindowStructure } from "@/shared/contracts/roomMap";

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

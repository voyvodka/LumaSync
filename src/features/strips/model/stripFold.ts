interface Box {
  width: number;
  height: number;
}

/** The share of the outline's width that stays free on each side of its middle: a screen's case is there. */
const MIDDLE = 0.16;

/**
 * The middle of a strip's folded leftover, measured from the middle of the screen: beside the last LED, `margin`
 * inside the outline and off the screen's middle. How it really lies nobody has said, so it is a place to show it
 * and no more. `across`: that LED is on the top or the bottom edge. Whichever way y runs.
 */
export function foldBeside(last: { x: number; y: number }, across: boolean, screen: Box, fold: Box, margin: number): { x: number; y: number } {
  const [right, up] = [screen.width / 2 - margin - fold.width / 2, screen.height / 2 - margin - fold.height / 2];
  const within = (value: number, most: number) => Math.min(Math.max(value, -Math.max(most, 0)), Math.max(most, 0));
  const side = last.x < 0 ? -1 : 1;
  if (!across) return { x: side * right, y: within(last.y, up) };
  const free = MIDDLE * screen.width + fold.width / 2;
  return { x: side * Math.min(Math.max(Math.abs(last.x), free), Math.max(right, 0)), y: (last.y < 0 ? -1 : 1) * Math.max(up, 0) };
}

/** How wide a fold may be to fit between that middle and the edge. */
export const foldRoom = (screen: Box, margin: number): Box => ({
  width: Math.max(screen.width * (0.5 - MIDDLE) - margin, screen.width * 0.1),
  height: Math.max(screen.height * 0.8 - 2 * margin, screen.height * 0.2),
});

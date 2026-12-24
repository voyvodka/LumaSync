/** Under 25 frames a second a turning room is seen to step. A steady 30, which a battery saver caps
 *  the display at, stays as it is. */
const SLOW_MS = 40;
/** So many frames of movement decide, three in four of them slow: one long build or another
 *  program's busy second does not. */
const FRAMES = 24;
const SLOW_FRAMES = 18;
/** The first frames of a movement carry uploads and the renderer waking. */
const SKIPPED = 3;
/** Longer than any frame: the window was away. */
const AWAY_MS = 500;

export interface FrameWatch {
  /** A frame drawn while something moved took `ms`; true once the room is too slow here. */
  frame(ms: number): boolean;
  /** The movement ended. */
  rest(): void;
}

export function createFrameWatch(): FrameWatch {
  const recent: boolean[] = [];
  let run = 0;
  return {
    frame(ms) {
      if (ms > AWAY_MS || ++run <= SKIPPED) return false;
      if (recent.push(ms > SLOW_MS) > FRAMES) recent.shift();
      return recent.length === FRAMES && recent.filter(Boolean).length >= SLOW_FRAMES;
    },
    rest() {
      run = 0;
    },
  };
}

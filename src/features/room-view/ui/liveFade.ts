import type { LiveStripColours } from "./roomScene";

/** The first colours come in over the drawn ones, and go when none follow, in this long. */
const FADE_MS = 200;

interface LiveFadeBy {
  /** Hands `step` 0 to 1 over `ms`, until it is there or stopped. */
  play: (ms: number, step: (t: number) => void) => () => void;
  /** At once, without the way there. */
  jumps: () => boolean;
  /** Draws the colours, `share` of them and as lit as `gain`; true when that changed the picture. */
  draw: (colours: LiveStripColours | null, share: number, gain: number) => boolean;
}

export interface LiveFade {
  /** The strips' colours now, or `null` once none follow. */
  colours(next: LiveStripColours | null): void;
  /** The mode the room is on its way to lights the strips, or not. */
  lit(on: boolean): void;
  /** How far an Off has taken the strips out, 0 to 1. */
  wentOut(share: number): void;
  /** Draws them as they are, over a room built anew. */
  again(): void;
  stop(): void;
}

/** What becomes of the strips' own colours as they come and go. An Off takes them out with the strips'
 *  light: faded to the mode's colour first, a green strip went violet on its way to dark. */
export function createLiveFade({ play, jumps, draw }: LiveFadeBy): LiveFade {
  let shown: LiveStripColours | null = null;
  let follows = false;
  let isLit = true;
  let [share, gain] = [0, 1];
  let goal = 0;
  let stopPlay = () => {};

  const again = () => draw(shown, share, gain);
  const fade = (to: 0 | 1) => {
    if (goal === to) return;
    stopPlay();
    goal = to;
    const from = share;
    const step = (t: number) => {
      share = from + (to - from) * t;
      if (share === 0) shown = null;
      again();
    };
    if (jumps()) step(1);
    else stopPlay = play(FADE_MS, step);
  };
  const drop = () => {
    stopPlay();
    [shown, share, goal] = [null, 0, 0];
    again();
  };

  return {
    colours(next) {
      follows = next !== null;
      if (next) {
        shown = next;
        again();
        fade(1);
      } else if (isLit) fade(0);
      else if (gain === 0) drop();
    },
    lit(on) {
      isLit = on;
      if (on) {
        gain = 1;
        if (!follows && share > 0) fade(0);
        return;
      }
      // Let go of in the same moment, before the Off was known.
      if (!follows && goal === 0 && share > 0) {
        stopPlay();
        goal = 1;
      }
    },
    wentOut(out) {
      gain = 1 - out;
      if (out === 1 && !follows) drop();
      else again();
    },
    again,
    stop: () => stopPlay(),
  };
}

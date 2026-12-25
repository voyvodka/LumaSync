import { describe, expect, it } from "vitest";

import { createLiveFade } from "../liveFade";

function open(jumps = false) {
  const drawn: { colours: boolean; share: number; gain: number }[] = [];
  let playing: ((t: number) => void) | null = null;
  const fade = createLiveFade({
    play: (_, step) => {
      playing = step;
      return () => {
        playing = null;
      };
    },
    jumps: () => jumps,
    draw: (colours, share, gain) => drawn.push({ colours: colours !== null, share, gain }) > 0,
  });
  const to = (t: number) => {
    const step = playing;
    if (t === 1) playing = null;
    step?.(t);
  };
  return { fade, to, now: () => drawn[drawn.length - 1], isPlaying: () => playing !== null };
}
const COLOURS = new Map([["usb-1", new Uint8Array(3)]]);

describe("createLiveFade", () => {
  it("brings the first colours in over the still picture, and the next ones at once", () => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    expect(now()).toEqual({ colours: true, share: 0, gain: 1 });
    to(0.5);
    fade.colours(COLOURS);
    expect(now()!.share).toBe(0.5);
    to(1);
    fade.colours(COLOURS);
    expect(now()).toEqual({ colours: true, share: 1, gain: 1 });
  });

  // A still screen sends one picture, and none would bring it back.
  it("keeps the first colours when the fade begins in the moment they came", () => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    to(0);
    expect(now()).toEqual({ colours: true, share: 0, gain: 1 });
    to(1);
    expect(now()).toEqual({ colours: true, share: 1, gain: 1 });
  });

  it("goes back to the still picture once none follow, and turns round for new ones", () => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    to(1);
    fade.colours(null);
    to(0.25);
    expect(now()!.share).toBe(0.75);
    fade.colours(COLOURS);
    to(1);
    expect(now()!.share).toBe(1);
    fade.colours(null);
    to(1);
    expect(now()).toEqual({ colours: false, share: 0, gain: 1 });
  });

  // Faded to the mode's still colour first, a green strip went violet on its way to dark.
  it.each(["the feed goes first", "the Off is known first"])("takes them out with the strips' light as the lights go off, when %s", (order) => {
    const { fade, to, now, isPlaying } = open();
    fade.colours(COLOURS);
    to(1);
    if (order === "the feed goes first") {
      fade.colours(null);
      fade.lit(false);
    } else {
      fade.lit(false);
      fade.colours(null);
    }
    expect(isPlaying()).toBe(false);
    fade.wentOut(0.4);
    expect(now()).toEqual({ colours: true, share: 1, gain: 0.6 });
    fade.wentOut(1);
    expect(now()).toEqual({ colours: false, share: 0, gain: 0 });
    fade.lit(true);
    fade.again();
    expect(now()).toEqual({ colours: false, share: 0, gain: 1 });
  });

  it("lets go of what an Off left when the lights come on before it was through", () => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    to(1);
    fade.colours(null);
    fade.lit(false);
    fade.wentOut(0.9);
    const dim = now()!.gain;
    fade.lit(true);
    // They were at full light again for a moment, all but gone before.
    to(0.05);
    expect(now()!.gain).toBe(dim);
    to(1);
    expect(now()).toEqual({ colours: false, share: 0, gain: 1 });
  });

  it.each(["have gone for the Off", "never stopped"])("brings the light back with the colours that come after an Off that was not through, when those before it %s", (what) => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    to(1);
    fade.lit(false);
    if (what === "have gone for the Off") fade.colours(null);
    fade.wentOut(0.8);
    const dim = now()!.gain;
    fade.lit(true);
    fade.colours(COLOURS);
    to(0);
    expect(now()!.gain).toBe(dim);
    to(0.5);
    const half = now()!.gain;
    expect(half).toBeGreaterThan(dim);
    expect(half).toBeLessThan(1);
    // The next picture does not hold it up.
    fade.colours(COLOURS);
    to(1);
    expect(now()).toEqual({ colours: true, share: 1, gain: 1 });
  });

  it("goes out from the light it has when an Off comes before the last one was made good", () => {
    const { fade, to, now } = open();
    fade.colours(COLOURS);
    to(1);
    fade.lit(false);
    fade.wentOut(0.8);
    const dim = now()!.gain;
    fade.lit(true);
    fade.lit(false);
    fade.wentOut(0);
    expect(now()!.gain).toBe(dim);
    fade.wentOut(0.5);
    expect(now()!.gain).toBeCloseTo(dim / 2);
    fade.colours(null);
    fade.wentOut(1);
    expect(now()).toEqual({ colours: false, share: 0, gain: 0 });
  });

  it("is there at once where nothing may move", () => {
    const { fade, now } = open(true);
    fade.colours(COLOURS);
    expect(now()!.share).toBe(1);
    fade.colours(null);
    expect(now()).toEqual({ colours: false, share: 0, gain: 1 });
  });
});

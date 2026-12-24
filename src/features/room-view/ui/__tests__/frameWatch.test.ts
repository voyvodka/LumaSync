import { describe, expect, it } from "vitest";

import { createFrameWatch } from "../frameWatch";

const run = (frames: number[], watch = createFrameWatch()) => frames.map((ms) => watch.frame(ms)).lastIndexOf(true) !== -1;
const times = (n: number, ms: number) => Array.from({ length: n }, () => ms);

describe("createFrameWatch", () => {
  it("calls a room drawn at 10 to 20 frames a second slow, and one at 30 or 60 not", () => {
    expect(run(times(40, 100))).toBe(true);
    expect(run(times(40, 50))).toBe(true);
    expect(run(times(400, 33.4))).toBe(false);
    expect(run(times(400, 16.7))).toBe(false);
  });

  // Longer than half a second was read as the window being away, so the slowest computers never got the lighter room.
  it("calls a room drawn at one or two frames a second slow", () => {
    expect(run(times(40, 700))).toBe(true);
    expect(run(times(40, 1500))).toBe(true);
  });

  it("is not moved by one long build, a busy moment or a gap", () => {
    expect(run([...times(30, 16.7), 220, ...times(10, 90), ...times(30, 16.7)])).toBe(false);
    expect(run([...times(30, 16.7), 60_000, ...times(30, 16.7)])).toBe(false);
  });

  it("adds up short movements, leaving out the first frames of each", () => {
    const watch = createFrameWatch();
    for (let i = 0; i < 40; i++) {
      watch.rest();
      expect(run([90, 90, 90], watch)).toBe(false);
    }
    const slow = Array.from({ length: 4 }, () => {
      watch.rest();
      return run(times(9, 90), watch);
    });
    expect(slow).toEqual([false, false, false, true]);
  });
});

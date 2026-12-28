import { describe, expect, it } from "vitest";

import { type Answer, edgeAt, layoutOf, nextQuestion, placeOf, type Question, rescaled } from "../screenPresses";

const SCREEN = { width: 1920, height: 1080 };
const [W, H] = [SCREEN.width, SCREEN.height];
const ROUND = 2 * (W + H);

interface Strip {
  /** Where its first LED's near side is, clockwise from the top left. */
  from: number;
  isCw: boolean;
  /** Px between two LEDs. */
  pitch: number;
  leds: number;
  /** A hole in the middle of the lower edge, in px. */
  stand?: number;
}

/** Where LED `led`, or a part of one, is. The tape goes on past the stand's hole. */
function lies({ from, isCw, pitch, stand = 0 }: Strip, led: number): number {
  const way = isCw ? 1 : -1;
  const middle = 1.5 * W + H;
  const along = (((way * (middle - from)) % ROUND) + ROUND) % ROUND;
  const on = led * pitch;
  return (((from + way * (stand > 0 && on > along - stand / 2 ? on + stand : on)) % ROUND) + ROUND) % ROUND;
}

/** Somebody who presses up to 6 px beside what is lit. */
function walk(strip: Strip, leds: number | null) {
  const answers: Answer[] = [];
  const answer = (question: Question): number | null => {
    const off = ((answers.length * 5) % 13) - 6;
    const near = (at: number) => (at + off + ROUND) % ROUND;
    if (question.ask === "led") return question.led < strip.leds ? near(lies(strip, question.led + 0.5)) : null;
    if (question.ask === "end") return near(lies(strip, Math.min(strip.leds, question.to)));
    if (!strip.stand) return null;
    return near(1.5 * W + H + (question.side === 0 ? -1 : 1) * (strip.stand / 2));
  };
  for (let question = nextQuestion(answers, leds, SCREEN); question; question = nextQuestion(answers, leds, SCREEN)) {
    answers.push({ question, at: answer(question) });
    if (answers.length > 12) throw new Error("it asks for ever");
  }
  const found = layoutOf(answers, leds, SCREEN)!;
  const { counts, bottomMissing, startAnchor, startLocalIndex, direction } = found.layout;
  return { presses: answers.length, counts: [counts.top, counts.right, counts.bottom, counts.left], bottomMissing, start: startLocalIndex ?? startAnchor, direction, leds: found.leds };
}

/** 32 along the width, 18 up the side. */
const PITCH = 60;
const BOTTOM_LEFT = 2 * W + H;

describe("a strip set up by pressing where its LEDs are", () => {
  it("all the way round from a corner, either way, whether its LEDs were counted or not", () => {
    const strip = { from: BOTTOM_LEFT, isCw: true, pitch: PITCH, leds: 100 };
    const all = { counts: [32, 18, 32, 18], bottomMissing: 0, leds: 100 };
    expect(walk(strip, 100)).toEqual({ ...all, presses: 4, start: "left-start", direction: "cw" });
    expect(walk(strip, null)).toMatchObject({ ...all, start: "left-start" });
    expect(walk({ ...strip, isCw: false }, 100)).toMatchObject({ ...all, start: "bottom-end", direction: "ccw" });
  });

  it("from the middle of a side", () => {
    const strip = { from: W / 2, isCw: true, pitch: PITCH, leds: 100 };
    expect(walk(strip, 100)).toMatchObject({ counts: [32, 18, 32, 18], start: 16, direction: "cw" });
    expect(walk({ ...strip, isCw: false }, 100)).toMatchObject({ counts: [32, 18, 32, 18], start: 15, direction: "ccw" });
  });

  it("with a stand: begun beside it, or crossed on the way, or at the end", () => {
    const stand = 6 * PITCH;
    const beside = { from: 1.5 * W + H + stand / 2, isCw: true, pitch: PITCH, leds: 94 };
    const held = { counts: [32, 18, 26, 18], bottomMissing: 6, leds: 94 };
    expect(walk(beside, 94)).toMatchObject({ ...held, start: "bottom-gap-left" });
    expect(walk(beside, null)).toMatchObject({ ...held, start: "bottom-gap-left" });
    const crossed = { from: W + H, isCw: true, pitch: PITCH, leds: 94, stand };
    expect(walk(crossed, 94)).toMatchObject({ ...held, start: "bottom-start" });
    const last = { from: BOTTOM_LEFT, isCw: true, pitch: PITCH, leds: 94, stand };
    expect(walk(last, 94)).toMatchObject({ ...held, start: "left-start" });
    expect(walk(last, null)).toMatchObject({ ...held, start: "left-start" });
  });

  it("round three sides, and with LEDs left over at the end", () => {
    const three = { from: BOTTOM_LEFT, isCw: true, pitch: PITCH, leds: 68 };
    expect(walk(three, 68)).toMatchObject({ counts: [32, 18, 0, 18], bottomMissing: 0, leds: 68 });
    expect(walk(three, null)).toMatchObject({ counts: [32, 18, 0, 18], leds: 68 });
    expect(walk({ ...three, leds: 130 }, 130)).toMatchObject({ counts: [32, 18, 32, 18], leds: 130 });
  });

  it("with LEDs twice as close", () => {
    const strip = { from: BOTTOM_LEFT, isCw: true, pitch: PITCH / 2, leds: 200 };
    expect(walk(strip, 200)).toMatchObject({ counts: [64, 36, 64, 36] });
    expect(walk(strip, null)).toMatchObject({ counts: [64, 36, 64, 36] });
  });
});

it("keeps what was pressed where it is as the window changes", () => {
  const led = (at: number, led: number): Answer => ({ question: { ask: "led", led }, at });
  const before = [led(BOTTOM_LEFT + 30, 0), led(W + H / 2, 50), led(W / 4, 90)];
  expect(rescaled(before, SCREEN, { width: 960, height: 1080 }).map(({ at }) => at)).toEqual([W + H + 30, W / 2 + H / 2, W / 8]);
});

it("reads a press as the nearest place on the edge", () => {
  for (const at of [10, W + 20, W + H + 30, 2 * W + H + 40]) expect(edgeAt(placeOf(at, SCREEN), SCREEN)).toBeCloseTo(at, 6);
  expect(edgeAt({ x: W / 2, y: 30 }, SCREEN)).toBe(W / 2);
});

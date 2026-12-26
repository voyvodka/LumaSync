import { describe, expect, it } from "vitest";

import type { LightArea } from "@/shared/contracts/lightAreas";

import { looksWith, reachTo, stepAfterKey, stepOf, stepTo } from "../lookStep";

const area = (x: number, y: number, now: Partial<LightArea["now"]> = {}): LightArea => {
  const own = { x, y, reach: 0.5, share: 0.3 };
  return { channelId: 1, own, now: { ...own, ...now }, byHand: Object.keys(now).length > 0 };
};

describe("the step of a lamp", () => {
  it("is none while the lamp looks by itself, and says a width only when one was set", () => {
    expect(stepOf([area(0.5, 0.5)])).toBeNull();
    expect(stepOf([area(0.5, 0.5, { x: 0.7, share: 0.8 })])).toEqual({ dx: 0.2, dy: 0 });
    expect(stepOf([area(0.5, 0.5, { reach: 0.2 })])).toEqual({ dx: 0, dy: 0, reach: 0.2 });
  });

  // The left part of a wide lamp comes to the edge first, and is drawn there.
  it("is read from the part that went furthest", () => {
    expect(stepOf([area(0.1, 0.5, { x: 0 }), area(0.6, 0.5, { x: 0.3 })])).toEqual({ dx: -0.3, dy: 0 });
  });

  it("moves every part alike, wholly by hand, and holds each to the picture", () => {
    const looks = looksWith([area(0.1, 0.5), area(0.6, 0.5)], { dx: -0.3, dy: 0.1 }, 0.8);
    expect(looks[0]).toEqual({ x: 0, y: 0.6, reach: 0.5, share: 0.8 });
    expect(looks[1]).toEqual({ x: expect.closeTo(0.3), y: 0.6, reach: 0.5, share: 0.8 });
    expect(looksWith([area(0.1, 0.5)], null, 0.8)[0]).toEqual({ x: 0.1, y: 0.5, reach: 0.5, share: 0.3 });
  });

  it("brings the lamp's middle to a place and never past the picture, its width kept", () => {
    expect(stepTo([area(0.2, 0.5), area(0.4, 0.5)], { dx: 0, dy: 0, reach: 0.2 }, { x: 1.4, y: 0.25 })).toEqual({ dx: 0.7, dy: -0.25, reach: 0.2 });
    expect(reachTo(null, 3)).toEqual({ dx: 0, dy: 0, reach: 1 });
    expect(reachTo({ dx: 0.1, dy: 0 }, 0)).toEqual({ dx: 0.1, dy: 0, reach: 0.1 });
  });

  it.each([
    [{ key: "ArrowUp", shiftKey: false }, { dx: 0, dy: -0.01 }],
    [{ key: "ArrowRight", shiftKey: true }, { dx: 0.05, dy: 0 }],
    [{ key: "+", shiftKey: true }, { dx: 0, dy: 0, reach: 0.55 }],
    [{ key: "-", shiftKey: false }, { dx: 0, dy: 0, reach: 0.4545 }],
    [{ key: "Tab", shiftKey: false }, null],
  ])("takes %o", (key, step) => {
    expect(stepAfterKey(key, [area(0.5, 0.5)], null)).toEqual(step);
  });
});

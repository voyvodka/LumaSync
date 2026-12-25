import { describe, expect, it } from "vitest";

import { cutsOf, shiftInside, stepInside } from "../insideWalls";
import { buildFootprint } from "../roomFootprint";

const dims = { widthMeters: 5, depthMeters: 4, heightMeters: 2.5 };
const rect = [{ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
const ell = buildFootprint({ kind: "L", corner: "topRight", width: 2, depth: 2 }, dims)!;
/** Two steps cut from the same corner. */
const stairs = [{ x: 0, y: 0 }, { x: 2, y: 0 }, { x: 2, y: 1 }, { x: 3, y: 1 }, { x: 3, y: 2 }, { x: 5, y: 2 }, { x: 5, y: 4 }, { x: 0, y: 4 }];
const at = (x: number, y: number, w = 0, h = 0) => ({ x0: x, x1: x + w, y0: y, y1: y + h });

describe("cutsOf", () => {
  it("is nothing for a rectangle, and the corner cut from an L", () => {
    expect(cutsOf(rect)).toEqual([]);
    expect(cutsOf(ell)).toEqual([{ x0: 3, x1: 5, y0: 0, y1: 2 }]);
  });
});

describe("stepInside", () => {
  // A lamp has no width: it could have come to rest on the line two parts of the cut share.
  it("lets nothing stop inside a cut of more parts than one", () => {
    const by = stepInside({ x: 3, y: 0 }, [at(1, 0.5)], stairs);
    expect(by).toEqual({ x: 1, y: 0 });
    expect(stepInside({ x: 0, y: -2 }, [at(4, 2.5)], stairs)).toEqual({ x: 0, y: -0.5 });
  });

  it("stops a lamp short of the outer wall of the cut, where there is no floor beside it", () => {
    expect(stepInside({ x: 2.5, y: 0 }, [at(2.5, 1)], ell)).toEqual({ x: 0.5, y: 0 });
    expect(stepInside({ x: 0, y: -2.5 }, [at(4, 2.5)], ell)).toEqual({ x: 0, y: -0.5 });
  });

  it("gives every step in a rectangle, whose own walls are not asked here", () => {
    expect(stepInside({ x: 9, y: 0 }, [at(1, 1, 1, 1)], rect)).toEqual({ x: 9, y: 0 });
  });
});

describe("shiftInside", () => {
  it("is the shortest way in, past an outer wall and out of the cut", () => {
    expect(shiftInside(at(-0.3, 1, 1, 0.1), ell)).toEqual({ x: 0.3, y: 0 });
    expect(shiftInside(at(2.2, 1, 1, 0.1), ell)).toEqual({ x: -0.2, y: 0 });
    expect(shiftInside(at(3.5, 1.8, 1, 0.1), ell)).toEqual({ x: 0, y: 0.2 });
    expect(shiftInside(at(1, 1, 1, 1), ell)).toEqual({ x: 0, y: 0 });
  });

  it("says when the room has no place for it", () => {
    expect(shiftInside(at(0, 0, 6, 1), rect)).toBeNull();
  });
});

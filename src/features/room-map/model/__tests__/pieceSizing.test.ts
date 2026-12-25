import { describe, expect, it } from "vitest";

import { sizedTo } from "../pieceSizing";

describe("sizedTo", () => {
  // To the centimetre the place moved too, and the side that was to stay went up to half of one into its wall.
  it("rounds the size to the centimetre and leaves the place to the millimetre", () => {
    expect(sizedTo({ x: 1.2344, y: 0.5676, w: 1.004, h: 0.6049, r: 0 })).toEqual({ x: 1.234, y: 0.568, width: 1, height: 0.6 });
  });
});

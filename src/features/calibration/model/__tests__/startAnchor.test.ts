import { describe, expect, it } from "vitest";

import { anchorForLed, ledOfAnchor } from "../startAnchor";

const counts = { top: 9, right: 5, bottom: 8, left: 5 };

describe("anchorForLed", () => {
  it("round-trips through ledOfAnchor", () => {
    for (let k = 0; k < counts.bottom; k += 1) {
      const saved = anchorForLed(counts, 2, { edge: "bottom", k });
      expect(ledOfAnchor({ counts, bottomMissing: 2, ...saved })).toEqual({ edge: "bottom", k });
    }
  });
});

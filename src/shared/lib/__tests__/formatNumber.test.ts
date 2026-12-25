import { describe, expect, it } from "vitest";

import { formatNumber } from "../formatNumber";
import { roundTo } from "../math";

describe("formatNumber", () => {
  it.each([
    ["en", "2.20"],
    ["tr", "2,20"],
    ["de", "2,20"],
  ])("writes %s's own decimal mark", (language, text) => {
    expect(formatNumber(2.2, 2, { language })).toBe(text);
  });

  it("keeps its places unless told how few will do", () => {
    expect(formatNumber(4, 1, { language: "tr" })).toBe("4,0");
    expect(formatNumber(4, 1, { language: "tr", least: 0 })).toBe("4");
  });

  it("puts no mark between thousands", () => {
    expect(formatNumber(1023, 0, { language: "tr" })).toBe("1023");
  });

  it("rounds as a field saves, so showing a number never changes it", () => {
    for (const value of [1.005, 2.675, 0.145, 2.0999999046325684]) {
      expect(Number(formatNumber(value, 2, { language: "en" }))).toBe(roundTo(value, 2));
    }
  });
});

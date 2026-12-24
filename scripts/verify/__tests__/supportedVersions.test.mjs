// @vitest-environment node
import { describe, expect, it } from "vitest";

import { currentRow, rangeCovers } from "../lib/supportedVersions.mjs";

describe("the supported version named in SECURITY.md", () => {
  it("reads the row that names an exact release", () => {
    const policy = "| Version | Supported |\n| --- | --- |\n| 1.5.x (current: 1.5.5-rc.6) | Yes |\n| 1.4.x | No |\n";
    expect(currentRow(policy)).toEqual({ range: "1.5.x", version: "1.5.5-rc.6" });
    expect(currentRow("| 1.4.x | No |")).toBeNull();
  });

  // The bump to 2.0.0 left the range behind and passed: the policy would have listed 1.5.x only.
  it("wants the range beside it to hold that release", () => {
    expect(rangeCovers("1.5.x", "1.5.5-rc.6")).toBe(true);
    expect(rangeCovers("2.x", "2.0.0")).toBe(true);
    expect(rangeCovers("2.0.0", "2.0.0-rc.1")).toBe(true);
    expect(rangeCovers("1.5.x", "2.0.0")).toBe(false);
    expect(rangeCovers("1.5.x", "1.50.0")).toBe(false);
    expect(rangeCovers("2", "2.0.0")).toBe(false);
  });
});

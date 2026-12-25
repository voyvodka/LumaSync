import { describe, expect, it } from "vitest";

import { lowerFirst } from "../lowerFirst";

describe("lowerFirst", () => {
  it("lowers by the language's own rules, and only the first letter", () => {
    expect(lowerFirst("Ilık", "tr")).toBe("ılık");
    expect(lowerFirst("Ready", "en")).toBe("ready");
    expect(lowerFirst("Kein Bereich", "de")).toBe("kein Bereich");
    expect(lowerFirst("")).toBe("");
  });
});

import { describe, expect, it } from "vitest";

import { DEFAULT_COLOR_CORRECTION } from "../device";
import { normalizeColorCorrection, resolveColorCorrection } from "../mode";
import fixture from "./fixtures/colorCorrection.parity.json";

describe("the colour correction as stored", () => {
  // The same file is read by `a_saved_correction_reads_as_the_frontend_reads_it` in shell_state.rs.
  it.each(fixture.cases)("resolves as Rust reads it: $name", ({ stored, resolved }) => {
    expect(resolveColorCorrection(stored)).toEqual(resolved);
  });

  it("fills an absent correction with the defaults Rust has", () => {
    expect(resolveColorCorrection(undefined)).toEqual(fixture.defaults);
    expect(resolveColorCorrection(DEFAULT_COLOR_CORRECTION)).toEqual(fixture.defaults);
  });

  // The default of an absent field may change; one written down here would never follow it.
  it("does not fill in the two optional fields on the way to the wire or the file", () => {
    expect(Object.keys(DEFAULT_COLOR_CORRECTION)).not.toContain("darkThreshold");
    expect(normalizeColorCorrection({ ...DEFAULT_COLOR_CORRECTION, tint: null, darkThreshold: "4" })).toEqual(DEFAULT_COLOR_CORRECTION);
    expect(normalizeColorCorrection({ ...DEFAULT_COLOR_CORRECTION, tint: 5, darkThreshold: 0 })).toEqual({
      ...DEFAULT_COLOR_CORRECTION,
      tint: 1,
      darkThreshold: 0,
    });
  });
});

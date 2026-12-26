import { describe, expect, it } from "vitest";

import type { StripTape } from "@/shared/contracts/strips";

import { readTape, saidLeds, spareLeds, tapeMetres } from "../stripTape";

describe("a strip's tape", () => {
  it("says the longer of what is lit and what it has, and what is left over", () => {
    expect([saidLeds(104, { leds: 180 }), spareLeds(104, { leds: 180 })]).toEqual([180, 76]);
    expect([saidLeds(104, {}), spareLeds(104, {})]).toEqual([104, 0]);
    // A build that does not know it gave the strip a longer layout.
    expect([saidLeds(200, { leds: 180 }), spareLeds(200, { leds: 180 })]).toEqual([200, 0]);
  });

  it("has metres only with a density", () => {
    expect(tapeMetres(180, 60)).toBe(3);
    expect(tapeMetres(180, undefined)).toBeUndefined();
  });

  it("drops a field out of its range, alone", () => {
    const stored = (tape: object) => readTape(tape as StripTape);
    expect(stored({ leds: 180, ledsPerMeter: 60, laps: 2, later: 1 })).toEqual({ leds: 180, ledsPerMeter: 60, laps: 2 });
    expect(stored({ leds: 4097, ledsPerMeter: 60 })).toEqual({ ledsPerMeter: 60 });
    expect(stored({ leds: 180, ledsPerMeter: 0.5, laps: 3 })).toEqual({ leds: 180 });
    expect([readTape(null), readTape(undefined)]).toEqual([{}, {}]);
  });
});

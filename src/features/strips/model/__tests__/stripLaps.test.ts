import { describe, expect, it } from "vitest";

import { buildLedSequence } from "@/features/calibration/model/indexMapping";
import type { LedCalibrationConfig } from "@/shared/contracts/calibration";

import { litLeds, secondLap, zigzagOf, zigzagPlace } from "../stripLaps";
import { readTape } from "../stripTape";
import fixture from "./stripLaps.parity.json";

interface Case {
  name: string;
  layout: LedCalibrationConfig;
  tape: object;
  lit: number;
  round?: [string, number, number][];
  places?: [number, number, number][];
}

/** Rust reads the same file (`led_laps.rs`): what is drawn has its LEDs in the order they are lit in. */
describe("how a strip is laid", () => {
  it.each(fixture as unknown as Case[])("$name", ({ layout, tape: saved, lit, round, places }) => {
    const tape = readTape(saved);
    expect(litLeds(layout, tape)).toBe(lit);
    const zigzag = zigzagOf(layout, tape);
    for (const [at, x, y] of places ?? []) {
      const place = zigzagPlace(zigzag!, at);
      expect([at, Math.round(place.x * 1000), Math.round(place.y * 1000)]).toEqual([at, x, y]);
    }
    if (!round) return;
    const second = secondLap(layout, tape);
    const laps = [buildLedSequence(layout), second ? buildLedSequence(second.layout).slice(0, second.leds) : []];
    const runs = laps.flatMap((lap) => {
      const own: [string, number, number][] = [];
      for (const { segment, localIndex } of lap) {
        const run = own[own.length - 1];
        if (run?.[0] === segment && Math.abs(run[2] - localIndex) === 1) run[2] = localIndex;
        else own.push([segment, localIndex, localIndex]);
      }
      return own;
    });
    expect(runs).toEqual(round);
  });
});

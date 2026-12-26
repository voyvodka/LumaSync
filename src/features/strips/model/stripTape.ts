import { LED_CALIBRATION_MAX_TOTAL_LEDS } from "@/shared/contracts/calibration";
import type { StripTape } from "@/shared/contracts/strips";

/** The ranges `StripTape` gives, which Rust holds it to. */
export const MAX_TAPE_LEDS = LED_CALIBRATION_MAX_TOTAL_LEDS;
export const MAX_TAPE_DENSITY = 300;
export const MIN_ROWS = 2;
export const MAX_ROWS = 40;

const whole = (value: unknown, max: number): value is number => typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= max;

/** A saved tape as it is read: a field out of its range is none, alone. */
export function readTape(stored: StripTape | null | undefined): StripTape {
  return {
    ...(whole(stored?.leds, MAX_TAPE_LEDS) && { leds: stored.leds }),
    ...(whole(stored?.ledsPerMeter, MAX_TAPE_DENSITY) && { ledsPerMeter: stored.ledsPerMeter }),
    ...(stored?.laps === 2 && { laps: 2 as const }),
    ...(whole(stored?.rows, MAX_ROWS) && stored.rows >= MIN_ROWS && { rows: stored.rows }),
  };
}

/** The LEDs that are said to be on the strip: what its layout lights, or more where its tape says so. Every
 *  sentence and every length goes by this one. */
export const saidLeds = (lit: number, tape: StripTape): number => Math.max(lit, tape.leds ?? 0);

/** What is left over past the layout, and dark. */
export const spareLeds = (lit: number, tape: StripTape): number => saidLeds(lit, tape) - lit;

/** Metres are said only with a density: none is guessed. */
export const tapeMetres = (leds: number, ledsPerMeter: number | undefined): number | undefined => (ledsPerMeter === undefined ? undefined : leds / ledsPerMeter);

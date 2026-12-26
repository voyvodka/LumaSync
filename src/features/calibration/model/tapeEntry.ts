import { MAX_TAPE_DENSITY } from "@/features/strips/model/stripTape";
import { formatNumber } from "@/shared/lib/formatNumber";
import { parseDecimal } from "@/shared/lib/parseDecimal";

/** The densities strips are sold at. */
export const DENSITIES = [30, 60, 96, 144] as const;

/** A strip's length as it is being typed: in LEDs or in metres, whichever the person has at hand. */
export interface TapeEntry {
  leds: string;
  metres: string;
  density: number | undefined;
  /** Which of the two was typed last: a density picked after it works out the other one. */
  by: "leds" | "metres";
}

export const metresText = (metres: number): string => formatNumber(metres, 2, { least: 1 });

const digits = (text: string, most: number) => text.replace(/[^0-9]/g, "").slice(0, most);

export function entryLeds({ leds }: TapeEntry): number | null {
  const typed = Number.parseInt(leds, 10);
  return Number.isFinite(typed) ? typed : null;
}

const metresOf = (entry: TapeEntry): string => {
  const leds = entryLeds(entry);
  return leds === null || entry.density === undefined ? "" : metresText(leds / entry.density);
};

const ledsOf = ({ leds, metres, density }: TapeEntry): string => {
  const typed = parseDecimal(metres);
  // Without a density metres say nothing of the LEDs, and a count that is there is still right.
  if (density === undefined) return leds;
  return typed === null || typed <= 0 ? "" : digits(String(Math.round(typed * density)), 5);
};

export function entryOf(leds: number | null, density: number | undefined): TapeEntry {
  const entry: TapeEntry = { leds: leds === null ? "" : String(leds), metres: "", density, by: "leds" };
  return { ...entry, metres: metresOf(entry) };
}

export function typeLeds(entry: TapeEntry, text: string): TapeEntry {
  const next: TapeEntry = { ...entry, leds: digits(text, 4), by: "leds" };
  return { ...next, metres: metresOf(next) };
}

export function typeMetres(entry: TapeEntry, text: string): TapeEntry {
  const next: TapeEntry = { ...entry, metres: text.replace(/[^0-9.,]/g, "").slice(0, 6), by: "metres" };
  return { ...next, leds: ledsOf(next) };
}

export function pickDensity(entry: TapeEntry, density: number): TapeEntry {
  const next: TapeEntry = { ...entry, density: Math.min(Math.max(Math.round(density), 1), MAX_TAPE_DENSITY) };
  return next.by === "metres" ? { ...next, leds: ledsOf(next) } : { ...next, metres: metresOf(next) };
}

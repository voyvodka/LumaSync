import i18next from "i18next";

import { roundTo } from "./math";

const formats = new Map<string, Intl.NumberFormat>();

interface FormatNumberOptions {
  /** The fewest places to show; as many as `places` when left out, so numbers in a row line up. */
  least?: number;
  /** The interface's when left out. */
  language?: string;
}

/**
 * A number as it is shown, with the decimal mark of the interface's language rather than the
 * system's. No thousands mark: a point there would read as the decimal one of the other language.
 */
export function formatNumber(value: number, places: number, { least = places, language = i18next.language ?? "en" }: FormatNumberOptions = {}): string {
  const key = `${language}:${least}:${places}`;
  let format = formats.get(key);
  if (!format) {
    format = new Intl.NumberFormat(language, { minimumFractionDigits: least, maximumFractionDigits: places, useGrouping: false });
    formats.set(key, format);
  }
  // Rounded as a field saves it: Intl alone takes 1.005 up, and leaving the field would save a change nobody typed.
  return format.format(roundTo(value, places));
}

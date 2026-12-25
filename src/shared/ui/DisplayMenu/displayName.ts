import type { TFunction } from "i18next";

import type { DisplayInfo } from "@/shared/contracts/display";

const leftToRight = (a: DisplayInfo, b: DisplayInfo) => a.x - b.x || a.y - b.y;

/**
 * A display's name as a person would say it: the monitor's own, numbered left to right where two
 * share one, or the laptop's panel. A monitor with no name is the main display, or "Display N" for
 * the others, numbered from 2 as the main one is 1.
 */
export function displayName(display: DisplayInfo, displays: readonly DisplayInfo[], t: TFunction): string {
  if (display.builtIn) return t("calibration:setup.displayBuiltIn");
  const label = display.label.trim();
  if (label) {
    const alike = displays.filter((d) => !d.builtIn && d.label.trim() === label).sort(leftToRight);
    return alike.length < 2 ? label : `${label} ${alike.findIndex((d) => d.id === display.id) + 1}`;
  }
  if (display.isPrimary) return t("calibration:setup.displayMain");
  const others = displays.filter((d) => !d.isPrimary).sort(leftToRight);
  return t("calibration:setup.displayN", { n: others.findIndex((d) => d.id === display.id) + 2 });
}

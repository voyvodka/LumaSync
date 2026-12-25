import type { TranslationKey } from "@/features/i18n/catalogue";
import type { PreviewLight, PreviewLights } from "@/shared/contracts/preview";

type Words = Partial<Record<PreviewLight, TranslationKey>>;

const STRIP_TROUBLE: Words = {
  notConnected: "preview:lights.strip.notConnected",
  noLeds: "preview:lights.strip.noLeds",
  leftOut: "preview:lights.strip.leftOut",
};
const HUE_TROUBLE: Words = {
  notConnected: "preview:lights.hue.notConnected",
  leftOut: "preview:lights.hue.leftOut",
};

/** What the bar says about the lights. */
export interface LightsLine {
  tone: "trouble" | "quiet";
  /** Said after one another; the small bar has room for the first. */
  words: TranslationKey[];
}

/**
 * A light that should be lit and gets nothing, with the other one if that is; or that they are off.
 * `null` when all is well, which is the usual case.
 */
export function lightsLine({ strip, hue }: PreviewLights): LightsLine | null {
  const trouble = [STRIP_TROUBLE[strip], HUE_TROUBLE[hue]].filter((word) => word !== undefined);
  if (trouble.length > 0) {
    if (strip === "lit") trouble.push("preview:lights.strip.lit");
    if (hue === "lit") trouble.push("preview:lights.hue.lit");
    return { tone: "trouble", words: trouble };
  }
  return strip === "lit" || hue === "lit" ? null : { tone: "quiet", words: ["preview:lights.off"] };
}

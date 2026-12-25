import type { TFunction } from "i18next";

import { COLOUR_NAME_KEYS } from "@/features/scenes/model/colourName";
import { EFFECT_IDS } from "@/shared/contracts/effects";
import { COLOUR_NAMES } from "@/shared/contracts/scenes";
import type { TrayTexts } from "@/shared/contracts/shell";

/** Every key with its word. */
function wordsFor<K extends string>(keys: readonly K[], word: (key: K) => string): Record<K, string> {
  return Object.fromEntries(keys.map((key) => [key, word(key)])) as Record<K, string>;
}

/** The menu's words in the language that is on. What Rust fills in stays as `{{…}}`. */
export function trayTexts(t: TFunction): TrayTexts {
  const unfilled = { skipInterpolation: true } as const;
  return {
    openSettings: t("tray:openSettings"),
    statusOff: t("tray:status.off"),
    statusPicture: t("tray:status.picture"),
    statusLights: t("tray:status.runningLights", unfilled),
    turnOff: t("tray:turnOff"),
    turnOn: t("tray:turnOn"),
    ambilight: t("tray:ambilight"),
    solidColor: t("tray:solidColor"),
    effect: t("tray:effect"),
    named: t("tray:named", unfilled),
    scenes: t("tray:scenes"),
    brightness: t("tray:brightness", unfilled),
    percent: t("tray:percent", unfilled),
    showLedPreview: t("preview:tray.show"),
    closeOverlays: t("tray:closeOverlays"),
    quit: t("tray:quit"),
    tooltip: t("tray:tooltip", unfilled),
    tooltipOff: t("tray:tooltipOff"),
    tooltipPicture: t("tray:tooltipPicture"),
    white: t("lights:scenes.whiteName", unfilled),
    colours: wordsFor(COLOUR_NAMES, (name) => t(COLOUR_NAME_KEYS[name])),
    effects: wordsFor(Object.values(EFFECT_IDS), (id) => t(`lights:effect.names.${id}`)),
  };
}

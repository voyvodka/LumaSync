import type { TFunction } from "i18next";

import { COLOUR_NAME_KEYS } from "@/features/scenes/model/colourName";
import { EFFECT_IDS } from "@/shared/contracts/effects";
import { COLOUR_NAMES } from "@/shared/contracts/scenes";
import { TRAY_LIGHT_WORDS, type TrayTexts } from "@/shared/contracts/shell";

/** Every key with its word. */
function wordsFor<K extends string>(keys: readonly K[], word: (key: K) => string): Record<K, string> {
  return Object.fromEntries(keys.map((key) => [key, word(key)])) as Record<K, string>;
}

/** The menu's words in the language that is on. What Rust fills in stays as `{{…}}`. */
export function trayTexts(t: TFunction): TrayTexts {
  const unfilled = { skipInterpolation: true } as const;
  return {
    openSettings: t("tray:openSettings"),
    openUpdate: t("tray:openUpdate"),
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
    tooltipForApp: t("tray:tooltipForApp", unfilled),
    tooltipOff: t("tray:tooltipOff"),
    tooltipPicture: t("tray:tooltipPicture"),
    tooltipTrouble: t("tray:tooltipTrouble", unfilled),
    troubleLine: t("tray:trouble.line", unfilled),
    lightTrouble: t("tray:trouble.light", unfilled),
    ledsNeeded: t("tray:trouble.leds"),
    captureStopped: t("tray:trouble.capture"),
    severalTroubles: t("tray:trouble.several", unfilled),
    screenAwaited: t("tray:trouble.screen"),
    noLight: t("tray:trouble.noLight"),
    toDevice: t("tray:trouble.to.device"),
    toLights: t("tray:trouble.to.lights"),
    toSetup: t("tray:trouble.to.setup"),
    chooseScreen: t("tray:trouble.to.screen"),
    addLight: t("tray:trouble.to.addLight"),
    darkTitle: t("tray:dark.title"),
    darkBody: t("tray:dark.body", unfilled),
    strip: t("lights:light.strip"),
    wled: t("lights:light.wled"),
    hue: t("lights:light.hue"),
    lightWords: wordsFor(TRAY_LIGHT_WORDS, (word) => t(`tray:trouble.words.${word}`)),
    white: t("lights:scenes.whiteName", unfilled),
    colours: wordsFor(COLOUR_NAMES, (name) => t(COLOUR_NAME_KEYS[name])),
    effects: wordsFor(Object.values(EFFECT_IDS), (id) => t(`lights:effect.names.${id}`)),
  };
}

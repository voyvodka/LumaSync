import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enCommon from "@/locales/en/common";

const common: AddedCatalogue<typeof enCommon> = {
  percent: "{{value}} %",
  hintFor: "Info zu {{label}}",
  opensInBrowser: "öffnet im Browser",
  // As the keyboard of the language prints them.
  keys: {
    ctrl: "Strg",
    shift: "Umschalt",
  },
  mode: {
    title: "Modus der Lichter",
    options: {
      off: "Aus",
      ambilight: "Ambilight",
      solid: "Farbe",
      effect: "Effekt",
    },
    solidColor: "Feste Farbe",
    brightness: "Helligkeit",
  },
  callout: {
    tone: {
      error: "Fehler",
      warning: "Warnung",
      info: "Hinweis",
      ok: "Fertig",
    },
  },
  ui: {
    colorPicker: {
      rootAriaLabel: "Farbauswahl",
      hueLabel: "Farbton",
      svLabel: "Sättigung und Helligkeit",
      hexLabel: "Hex",
      hexPlaceholder: "RRGGBB",
      recentColors: "Zuletzt",
      recentItemAriaLabel: "{{hex}} verwenden",
    },
  },
  hotplug: {
    targetLabel: {
      usb: "USB",
      hue: "Hue",
    },
    // The `usb` target when a WLED panel is what drives it.
    wledLabel: "WLED",
  },
};

export default common;

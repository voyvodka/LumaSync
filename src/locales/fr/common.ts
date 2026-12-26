import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enCommon from "@/locales/en/common";

const common: AddedCatalogue<typeof enCommon> = {
  percent: "{{value}} %",
  hintFor: "À propos : {{label}}",
  opensInBrowser: "s’ouvre dans votre navigateur",
  // As the keyboard of the language prints them.
  keys: {
    ctrl: "Ctrl",
    shift: "Maj",
  },
  mode: {
    title: "Mode des lumières",
    options: {
      off: "Éteint",
      ambilight: "Ambilight",
      solid: "Fixe",
      effect: "Effet",
    },
    solidColor: "Couleur fixe",
    brightness: "Luminosité",
  },
  callout: {
    tone: {
      error: "Erreur",
      warning: "Avertissement",
      info: "Note",
      ok: "Terminé",
    },
  },
  ui: {
    colorPicker: {
      rootAriaLabel: "Sélecteur de couleur",
      hueLabel: "Teinte",
      svLabel: "Saturation et luminosité",
      hexLabel: "Hex",
      hexPlaceholder: "RRGGBB",
      recentColors: "Récentes",
      recentItemAriaLabel: "Utiliser {{hex}}",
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

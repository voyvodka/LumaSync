import type { Catalogue } from "@/features/i18n/catalogue";
import type enCommon from "@/locales/en/common";

const common: Catalogue<typeof enCommon> = {
  percent: "%{{value}}",
  hintFor: "Bilgi: {{label}}",
  opensInBrowser: "tarayıcında açılır",
  // As the keyboard of the language prints them.
  keys: {
    ctrl: "Ctrl",
    shift: "Shift",
  },
  mode: {
    title: "Işıkların modu",
    options: {
      off: "Kapalı",
      ambilight: "Ambilight",
      solid: "Sabit",
      effect: "Efekt",
    },
    solidColor: "Sabit renk",
    brightness: "Parlaklık",
  },
  callout: {
    tone: {
      error: "Hata",
      warning: "Uyarı",
      info: "Bilgi",
      ok: "Tamam",
    },
  },
  ui: {
    colorPicker: {
      rootAriaLabel: "Renk seçici",
      hueLabel: "Renk tonu",
      svLabel: "Doygunluk ve parlaklık",
      hexLabel: "Hex",
      hexPlaceholder: "RRGGBB",
      recentColors: "Son kullanılanlar",
      recentItemAriaLabel: "{{hex}} rengini kullan",
    },
  },
  hotplug: {
    targetLabel: {
      usb: "USB",
      hue: "Hue",
    },
    wledLabel: "WLED",
  },
};

export default common;

export default {
  percent: "{{value}}%",
  hintFor: "About {{label}}",
  opensInBrowser: "opens in your browser",
  // As the keyboard of the language prints them.
  keys: {
    ctrl: "Ctrl",
    shift: "Shift",
  },
  mode: {
    title: "Mode of the lights",
    options: {
      off: "Off",
      ambilight: "Ambilight",
      solid: "Solid",
      effect: "Effect",
    },
    solidColor: "Solid colour",
    brightness: "Brightness",
  },
  callout: {
    tone: {
      error: "Error",
      warning: "Warning",
      info: "Note",
      ok: "Done",
    },
  },
  ui: {
    colorPicker: {
      rootAriaLabel: "Colour picker",
      hueLabel: "Hue",
      svLabel: "Saturation and brightness",
      hexLabel: "Hex",
      hexPlaceholder: "RRGGBB",
      recentColors: "Recent",
      recentItemAriaLabel: "Use {{hex}}",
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

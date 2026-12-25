export default {
  openSettings: "Open LumaSync",
  turnOff: "Turn Lights Off",
  turnOn: "Turn Lights On",
  ambilight: "Ambilight",
  solidColor: "Solid Colour",
  effect: "Effect",
  /** A mode and what it brings back: "Solid Colour (Orange)". */
  named: "{{mode}} ({{name}})",
  scenes: "Scenes",
  brightness: "Brightness ({{percent}}%)",
  percent: "{{percent}}%",
  closeOverlays: "Close Stuck Windows",
  quit: "Quit LumaSync",
  tooltip: "LumaSync · {{mode}}, {{percent}}%",
  tooltipOff: "LumaSync · Lights off",
  tooltipPicture: "LumaSync · Test picture",
  /** The OS notification's title when a tray choice fell short. */
  outcome: {
    notStarted: "{{mode}} didn't start",
    partial: "{{mode}} started without a light",
    notOff: "The lights didn't all turn off",
  },
  status: {
    off: "○ Lights off",
    picture: "● Test picture",
    running: "● {{mode}} · {{outputs}}",
    runningNoOutputs: "● {{mode}}",
    /** With several lights switched on, in place of their names. */
    runningLights: "● {{mode}} · {{lit}} of {{total}} lights",
    /** An app's light runs, and what is changed under it is that run's alone. */
    forApp: "● {{mode}} · {{outputs}} · for the open app",
    forAppNoOutputs: "● {{mode}} · for the open app",
  },
  hint: {
    title: "LumaSync is still running",
    /** By `CloseToTray.to`. */
    body: {
      taskbar: "Its icon is at the end of the taskbar, maybe behind the ^ arrow. Click it to bring the window back.",
      menuBar: "Its icon is in the menu bar. Click it and choose Open LumaSync to bring the window back.",
      panel: "Its icon is in the panel. Choose Open LumaSync in its menu to bring the window back.",
      minimized: "This desktop has no tray, so the window was minimised. Starting LumaSync again also brings it back.",
    },
  },
};

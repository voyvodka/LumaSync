export default {
  openSettings: "Open LumaSync",
  openUpdate: "Open LumaSync (Update Available)",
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
  /** An app's light runs, and what is changed under it is that run's alone. */
  tooltipForApp: "LumaSync · {{mode}}, {{percent}}% · for the open app",
  tooltipOff: "LumaSync · Lights off",
  tooltipPicture: "LumaSync · Set on screen",
  tooltipTrouble: "LumaSync · {{what}}",
  /** The OS notification once every light went out by itself, with the window hidden. */
  dark: {
    title: "The lights went out",
    body: "{{what}}. Open the menu of LumaSync's icon to fix it.",
  },
  /** The OS notification's title when a tray choice fell short. */
  outcome: {
    notStarted: "{{mode}} didn't start",
    partial: "{{mode}} started without a light",
    notOff: "The lights didn't all turn off",
  },
  /** What is wrong, as the menu's second line: "Hue: not connected · Go to Device". */
  trouble: {
    line: "{{what}} · {{way}}",
    light: "{{name}}: {{word}}",
    leds: "LED setup needed",
    capture: "Screen capture stopped",
    several: "{{count}} problems",
    screen: "Waiting for the screen",
    noLight: "No light connected",
    /** The window's word for it (`lights:state`), inside a line. */
    words: {
      notConnected: "not connected",
      openFailed: "could not open",
      repair: "re-pair",
      noLights: "no lights",
      usedElsewhere: "used elsewhere",
      needsUpdate: "needs an update",
      stopped: "stopped",
      streamStopped: "stream stopped",
    },
    to: {
      device: "Go to Device",
      lights: "Go to Lights",
      setup: "Go to Setup",
      screen: "Choose Screen",
      addLight: "Add a Light",
    },
  },
  hint: {
    title: "LumaSync is still running",
    /** By `CloseToTray.to`. */
    body: {
      taskbar: "Its icon is at the end of the taskbar, maybe behind the ^ arrow. Click it to open LumaSync.",
      menuBar: "Its icon is in the menu bar. Click it and choose Open LumaSync to bring the window back.",
      panel: "Its icon is in the panel. Choose Open LumaSync in its menu to bring the window back.",
      minimized: "This desktop has no tray, so the window was minimised. Starting LumaSync again also brings it back.",
    },
  },
};

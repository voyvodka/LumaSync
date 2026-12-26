import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enTray from "@/locales/en/tray";

const tray: AddedCatalogue<typeof enTray> = {
  openSettings: "LumaSync öffnen",
  openUpdate: "LumaSync öffnen (Update verfügbar)",
  turnOff: "Lichter ausschalten",
  turnOn: "Lichter einschalten",
  ambilight: "Ambilight",
  solidColor: "Feste Farbe",
  effect: "Effekt",
  /** A mode and what it brings back: "Solid Colour (Orange)". */
  named: "{{mode}} ({{name}})",
  scenes: "Szenen",
  brightness: "Helligkeit ({{percent}} %)",
  percent: "{{percent}} %",
  closeOverlays: "Hängende Fenster schließen",
  quit: "LumaSync beenden",
  tooltip: "LumaSync · {{mode}}, {{percent}} %",
  /** An app's light runs, and what is changed under it is that run's alone. */
  tooltipForApp: "LumaSync · {{mode}}, {{percent}} % · für die offene App",
  tooltipOff: "LumaSync · Lichter aus",
  tooltipPicture: "LumaSync · Wird am Bildschirm eingestellt",
  tooltipTrouble: "LumaSync · {{what}}",
  /** The OS notification once every light went out by itself, with the window hidden. */
  dark: {
    title: "Die Lichter sind ausgegangen",
    body: "{{what}}. Zum Beheben das Menü des LumaSync-Symbols öffnen.",
  },
  /** The OS notification's title when a tray choice fell short. */
  outcome: {
    notStarted: "{{mode}} wurde nicht gestartet",
    partial: "{{mode}} läuft, aber nicht auf allen Lichtern",
    notOff: "Nicht alle Lichter sind ausgegangen",
  },
  /** What is wrong, as the menu's second line: "Hue: not connected · Go to Device". */
  trouble: {
    line: "{{what}} · {{way}}",
    light: "{{name}}: {{word}}",
    leds: "LED-Einrichtung nötig",
    capture: "Bildschirmaufnahme gestoppt",
    several: "{{count}} Probleme",
    screen: "Wartet auf den Bildschirm",
    noLight: "Kein Licht verbunden",
    /** The window's word for it (`lights:state`), inside a line. */
    words: {
      notConnected: "nicht verbunden",
      openFailed: "nicht zu öffnen",
      repair: "neu koppeln",
      noLights: "keine Lampen",
      usedElsewhere: "anderswo genutzt",
      needsUpdate: "braucht ein Update",
      stopped: "gestoppt",
      streamStopped: "abgebrochen",
    },
    to: {
      device: "Zum Gerät",
      lights: "Zu den Lichtern",
      setup: "Zur Einrichtung",
      screen: "Bildschirm wählen",
      addLight: "Licht hinzufügen",
    },
  },
  hint: {
    title: "LumaSync läuft weiter",
    /** By `CloseToTray.to`. */
    body: {
      taskbar: "Das Symbol ist am Ende der Taskleiste, vielleicht hinter dem Pfeil ^.",
      menuBar: "Das Symbol ist in der Menüleiste; dort lässt sich LumaSync öffnen.",
      panel: "Das Symbol ist in der Leiste; dort lässt sich LumaSync öffnen.",
      minimized: "Das Fenster wurde minimiert.",
    },
  },
};

export default tray;

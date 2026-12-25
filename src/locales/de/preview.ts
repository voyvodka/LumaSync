import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enPreview from "@/locales/en/preview";

const preview: AddedCatalogue<typeof enPreview> = {
  tray: {
    show: "LEDs auf dem Bildschirm zeigen",
  },
  switch: {
    label: "Auf dem Bildschirm zeigen",
    hint: "Die LEDs auf dem Bildschirm sehen, mit Testbildern",
    held: "Die LED-Einrichtung zeigt ihre eigenen LEDs. Diese kommen zurück, sobald sie geschlossen wird.",
  },
  bar: {
    label: "LEDs auf dem Bildschirm",
    pictures: "Bilder",
    drag: "Zum Verschieben ziehen",
    close: "Ausschalten",
    ledsHeld: "Solange Ambilight läuft, können die LEDs nicht auf dem Bildschirm erscheinen.",
  },
  lights: {
    off: "Lichter sind aus",
    strip: {
      notConnected: "Streifen nicht verbunden",
      noLeds: "Für den Streifen sind keine LEDs eingerichtet",
      leftOut: "Streifen leuchtet nicht",
      lit: "Streifen leuchtet",
    },
    hue: {
      notConnected: "Hue nicht verbunden",
      leftOut: "Hue leuchtet nicht",
      lit: "Hue leuchtet",
    },
  },
  twin: {
    ariaLabel: "LED-Streifen als Abbild auf dem Bildschirm",
  },
  pictures: {
    label: "Testbilder",
    own: "Eigener Bildschirm",
    names: {
      edgeTour: "Kantenlauf",
      spiral: "Spirale",
      sunset: "Sonnenuntergang",
      colorFields: "Farbfelder",
      letterbox: "Schwarze Balken",
      latency: "Verzögerung",
    },
    stop: "{{name}} stoppen",
    playing: "Die Lichter zeigen dies",
    stopPlaying: "Stoppen",
  },
  latency: {
    label: "Verzögerung in LumaSync",
    about: "Info zur Verzögerung in LumaSync",
    info: "Von der Aufnahme eines Bildes bis zum Senden seiner Farben an die Lichter, als Median der letzten Wechsel. Bei einem USB-Streifen zählt die Zeit auf dem Kabel mit. Nicht enthalten sind die Verzögerungen von Bildschirm und Lichtern sowie der Hue-Stream, der alle 50 ms sendet.",
    measuring: "Misst…",
    unseen: "Noch kein Wechsel ist bei den Lichtern angekommen",
    value: "{{ms}} ms",
  },
  status: {
    PREVIEW_CLOSE_FAILED: "Ein Vorschaufenster ließ sich nicht schließen.",
    PREVIEW_SCENE_NO_OUTPUT: "Kein Licht zum Anzeigen. Die Verbindung des Streifens oder der Hue Bridge prüfen.",
    PREVIEW_SCENE_CAPTURE_DENIED: "Die Bildschirmaufnahme ist aus, daher sieht Ambilight das Bild nicht.",
    PREVIEW_SCENE_START_FAILED: "Das Bild ließ sich nicht starten. Die Lichter sind wie vorher.",
    PREVIEW_DISPLAY_NOT_FOUND: "Der Bildschirm für das Bild ist nicht mehr da.",
    PREVIEW_RESTORE_FAILED: "Die Lichter konnten nicht zu ihrem Modus zurückkehren.",
  },
};

export default preview;

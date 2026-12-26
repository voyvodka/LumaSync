import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enSettings from "@/locales/en/settings";

const settings: AddedCatalogue<typeof enSettings> = {
  title: "Einstellungen",
  pages: {
    general: "Allgemein",
    apps: "Apps",
    appearance: "Darstellung",
    updates: "Updates",
    help: "Hilfe",
    about: "Info",
  },
  help: {
    guides: {
      label: "Anleitungen",
      description: "Einrichtung und häufige Probleme, auf GitHub (Englisch).",
      action: "Lesen",
    },
    logs: {
      label: "Protokollordner",
      description: "Die Protokolldateien von LumaSync, für einen Fehlerbericht. Sie bleiben auf diesem Computer, solange niemand sie weitergibt.",
      action: "Ordner öffnen",
      error: "Der Protokollordner ließ sich nicht öffnen",
    },
    diagnostics: {
      label: "Diagnose",
      description:
        "Kopiert App-Version, System und verbundene Geräte für einen Fehlerbericht. Ohne Adressen, Gerätekennungen oder Schlüssel; gesendet wird nichts.",
      action: "Kopieren",
      copied: "Kopiert",
      failed: "Nicht kopiert",
    },
    issue: {
      label: "Problem melden",
      description:
        "Öffnet im Browser ein neues GitHub-Issue, in dem App-Version und System schon stehen. Gesendet wird erst beim Absenden dort.",
      action: "Melden",
    },
    discussions: {
      label: "Fragen und Ideen",
      action: "Diskussionen",
    },
    shortcuts: {
      show: "Anzeigen",
      label: "Tastenkürzel",
      zoomIn: "Oberfläche vergrößern",
      zoomOut: "Oberfläche verkleinern",
      zoomReset: "Normale Größe",
    },
  },
  language: {
    label: "Sprache der Oberfläche",
  },
  about: {
    tagline: "Umgebungslicht im Takt des Bildschirms",
    local: "Der Bildschirm wird auf diesem Computer verarbeitet und nie hochgeladen. LumaSync geht nur für Updates und zum Finden einer Hue Bridge ins Internet. LumaSync wurde von Signify, dem Hersteller von Philips Hue, weder entwickelt noch genehmigt.",
    copyVersion: "Version kopieren",
    copied: "Kopiert",
    copyFailed: "Nicht kopiert",
    site: "Website",
    source: "Quellcode",
    notes: "Versionshinweise",
    license: "GPL-3.0-Lizenz",
  },
  nav: {
    switchToCompact: "Kompaktes Fenster",
    backToCompact: "Zurück zum kompakten Fenster",
    switchToFull: "Großes Fenster",
    sections: {
      lights: "Lichter",
      devices: "Geräte",
      system: "Einstellungen",
      "room-map": "Raum",
    },
  },
  startupTray: {
    launchAtLogin: "Bei der Anmeldung starten",
    readError: "Diese Einstellung war nicht lesbar",
    writeError: "Änderung fehlgeschlagen, erneut versuchen",
  },
  launchLights: {
    label: "Beim Start von LumaSync",
    resume: "Letzter Modus",
    off: "Lichter aus",
  },
  awayLights: {
    label: "Aus bei Sperre und Standby",
    hint: "Auch bei ausgeschaltetem Bildschirm. Danach kommt der vorherige Modus zurück.",
  },
  closeAction: {
    label: "Schließen-Schaltfläche",
    hint: "Läuft LumaSync weiter, ist das Symbol in der Menüleiste, unter Windows im Infobereich.",
    tray: "Weiterlaufen",
    quit: "Beenden",
  },
  notifications: {
    label: "Benachrichtigungen",
    hint: "Zeigt eine Systembenachrichtigung, wenn bei ausgeblendetem Fenster etwas nicht klappt.",
  },
  stripOffNotice: {
    label: "Melden, wenn ein Streifen aus ist",
    hint: "Zeigt einen kurzen Hinweis, wenn sich ein ausgeschalteter Streifen verbindet.",
  },
  apps: {
    hint: "Das gewählte Licht startet, wenn die App in den Vordergrund kommt; wird sie geschlossen, kommt das vorherige zurück. Gespeichert werden nur die Apps dieser Liste, auf diesem Computer; gesendet wird nichts.",
    empty: "Das Spiel oder den Player öffnen, dann hier hinzufügen.",
    add: "App hinzufügen",
    open: "Offene Apps",
    noneToAdd: "Keine andere App ist offen",
    readFailed: "Die offenen Apps ließen sich nicht auflisten. Erneut versuchen.",
    light: "Licht für {{name}}",
    lightIs: "Licht für {{name}}: {{light}}",
    off: "Lichter aus",
    pick: "Licht wählen",
    on: "Jetzt an",
    sceneGone: "Die Szene wurde gelöscht",
    remove: "{{name}} entfernen",
    removed: "{{name}} entfernt",
    undo: "Rückgängig",
    saveFailed: "Die Änderung ließ sich nicht speichern. Die Liste ist wie vorher",
    notStarted: "Das Licht ließ sich nicht starten",
    others: "Andere Vollbild-Apps",
    othersHint: "Jede Vollbild-App, die nicht in der Liste steht: ein Film im Browser, aber auch eine Präsentation.",
    othersNone: "Keine Änderung",
    unsupported: "Licht je nach App funktioniert auf diesem Desktop (Wayland) nicht.",
  },
  uiZoom: {
    label: "Größe der Oberfläche",
    p90: "90 %",
    p100: "100 %",
    p110: "110 %",
    p125: "125 %",
  },
  motion: {
    label: "Bewegung reduzieren",
    hint: "Ist dies aus, gilt die Einstellung des Systems.",
  },
  nerdStats: {
    label: "Live-Werte",
    description: "Zeigt die Bildrate neben den Lichtern und hier die Einzelheiten.",
  },
};

export default settings;

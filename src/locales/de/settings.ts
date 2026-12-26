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
    guide: {
      label: "Einrichtungshilfe",
      description: "Die ersten Schritte: ein Licht verbinden, die LEDs einrichten, Ambilight einschalten.",
      action: "Wieder zeigen",
      shown: "Die Hilfe steht wieder oben im Fenster",
      alreadyDone: "Alle Schritte sind schon erledigt, es gibt nichts mehr zu zeigen",
    },
    guides: {
      label: "Anleitungen",
      description: "LumaSync installieren, jede Art von Licht einrichten und häufige Probleme lösen, auf GitHub (Englisch).",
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
      description: "In den GitHub Discussions fragen, etwas vorschlagen oder den eigenen Aufbau zeigen.",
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
    compact: "Kompakt",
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
    readError: "Ob LumaSync bei der Anmeldung startet, war nicht lesbar",
    writeError: "Der Start bei der Anmeldung ließ sich nicht ändern – erneut versuchen",
  },
  launchLights: {
    label: "Beim Start von LumaSync",
    hint: "Was die Lichter tun, wenn LumaSync startet, auch bei der Anmeldung.",
    resume: "Letzter Modus",
    off: "Lichter aus",
  },
  awayLights: {
    label: "Aus bei Sperre und Standby",
    hint: "Beim Sperren des Computers, im Standby oder bei ausgeschaltetem Bildschirm gehen die Lichter aus; danach kommt zurück, was vorher lief. macOS und Windows.",
  },
  closeAction: {
    label: "Schließen-Schaltfläche",
    hint: "Was beim Schließen des Fensters geschieht. Im Hintergrund bleibt das Symbol in der Menüleiste (unter Windows im Infobereich); beim Beenden gehen die Lichter aus.",
    tray: "Weiterlaufen",
    quit: "Beenden",
  },
  notifications: {
    label: "Benachrichtigungen",
    hint: "Benachrichtigungen des Systems, etwa wenn eine Auswahl im Menü des Symbols nicht klappte, während das Fenster ausgeblendet war.",
  },
  stripOffNotice: {
    label: "Melden, wenn ein Streifen aus ist",
    hint: "Kurzer Hinweis, wenn sich ein Streifen oder WLED-Gerät verbindet, das ausgeschaltet ist.",
  },
  apps: {
    hint: "Das gewählte Licht startet, wenn die App in den Vordergrund kommt. Wird die App geschlossen, kommt das vorherige Licht mit seiner Helligkeit und seinem Aussehen zurück. Gespeichert werden nur die Apps dieser Liste, auf diesem Computer; gesendet wird nichts.",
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
    notStarted: "Das Licht ließ sich nicht starten. Die Lichter sind wie vorher",
    others: "Andere Vollbild-Apps",
    othersHint: "Jede App, die nicht in der Liste steht und den Bildschirm füllt: ein Film im Browser, aber auch eine Präsentation. Ihr Licht endet, wenn das Fenster geschlossen wird oder das Vollbild verlässt.",
    othersNone: "Keine Änderung",
    unsupported: "Dieser Desktop (Wayland) verrät nicht, welche App vorn ist. Daher kann kein Licht von selbst starten.",
  },
  uiZoom: {
    label: "Größe der Oberfläche",
    hint: "Skaliert das Hauptfenster und die Leiste der Testbilder. Das kompakte Fenster wächst mit; das große nur, wenn es sonst zu klein wäre. Auch ⌘/Strg mit + − 0 ändert sie.",
    p90: "90 %",
    p100: "100 %",
    p110: "110 %",
    p125: "125 %",
  },
  motion: {
    label: "Bewegung reduzieren",
    hint: "Reduziert Animationen in allen Fenstern von LumaSync. Ist dies aus, gilt die Einstellung des Systems.",
  },
  nerdStats: {
    label: "Live-Werte",
    description: "Zeigt die Bildrate neben den Lichtern und hier die Werte der Ausgabe. Ist dies aus, spart das etwas Rechenarbeit.",
  },
};

export default settings;

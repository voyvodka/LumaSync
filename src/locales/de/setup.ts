import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enSetup from "@/locales/en/setup";

const setup: AddedCatalogue<typeof enSetup> = {
  title: "Lichter",
  light: "Einschalten",
  lightNamed: "Einschalten: {{name}}",
  connect: "Verbinden",
  connectNamed: "Verbinden: {{name}}",
  againNamed: "Erneut versuchen: {{name}}",
  opening: "Öffnet…",
  notAdded: "Nicht hinzugefügt",
  searching: "Sucht…",
  back: "Zurück",
  noLights: "Kein Licht, den Raum ansehen",
  row: {
    usb: "USB-Gerät",
    justPlugged: "Gerade eingesteckt",
    onNetwork: "Im Heimnetz",
  },
  missing: {
    usb: {
      title: "USB-Kabel einstecken",
      text: "Keines, das nur lädt",
    },
    hue: "Hue Bridge einstecken",
    wled: "WLED einschalten",
    sameNetwork: "Im selben Netzwerk wie dieser Computer",
  },
  askNetwork: {
    title: "Im Netzwerk suchen",
    what: "Philips Hue und WLED. macOS fragt eventuell nach.",
  },
  search: {
    failed: "Die Suche lief nicht",
    unsupported: "Dieser Computer kann nicht im Netzwerk suchen",
    again: "Erneut suchen",
  },
  notInList: {
    open: "Nicht in der Liste?",
    title: "Nicht in der Liste",
  },
  address: {
    label: "Adresse",
    placeholder: "Adresse, z. B. 192.168.1.50",
    ask: "Suchen",
    hint: "WLED zeigt die Adresse auf der Info-Seite, die Hue App in den Einstellungen der Hue Bridge.",
    nobody: "Unter dieser Adresse antwortet kein Licht. Ist es eingeschaltet und in diesem Netzwerk?",
  },
  unknown: {
    title: "Unbekanntes USB-Gerät",
    try: "Ausprobieren",
    tryNamed: "Ausprobieren: {{name}}",
    question: "Ist das der eigene LED-Streifen?",
    why: "Bei einem anderen Gerät, etwa einem Drucker, kann das die Arbeit abbrechen. LumaSync öffnet es danach bei jedem Start.",
    yes: "Ja, der Streifen",
  },
  same: {
    question: "Ist das „{{name}}“?",
    usb: "Es ist ausgesteckt.",
    wled: "Es antwortet nicht.",
    noController: "Es hat keinen Controller.",
    yes: "Ja",
    no: "Nein, ein neues",
  },
  goesOff: {
    one: "„{{name}}“ ausschalten?",
    several: "Die Streifen ausschalten?",
    usbOrWled: "WLED und USB-Streifen leuchten noch nicht zusammen.",
    oneWled: "Vorerst leuchtet nur ein WLED-Gerät.",
    yes: "Ausschalten",
  },
  replaceBridge: {
    question: "Die gekoppelte Hue Bridge ersetzen?",
    why: "LumaSync nutzt eine zur Zeit.",
    yes: "Ersetzen",
    running: "Zuerst Hue ausschalten",
  },
  bridge: {
    title: "Philips Hue",
    press: "Taste auf der Hue Bridge drücken",
  },
  rooms: {
    which: "Welcher Raum?",
    whichOne: "Was soll leuchten?",
    ready: "Auf der Hue Bridge bereit",
    room: "Raum",
    some: "{{count}} von {{all}} Lampen",
    none: "Keine passende Lampe",
    current: "Aktuell",
    noRoom: "Lampen ohne Raum",
  },
  lit: {
    screen: "Hue folgt dem Bildschirm",
    on: "Hue leuchtet",
    change: "Ändern",
    done: "Fertig",
    sides: {
      front: "Vorn",
      left: "Links",
      right: "Rechts",
      behind: "Hinten",
    },
  },
};

export default setup;

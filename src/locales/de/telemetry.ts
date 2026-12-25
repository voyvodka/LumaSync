import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enTelemetry from "@/locales/en/telemetry";

const telemetry: AddedCatalogue<typeof enTelemetry> = {
  capture: "Bildschirmaufnahme",
  send: "An den Streifen gesendet",
  queue: "Sendewarteschlange",
  linkLimit: "Grenze der Verbindung",
  hueStream: "Hue-Stream",
  huePackets: "Hue-Pakete",
  hueLastError: "Letzter Hue-Fehler",
  hueReconnects: "Neue Hue-Verbindungen",
  fps: "{{fps}} FPS",
  fpsOf: "{{fps}} / {{target}} FPS",
  packetRate: "{{rate}} pro Sekunde",
  uptimeMinutes: "{{minutes}} min",
  uptimeSeconds: "{{seconds}} s",
  reconnectsFailed: "{{total}} · {{failed}} fehlgeschlagen",
  notRunning: "Läuft nicht",
  none: "Keiner",
  unmeasured: "Nicht gemessen",
  error: "Die Werte waren nicht lesbar",
  queueHealth: {
    healthy: "In Ordnung",
    warning: "Kommt nicht nach",
    critical: "Überlastet",
  },
  errorAgo: "{{message}} – vor {{minutes}} min",
  errorJustNow: "{{message}} – gerade eben",
  historyLabel: "Aufnahmerate der letzten 5 Minuten: im Schnitt {{avg}} FPS, mindestens {{min}} FPS",
  historySummary: "Ø {{avg}} · min. {{min}}",
  historyEmpty: "Noch keine Werte",
  historyTarget: "Ziel {{fps}}",
  historyStart: "−5 min",
  historyEnd: "jetzt",
};

export default telemetry;

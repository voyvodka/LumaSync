import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enTelemetry from "@/locales/en/telemetry";

const telemetry: AddedCatalogue<typeof enTelemetry> = {
  capture: "Capture de l’écran",
  send: "Envoyé au ruban",
  queue: "File d’envoi",
  linkLimit: "Limite de la liaison",
  hueStream: "Flux Hue",
  huePackets: "Paquets Hue",
  hueLastError: "Dernière erreur Hue",
  hueReconnects: "Reconnexions Hue",
  fps: "{{fps}} FPS",
  fpsOf: "{{fps}} / {{target}} FPS",
  packetRate: "{{rate}} par seconde",
  uptimeMinutes: "{{minutes}} min",
  uptimeSeconds: "{{seconds}} s",
  reconnectsFailed: "{{total}} · {{failed}} en échec",
  notRunning: "À l’arrêt",
  none: "Aucune",
  unmeasured: "Non mesuré",
  error: "Les valeurs n’ont pas pu être lues",
  queueHealth: {
    healthy: "Bon état",
    warning: "Prend du retard",
    critical: "Surchargée",
  },
  errorAgo: "{{message}} – il y a {{minutes}} min",
  errorJustNow: "{{message}} – à l’instant",
  historyLabel: "Fréquence de capture des 5 dernières minutes : {{avg}} FPS en moyenne, {{min}} FPS au minimum",
  historySummary: "moy. {{avg}} · min. {{min}}",
  historyEmpty: "Aucune mesure",
  historyTarget: "cible {{fps}}",
  historyStart: "−5 min",
  historyEnd: "maintenant",
};

export default telemetry;

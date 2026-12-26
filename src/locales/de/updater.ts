import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enUpdater from "@/locales/en/updater";

const updater: AddedCatalogue<typeof enUpdater> = {
  available: {
    title: "LumaSync {{version}} ist bereit",
  },
  downloading: {
    title: "LumaSync {{version}} wird geladen",
    progressLabel: "Fortschritt des Downloads",
    amount: "{{done}} von {{total}}",
    left: "noch {{time}}",
  },
  installing: {
    title: "LumaSync {{version}} wird installiert",
    body: "Danach startet LumaSync neu.",
  },
  error: {
    title: "Das Update ließ sich nicht installieren",
    body: "Diese Version lässt sich weiter verwenden.",
    checkTitle: "Suche nach Updates fehlgeschlagen",
    checkBody: "Es wurde nichts geändert. Meist fehlt die Verbindung, oder das Netzwerk blockiert die Anfrage.",
    details: "Details",
  },
  eta: {
    seconds: "{{seconds}} s",
    minutes: "{{minutes}} min {{seconds}} s",
  },
  actions: {
    later: "Später",
    install: "Installieren und neu starten",
    close: "Schließen",
    retry: "Erneut versuchen",
  },
  noteKind: {
    add: "Neu",
    change: "Geändert",
    fix: "Behoben",
    security: "Sicherheit",
  },
  statusItem: {
    aria: "LumaSync {{version}} ist bereit – Update anzeigen",
  },
  checkAction: "Jetzt prüfen",
  betaChannel: "Beta-Kanal",
  betaChannelDescription:
    "Neben stabilen Versionen auch Vorabversionen erhalten. Läuft eine Vorabversion, ist das von selbst an.",
  betaConfirm: {
    text: "Vorabversionen sind weniger getestet, und die Installationspakete .msi und .deb werden vor der Veröffentlichung nie ausgeführt.",
    confirm: "Zur Beta wechseln",
    cancel: "Abbrechen",
  },
  checking: "Prüft…",
  upToDate: "Neueste Version installiert · geprüft {{time}}",
  upToDateShort: "Aktuell",
  lastChecked: "Geprüft {{time}}",
};

export default updater;

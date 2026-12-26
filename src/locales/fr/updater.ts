import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enUpdater from "@/locales/en/updater";

const updater: AddedCatalogue<typeof enUpdater> = {
  available: {
    title: "LumaSync {{version}} est prêt",
  },
  downloading: {
    title: "Téléchargement de LumaSync {{version}}",
    progressLabel: "Progression du téléchargement",
    amount: "{{done}} sur {{total}}",
    left: "encore {{time}}",
  },
  installing: {
    title: "Installation de LumaSync {{version}}",
    body: "LumaSync redémarre ensuite.",
  },
  error: {
    title: "La mise à jour n’a pas pu être installée",
    body: "Vous pouvez continuer à utiliser cette version.",
    checkTitle: "Échec de la recherche de mises à jour",
    checkBody: "Rien n’a changé. En général, il n’y a pas de connexion, ou le réseau bloque la demande.",
    details: "Détails",
  },
  eta: {
    seconds: "{{seconds}} s",
    minutes: "{{minutes}} min {{seconds}} s",
  },
  actions: {
    later: "Plus tard",
    install: "Installer et redémarrer",
    close: "Fermer",
    retry: "Réessayer",
  },
  noteKind: {
    add: "Ajouté",
    change: "Modifié",
    fix: "Corrigé",
    security: "Sécurité",
  },
  statusItem: {
    aria: "LumaSync {{version}} est prêt – afficher la mise à jour",
  },
  checkAction: "Rechercher",
  betaChannel: "Canal bêta",
  betaChannelDescription:
    "Recevoir les préversions en plus des versions stables. Activé par défaut quand vous utilisez une préversion.",
  betaConfirm: {
    text: "Les préversions sont moins testées, et les programmes d’installation .msi et .deb ne sont jamais exécutés avant la publication.",
    confirm: "Passer à la bêta",
    cancel: "Annuler",
  },
  checking: "Recherche…",
  upToDate: "Vous avez la dernière version · vérifié à {{time}}",
  upToDateShort: "À jour",
  lastChecked: "Vérifié : {{time}}",
};

export default updater;

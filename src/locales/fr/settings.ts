import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enSettings from "@/locales/en/settings";

const settings: AddedCatalogue<typeof enSettings> = {
  title: "Paramètres",
  pages: {
    general: "Général",
    apps: "Apps",
    appearance: "Apparence",
    updates: "Mises à jour",
    help: "Aide",
    about: "À propos",
  },
  help: {
    guides: {
      label: "Guides",
      description: "Configuration et problèmes courants, sur GitHub (en anglais).",
      action: "Lire",
    },
    logs: {
      label: "Dossier des journaux",
      description: "Les journaux de LumaSync, pour signaler un problème. Ils restent sur cet ordinateur tant que vous ne les partagez pas.",
      action: "Ouvrir le dossier",
      error: "Le dossier des journaux n’a pas pu s’ouvrir",
    },
    diagnostics: {
      label: "Diagnostic",
      description:
        "Copie la version de l’app, votre système et ce qui est connecté, pour signaler un problème. Ni adresses, ni identifiants d’appareil, ni clés ; rien n’est envoyé.",
      action: "Copier",
      copied: "Copié",
      failed: "Copie impossible",
    },
    issue: {
      label: "Signaler un problème",
      description:
        "Ouvre un nouveau signalement GitHub dans votre navigateur, avec la version de l’app et le système déjà remplis. Rien n’est envoyé avant que vous le validiez.",
      action: "Signaler",
    },
    discussions: {
      label: "Questions et idées",
      action: "Discussions",
    },
    shortcuts: {
      show: "Afficher",
      label: "Raccourcis clavier",
      zoomIn: "Agrandir l’interface",
      zoomOut: "Réduire l’interface",
      zoomReset: "Taille normale",
    },
  },
  language: {
    label: "Langue de l’interface",
  },
  about: {
    tagline: "Un éclairage d’ambiance qui suit l’écran",
    local: "Votre écran est traité sur cet ordinateur et n’est jamais envoyé. LumaSync ne va sur Internet que pour les mises à jour et pour trouver un Hue Bridge. Il n’est ni créé ni approuvé par Signify, le fabricant de Philips Hue.",
    copyVersion: "Copier la version",
    copied: "Copié",
    copyFailed: "Copie impossible",
    site: "Site web",
    source: "Code source",
    notes: "Notes de version",
    license: "Licence GPL-3.0",
  },
  nav: {
    switchToCompact: "Fenêtre compacte",
    backToCompact: "Revenir à la fenêtre compacte",
    switchToFull: "Grande fenêtre",
    sections: {
      lights: "Lumières",
      devices: "Appareils",
      system: "Paramètres",
      "room-map": "Pièce",
    },
  },
  startupTray: {
    launchAtLogin: "Démarrer à l’ouverture de session",
    readError: "Ce réglage n’a pas pu être lu",
    writeError: "Modification impossible, réessayez",
  },
  launchLights: {
    label: "Au démarrage de LumaSync",
    resume: "Dernier mode",
    off: "Lumières éteintes",
  },
  awayLights: {
    label: "Éteindre au verrouillage et en veille",
    hint: "Aussi quand l’écran s’éteint. À votre retour, le mode d’avant revient.",
  },
  closeAction: {
    label: "Bouton de fermeture",
    hint: "Quand LumaSync reste actif, son icône est dans la barre des menus, ou la zone de notification sous Windows.",
    tray: "Rester actif",
    quit: "Quitter",
  },
  notifications: {
    label: "Notifications",
    hint: "Affiche une notification du système si quelque chose échoue alors que la fenêtre est masquée.",
  },
  stripOffNotice: {
    label: "Signaler un ruban éteint",
    hint: "Affiche un court avis quand un ruban éteint se connecte.",
  },
  apps: {
    hint: "La lumière choisie démarre quand l’app passe au premier plan ; quand l’app se ferme, la lumière d’avant revient. Seules les apps de cette liste sont enregistrées, sur cet ordinateur, et rien n’est envoyé.",
    empty: "Ouvrez le jeu ou le lecteur, puis ajoutez-le ici.",
    add: "Ajouter une app",
    open: "Apps ouvertes",
    noneToAdd: "Aucune autre app n’est ouverte",
    readFailed: "Les apps ouvertes n’ont pas pu être listées. Réessayez.",
    light: "Lumière pour {{name}}",
    lightIs: "Lumière pour {{name}} : {{light}}",
    off: "Lumières éteintes",
    pick: "Choisir une lumière",
    on: "Allumée",
    sceneGone: "Sa scène a été supprimée",
    remove: "Retirer {{name}}",
    removed: "{{name}} retirée",
    undo: "Annuler",
    saveFailed: "Le changement n’a pas pu être enregistré. La liste est comme avant",
    notStarted: "La lumière n’a pas pu démarrer",
    others: "Autres apps en plein écran",
    othersHint: "Toute app en plein écran absente de la liste : un film dans le navigateur, mais aussi une présentation.",
    othersNone: "Aucun changement",
    unsupported: "La lumière selon l’app ne fonctionne pas sur ce bureau (Wayland).",
  },
  uiZoom: {
    label: "Taille de l’interface",
    p90: "90 %",
    p100: "100 %",
    p110: "110 %",
    p125: "125 %",
  },
  motion: {
    label: "Réduire les animations",
    hint: "Si l’option est désactivée, le réglage du système s’applique.",
  },
  nerdStats: {
    label: "Valeurs en direct",
    description: "Affiche la fréquence d’images près de vos lumières et les détails ici.",
  },
};

export default settings;

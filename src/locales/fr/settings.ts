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
    guide: {
      label: "Guide de configuration",
      description: "Les premières étapes : connecter une lumière, configurer les LED, activer Ambilight.",
      action: "Réafficher",
      shown: "Le guide est de retour en haut de la fenêtre",
      alreadyDone: "Toutes les étapes sont déjà faites, il n’y a plus rien à montrer",
    },
    guides: {
      label: "Guides",
      description: "Installer LumaSync, configurer chaque type de lumière et résoudre les problèmes courants, sur GitHub (en anglais).",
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
      description: "Posez une question, proposez une idée ou montrez votre installation dans GitHub Discussions.",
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
    compact: "Compact",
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
    readError: "Impossible de savoir si LumaSync démarre à l’ouverture de session",
    writeError: "Le démarrage à l’ouverture de session n’a pas pu être modifié – réessayez",
  },
  launchLights: {
    label: "Au démarrage de LumaSync",
    hint: "Ce que font les lumières quand LumaSync démarre, y compris à l’ouverture de session.",
    resume: "Dernier mode",
    off: "Lumières éteintes",
  },
  awayLights: {
    label: "Éteindre au verrouillage et en veille",
    hint: "Verrouiller l’ordinateur, le mettre en veille ou éteindre son écran éteint les lumières ; à votre retour, ce qui était en marche revient. macOS et Windows.",
  },
  closeAction: {
    label: "Bouton de fermeture",
    hint: "Ce que fait la fermeture de la fenêtre. En arrière-plan, l’icône reste dans la barre des menus (la zone de notification sous Windows) ; quitter éteint les lumières.",
    tray: "Rester actif",
    quit: "Quitter",
  },
  notifications: {
    label: "Notifications",
    hint: "Notifications du système, par exemple quand un choix dans le menu de l’icône a échoué alors que la fenêtre était masquée.",
  },
  stripOffNotice: {
    label: "Signaler un ruban éteint",
    hint: "Un court avis quand un ruban ou un appareil WLED se connecte alors qu’il est éteint.",
  },
  apps: {
    hint: "La lumière choisie démarre quand l’app passe au premier plan. Quand l’app se ferme, la lumière d’avant revient avec sa luminosité et son aspect. Seules les apps de cette liste sont enregistrées, sur cet ordinateur, et rien n’est envoyé.",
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
    notStarted: "La lumière n’a pas pu démarrer. Les lumières sont comme avant",
    others: "Autres apps en plein écran",
    othersHint: "Toute app absente de la liste qui occupe tout l’écran : un film dans le navigateur, mais aussi une présentation. Sa lumière s’arrête quand la fenêtre se ferme ou quitte le plein écran.",
    othersNone: "Aucun changement",
    unsupported: "Ce bureau (Wayland) n’indique pas quelle app est au premier plan : aucune lumière ne peut démarrer toute seule.",
  },
  uiZoom: {
    label: "Taille de l’interface",
    hint: "Agrandit ou réduit la fenêtre principale et la barre des images de test. La fenêtre compacte grandit avec elle ; la grande, seulement si elle devenait trop petite. ⌘/Ctrl avec + − 0 la change aussi.",
    p90: "90 %",
    p100: "100 %",
    p110: "110 %",
    p125: "125 %",
  },
  motion: {
    label: "Réduire les animations",
    hint: "Réduit les animations dans toutes les fenêtres de LumaSync. Si l’option est désactivée, le réglage du système s’applique.",
  },
  nerdStats: {
    label: "Valeurs en direct",
    description: "Affiche la fréquence d’images près de vos lumières et, ici, les valeurs de sortie. Si l’option est désactivée, LumaSync travaille un peu moins.",
  },
};

export default settings;

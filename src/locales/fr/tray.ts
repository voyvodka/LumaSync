import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enTray from "@/locales/en/tray";

const tray: AddedCatalogue<typeof enTray> = {
  openSettings: "Ouvrir LumaSync",
  openUpdate: "Ouvrir LumaSync (mise à jour disponible)",
  turnOff: "Éteindre les lumières",
  turnOn: "Allumer les lumières",
  ambilight: "Ambilight",
  solidColor: "Couleur fixe",
  effect: "Effet",
  /** A mode and what it brings back: "Solid Colour (Orange)". */
  named: "{{mode}} ({{name}})",
  scenes: "Scènes",
  brightness: "Luminosité ({{percent}} %)",
  percent: "{{percent}} %",
  closeOverlays: "Fermer les fenêtres bloquées",
  quit: "Quitter LumaSync",
  tooltip: "LumaSync · {{mode}}, {{percent}} %",
  /** An app's light runs, and what is changed under it is that run's alone. */
  tooltipForApp: "LumaSync · {{mode}}, {{percent}} % · pour l’app ouverte",
  tooltipOff: "LumaSync · Lumières éteintes",
  tooltipPicture: "LumaSync · Réglage à l’écran",
  tooltipTrouble: "LumaSync · {{what}}",
  /** The OS notification once every light went out by itself, with the window hidden. */
  dark: {
    title: "Les lumières se sont éteintes",
    body: "{{what}}. Ouvrez le menu de l’icône de LumaSync pour y remédier.",
  },
  /** The OS notification's title when a tray choice fell short. */
  outcome: {
    notStarted: "{{mode}} n’a pas démarré",
    partial: "{{mode}} a démarré, mais pas sur toutes les lumières",
    notOff: "Les lumières ne se sont pas toutes éteintes",
  },
  /** What is wrong, as the menu's second line: "Hue: not connected · Go to Device". */
  trouble: {
    line: "{{what}} · {{way}}",
    light: "{{name}} : {{word}}",
    leds: "Configuration des LED requise",
    capture: "Capture de l’écran arrêtée",
    several: "{{count}} problèmes",
    screen: "En attente de l’écran",
    noLight: "Aucune lumière connectée",
    /** The window's word for it (`lights:state`), inside a line. */
    words: {
      notConnected: "non connecté",
      openFailed: "ouverture échouée",
      repair: "à réassocier",
      noLights: "aucune lampe",
      usedElsewhere: "utilisé ailleurs",
      needsUpdate: "mise à jour requise",
      stopped: "arrêté",
      streamStopped: "flux arrêté",
    },
    to: {
      device: "Voir l’appareil",
      lights: "Voir les lumières",
      setup: "Configurer",
      screen: "Choisir l’écran",
      addLight: "Ajouter une lumière",
    },
  },
  hint: {
    title: "LumaSync est toujours en marche",
    /** By `CloseToTray.to`. */
    body: {
      taskbar: "Son icône est au bout de la barre des tâches, peut-être derrière la flèche ^. Cliquez dessus pour ouvrir LumaSync.",
      menuBar: "Son icône est dans la barre des menus. Cliquez dessus et choisissez Ouvrir LumaSync pour retrouver la fenêtre.",
      panel: "Son icône est dans le panneau. Choisissez Ouvrir LumaSync dans son menu pour retrouver la fenêtre.",
      minimized: "Ce bureau n’a pas de zone de notification : la fenêtre a été réduite. Lancer LumaSync à nouveau la fait aussi revenir.",
    },
  },
};

export default tray;

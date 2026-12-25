import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enPreview from "@/locales/en/preview";

const preview: AddedCatalogue<typeof enPreview> = {
  tray: {
    show: "Afficher les LED à l’écran",
  },
  switch: {
    label: "Afficher à l’écran",
    hint: "Voir vos LED à l’écran, avec des images de test",
    held: "La configuration des LED affiche ses propres LED. Celles-ci reviennent quand vous la fermez.",
  },
  bar: {
    label: "LED à l’écran",
    pictures: "Images",
    drag: "Faites glisser pour déplacer",
    close: "Désactiver",
    ledsHeld: "Les LED ne peuvent pas être à l’écran pendant qu’Ambilight est en marche.",
  },
  lights: {
    off: "Lumières éteintes",
    strip: {
      notConnected: "Ruban non connecté",
      noLeds: "Les LED du ruban ne sont pas configurées",
      leftOut: "Le ruban est éteint",
      lit: "Le ruban est allumé",
    },
    hue: {
      notConnected: "Hue non connecté",
      leftOut: "Hue est éteint",
      lit: "Hue est allumé",
    },
  },
  twin: {
    ariaLabel: "Reproduction du ruban LED à l’écran",
  },
  pictures: {
    label: "Images de test",
    own: "Votre écran",
    names: {
      edgeTour: "Tour des bords",
      spiral: "Spirale",
      sunset: "Coucher de soleil",
      colorFields: "Aplats de couleur",
      letterbox: "Bandes noires",
      latency: "Retard",
    },
    stop: "Arrêter {{name}}",
    playing: "Vos lumières montrent ceci",
    stopPlaying: "Arrêter",
  },
  latency: {
    label: "Retard dans LumaSync",
    about: "À propos du retard dans LumaSync",
    info: "De la capture d’une image à l’envoi de ses couleurs aux lumières, en médiane des derniers changements. Pour un ruban USB, le temps passé sur le câble compte. Les retards propres à l’écran et aux lumières ne sont pas inclus, ni le flux Hue, qui envoie toutes les 50 ms.",
    measuring: "Mesure…",
    unseen: "Aucun changement n’a encore atteint les lumières",
    value: "{{ms}} ms",
  },
  status: {
    PREVIEW_CLOSE_FAILED: "Une fenêtre d’aperçu n’a pas pu être fermée.",
    PREVIEW_SCENE_NO_OUTPUT: "Aucune lumière pour l’afficher. Vérifiez la connexion du ruban ou du Hue Bridge.",
    PREVIEW_SCENE_CAPTURE_DENIED: "L’enregistrement de l’écran est désactivé : Ambilight ne voit pas l’image.",
    PREVIEW_SCENE_START_FAILED: "L’image n’a pas pu démarrer. Vos lumières sont comme avant.",
    PREVIEW_DISPLAY_NOT_FOUND: "L’écran prévu pour l’image n’est plus là.",
    PREVIEW_RESTORE_FAILED: "Vos lumières n’ont pas pu revenir à leur mode.",
  },
};

export default preview;

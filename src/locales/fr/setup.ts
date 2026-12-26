import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enSetup from "@/locales/en/setup";

const setup: AddedCatalogue<typeof enSetup> = {
  title: "Vos lumières",
  light: "Allumer",
  lightNamed: "Allumer : {{name}}",
  connect: "Connecter",
  connectNamed: "Connecter : {{name}}",
  againNamed: "Réessayer : {{name}}",
  opening: "Ouverture…",
  notAdded: "Non ajoutée",
  searching: "Recherche…",
  back: "Retour",
  noLights: "Aucune lumière, voir la pièce",
  row: {
    usb: "Appareil USB",
    justPlugged: "Vient d’être branché",
    onNetwork: "Sur votre réseau",
  },
  missing: {
    usb: {
      title: "Branchez le câble USB",
      text: "Pas un câble de charge seule",
    },
    hue: "Branchez le Hue Bridge",
    wled: "Allumez WLED",
    sameNetwork: "Sur le même réseau que cet ordinateur",
  },
  askNetwork: {
    title: "Chercher sur le réseau",
    what: "Philips Hue et WLED. macOS peut demander l’accès.",
  },
  search: {
    failed: "La recherche n’a pas eu lieu",
    unsupported: "Cet ordinateur ne peut pas chercher sur le réseau",
    again: "Rechercher à nouveau",
  },
  notInList: {
    open: "Absente de la liste ?",
    title: "Absente de la liste",
  },
  address: {
    label: "Adresse",
    placeholder: "Adresse, p. ex. 192.168.1.50",
    ask: "Chercher",
    hint: "WLED affiche son adresse sur sa page Info, l’app Hue dans les réglages du Hue Bridge.",
    nobody: "Aucune lumière ne répond à cette adresse. Est-elle allumée et sur ce réseau ?",
  },
  unknown: {
    title: "Appareil USB inconnu",
    try: "Essayer",
    tryNamed: "Essayer : {{name}}",
    question: "Est-ce votre ruban ?",
    why: "Si c’est un autre appareil, une imprimante par exemple, cela peut interrompre ce qu’il fait. LumaSync l’ouvrira ensuite à chaque démarrage.",
    yes: "C’est mon ruban",
  },
  same: {
    question: "Est-ce « {{name}} » ?",
    usb: "Il est débranché.",
    wled: "Il ne répond pas.",
    noController: "Il n’a pas de contrôleur.",
    yes: "Oui",
    no: "Non, une nouvelle",
  },
  goesOff: {
    one: "Éteindre « {{name}} » ?",
    several: "Éteindre vos rubans ?",
    usbOrWled: "WLED et rubans USB ne s’allument pas encore ensemble.",
    oneWled: "Un seul appareil WLED à la fois pour l’instant.",
    yes: "Éteindre",
  },
  replaceBridge: {
    question: "Remplacer votre Hue Bridge ?",
    why: "LumaSync en utilise un à la fois.",
    yes: "Remplacer",
    running: "Éteignez d’abord Hue",
  },
  bridge: {
    title: "Philips Hue",
    press: "Appuyez sur le bouton du Hue Bridge",
  },
  rooms: {
    which: "Quelle pièce ?",
    whichOne: "Que faut-il allumer ?",
    ready: "Prête sur le Hue Bridge",
    room: "Pièce",
    some: "{{count}} lampes sur {{all}}",
    none: "Aucune lampe compatible",
    current: "Actuelle",
    noRoom: "Lampes sans pièce",
  },
  lit: {
    screen: "Hue suit l’écran",
    on: "Hue est allumé",
    change: "Modifier",
    done: "Terminé",
    sides: {
      front: "Devant",
      left: "À gauche",
      right: "À droite",
      behind: "Derrière",
    },
  },
};

export default setup;

import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enDevice from "@/locales/en/device";

const device: AddedCatalogue<typeof enDevice> = {
  strip: {
    color: {
      default: "Par défaut",
      summary: "{{kelvin}} K · γ {{gamma}} · ×{{saturation}}",
      edit: "Régler",
      hint: "Point blanc, nuance et saturation, pour accorder vos lumières entre elles, et le niveau de noir de l’image sous lequel elles s’éteignent. Un seul réglage vaut pour toutes pour l’instant, rubans et Hue.",
    },
    // One word per strip state (`model/stripState.ts`); a closed set.
    state: {
      connecting: "Connexion…",
      connected: "Connecté",
      unlit: "Reste éteint",
      reconnecting: "Débranché",
      replug: "Rebranchez le câble",
      firmwareMismatch: "Firmware différent",
    },
    name: {
      rename: "Renommer {{name}}",
      renameHint: "Saisissez un nom ; Entrée le garde, Échap l’annule. Si le champ est vide, le nom de l’appareil revient.",
      saveFailed: "Le nom n’a pas pu être enregistré.",
    },
    row: {
      controller: "Contrôleur",
      layout: "Disposition",
      firmware: "Firmware",
      speed: "Vitesse",
      chip: "Puce LED",
      colorOrder: "Ordre des couleurs",
      color: "Couleur",
      health: "Vérification",
      device: "Appareil",
      ledCount: "LED",
    },
    hint: {
      switch: "Quand il est éteint, LumaSync le libère et une autre app peut l’utiliser.",
      firmware: "Le protocole que parle le firmware de votre contrôleur. La plupart des contrôleurs du commerce et des sketchs Arduino utilisent Adalight. LumaSync v1 est réservé au firmware écrit pour LumaSync, qui s’annonce à la connexion.",
      chip: "Ne choisissez SK6812 RGBW que pour un ruban avec une LED blanche séparée. Les WS2812B, WS2811 et autres rubans à trois couleurs utilisent WS2812B.",
      speed: "La vitesse en bauds de votre sketch Adalight, {{usual}} pour la plupart. À toute autre vitesse, le ruban reste éteint. Si le sketch en accepte une plus élevée, le retard diminue, surtout sur un long ruban.",
      colorOrder: "Pour un ruban dont les couleurs sont inversées, par exemple du rouge qui apparaît vert. « Trouver l’ordre » le détermine pour vous.",
      health: "Vérifie que le port est présent, pris en charge et s’ouvre, puis que le firmware répond. Adalight ne répond jamais : la vérification s’arrête alors au port ; à une vitesse autre que l’habituelle, elle écoute ensuite le contrôleur.",
    },
    layoutValue: "{{count}} LED · {{edges}} bords",
    layoutNone: "Non configurée",
    action: {
      connect: "Connecter",
      retry: "Réessayer",
      flash: "Faire clignoter",
      flashing: "Clignote…",
      settings: "Régler",
      openInMap: "Ouvrir dans le plan",
      addToMap: "Ajouter au plan",
      edit: "Modifier",
      setUp: "Configurer",
      check: "Vérifier",
      checkAgain: "Revérifier",
      checking: "Vérification…",
      checkSpeed: "Vérifier la vitesse",
      identify: "Trouver l’ordre",
      more: "Plus d’options pour {{name}}",
      changeController: "Changer de contrôleur",
      forget: "Oublier",
    },
    flash: {
      question: "Le ruban a-t-il clignoté ?",
      yes: "Oui",
      no: "Non",
      notSent: "Le clignotement n’a pas atteint le ruban. Vérifiez qu’il est connecté et réessayez.",
      busy: "Un test ou une image de test utilise les lumières. Arrêtez-le, puis réessayez.",
      failed: "Le clignotement n’a pas pu démarrer. Rien n’a été modifié.",
      help: {
        title: "À vérifier, le plus probable d’abord :",
        ground: "Le ruban a sa propre alimentation 5 V, dont la masse est reliée à celle du contrôleur.",
        data: "Le fil de données est sur la broche de données du contrôleur et entre dans le ruban par son extrémité DIN (les flèches s’en éloignent).",
        firmware: "Le réglage du firmware ci-dessous correspond à celui du contrôleur.",
      },
    },
    firmware: {
      assumed: "Le contrôleur n’a pas indiqué son firmware : le ruban commence donc avec {{profile}}, le plus courant.",
      mismatch: "Le contrôleur annonce {{advertised}} ; avec {{chosen}}, le ruban reste éteint.",
      confirm: "Le contrôleur annonce {{advertised}}. Utiliser quand même {{chosen}} ? Le ruban restera éteint si son firmware ne le parle pas.",
      confirmYes: "Utiliser {{chosen}}",
      cancel: "Annuler",
    },
    speed: {
      current: "Vitesse : {{speed}} bauds",
      inUse: "Les lumières utilisent ce ruban. S’il s’allume, la vitesse est la bonne.",
    },
    chip: {
      ws2812b: "WS2812B",
      sk6812rgbw: "SK6812 RGBW",
    },
    health: {
      passed: "Tout va bien · {{time}}",
      portWorks: "Le port fonctionne · {{time}}",
      never: "Pas encore lancée",
      inUse: "Les lumières utilisent ce ruban. Éteignez-les, puis vérifiez à nouveau.",
    },
    add: {
      newAddress: "Nouvelle adresse",
      newAddressHint: "Si le routeur a donné une autre adresse à l’appareil, saisissez-la ici. Le ruban garde sa disposition.",
      changing: "Son nom, sa disposition et ses réglages ne changent pas.",
      already: "Cette lumière est déjà dans votre liste.",
      gone: "Il n’est plus là. Branchez-le ou relancez la recherche.",
      tooMany: "32 lumières au maximum.",
      notSaved: "La modification n’a pas été enregistrée. Rien n’a changé.",
      needsSetting: "LumaSync a d’abord besoin d’une précision de plus. Rien n’a changé.",
      hasParts: "L’appareil a plusieurs lumières. Ajoutez-les une par une depuis la liste.",
      keyNotSaved: "Le trousseau n’a pas accepté sa clé. Déverrouillez le trousseau et réessayez.",
      failed: "L’ajout a échoué. Rien n’a changé.",
    },
    wledProtocol: "Envoie {{protocol}} au port {{port}}.",
    ledCountValue: "{{count}} · selon l’appareil",
    roomMapFailed: "Le ruban n’a pas pu être ajouté au plan de la pièce. « Ajouter au plan », dans son menu, réessaie.",
    codeTip: "Pourquoi",
    codeLabel: "Code",
    forgetConfirm: "Oublier {{name}} ? Sa disposition et ses réglages seront perdus, et LumaSync ne s’y connectera plus au démarrage.",
    forgetFailed: "Le ruban n’a pas été oublié. Rien n’a été modifié.",
    forgetLightFailed: "La lumière n’a pas été oubliée. Rien n’a été modifié.",
    hardwareFailed: "Le changement n’a pas été enregistré ; le ruban garde son réglage précédent.",
  },
  healthCheck: {
    failTitle: "Échec de la vérification",
    failBody: "Vérifiez le câble et relancez la vérification.",
    serialHealthCodes: {
      SERIAL_HEALTH_OK: {
        label: "Échange réussi",
        hint: "Le firmware LumaSync a répondu. Le temps de réponse et le profil sont connus.",
      },
      SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
        label: "Pas de réponse du firmware",
        hint: "Aucune réponse en 2 s. Si le firmware n’est pas celui de LumaSync, choisissez Adalight à la ligne Firmware.",
      },
      SERIAL_HEALTH_IO_ERROR: {
        label: "Connexion perdue",
        hint: "La connexion au ruban a été perdue pendant la vérification. Vérifiez le câble et recommencez.",
      },
      SERIAL_HEALTH_VERSION_MISMATCH: {
        label: "Version de protocole différente",
        hint: "Le firmware annonce une version que cette app ne connaît pas. LumaSync continue d’envoyer en v1 ; si le ruban reste éteint, cherchez un LumaSync plus récent.",
      },
      SERIAL_HEALTH_FIRMWARE_MISMATCH: {
        label: "Profil de firmware différent",
        hint: "Le contrôleur annonce un autre profil que celui choisi. Choisissez celui qu’il annonce à la ligne Firmware.",
      },
      SERIAL_HEALTH_PROTOCOL_ERROR: {
        label: "Erreur de protocole",
        hint: "Le contrôleur a répondu de façon inattendue : un câble parasité, ou un firmware qui parle un protocole ancien ou différent. Essayez un autre câble USB ou vérifiez la ligne Firmware.",
      },
      SERIAL_HEALTH_WORKER_PANIC: {
        label: "Vérification interrompue",
        hint: "La vérification n’a pas pu se terminer. Relancez-la ; si elle s’interrompt encore, redémarrez LumaSync.",
      },
      LIST_PORTS_FAILED: {
        label: "Ports série illisibles",
        hint: "Le système n’a pas renvoyé la liste des ports. Vérifiez qu’aucune autre app ne les occupe, puis réessayez.",
      },
      PORT_VISIBLE: {
        label: "Port trouvé",
        hint: "Le système connaît le port choisi.",
      },
      PORT_NOT_FOUND: {
        label: "Port introuvable",
        hint: "Le port choisi n’est pas dans la liste. Vérifiez le câble et rebranchez-le.",
      },
      PORT_SUPPORTED: {
        label: "Adaptateur pris en charge",
        hint: "L’adaptateur USB figure parmi les contrôleurs pris en charge.",
      },
      PORT_UNSUPPORTED: {
        label: "Adaptateur non pris en charge",
        hint: "Ce port n’est pas un contrôleur USB pris en charge. Choisissez un autre port.",
      },
      CONNECT_OK: {
        label: "Port ouvert",
        hint: "Le port s’est ouvert.",
      },
      SERIAL_SPEED_CONFIRMED: {
        label: "Vitesse confirmée",
        hint: "Le contrôleur a répondu à cette vitesse.",
      },
      SERIAL_SPEED_UNCONFIRMED: {
        label: "Vitesse non confirmée",
        hint: "Le contrôleur n’a rien envoyé à cette vitesse. Beaucoup de sketchs Adalight restent muets ; si le ruban reste éteint, choisissez la vitesse définie dans le sketch.",
      },
      CONNECT_FAILED: {
        label: "Impossible d’ouvrir le port",
        hint: "Rebranchez le câble et réessayez.",
      },
      CONNECT_INVALID_INPUT: {
        label: "Réglages du port refusés",
        hint: "Le système a refusé le nom ou les réglages du port. Choisissez à nouveau le port.",
      },
      CONNECT_PERMISSION_DENIED: {
        label: "Accès au port non autorisé",
        hint: "Votre compte ne peut pas ouvrir ce port. Sous Linux, ajoutez-vous au groupe dialout et ouvrez une nouvelle session.",
      },
      CONNECT_TIMEOUT: {
        label: "Ouverture du port trop longue",
        hint: "Le système n’a pas ouvert le port à temps. Rebranchez le câble et réessayez.",
      },
      CONNECT_IO_ERROR: {
        label: "Le port n’a pas pu être ouvert",
        hint: "Une autre app utilise peut-être le port. Fermez-la, rebranchez le câble et réessayez.",
      },
      CONNECT_REPLUG_REQUIRED: {
        label: "Le système refuse le port",
        hint: "Débranchez le câble USB, attendez quelques secondes et rebranchez-le.",
      },
    },
  },
  page: {
    rail: {
      plugged_one: "{{count}} branché",
      plugged_other: "{{count}} branchés",
      label: "Appareils",
      usbStrip: "Ruban USB",
      wledStrip: "WLED {{ip}}",
      unboundStrip: "Ruban",
    },
    wled: {
      manualIp: "IP de WLED",
      manualIpPlaceholder: "p. ex. 192.168.1.50",
      invalidIp: "Saisissez une adresse IPv4, par exemple 192.168.1.42.",
      ipRequired: "Saisissez l’adresse IP de votre appareil WLED pour le trouver.",
      status: {
        discoveryTimeout: "Rien ne répond à cette adresse. Vérifiez que l’appareil est allumé et sur le même réseau.",
        discoveryUnreachable: "Cette adresse est injoignable. Vérifiez que l’appareil est allumé et sur le même réseau que cet ordinateur.",
        bridgeUnreachable: "L’appareil WLED est injoignable. Vérifiez qu’il est allumé et sur ce réseau.",
        protocolMismatch: "Cette adresse répond, mais ce n’est pas un appareil WLED. Vérifiez que l’IP est celle de votre contrôleur WLED.",
        ledCountMismatch: "L’appareil annonce un nombre de LED différent de celui attendu.",
        invalidIp: "Cette adresse n’est pas utilisable : saisissez l’adresse IPv4 de l’appareil, pas une adresse de bouclage, multicast ou de diffusion.",
        invalidLedCount: "L’appareil WLED annonce un nombre de LED non valide (0).",
        clientBuildFailed: "Le client HTTP local n’a pas pu démarrer.",
        sinkNotStarted: "Connectez l’appareil avant de le tester.",
        workerFailed: "LumaSync n’a pas pu terminer la demande. Réessayez.",
      },
    },
  },
};

export default device;

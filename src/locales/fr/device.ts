import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enDevice from "@/locales/en/device";

const device: AddedCatalogue<typeof enDevice> = {
  strip: {
    color: {
      default: "Par défaut",
      summary: "{{kelvin}} K · γ {{gamma}} · ×{{saturation}}",
      edit: "Régler",
      hint: "Accorde les couleurs de vos lumières entre elles. S’applique à toutes à la fois.",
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
      renameHint: "Entrée garde le nom, Échap l’annule. Si le champ est vide, le nom de l’appareil revient.",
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
      switch: "Quand il est éteint, une autre app peut l’utiliser.",
      firmware: "La plupart des contrôleurs du commerce et des sketchs Arduino utilisent Adalight. LumaSync v1 est réservé au firmware de LumaSync.",
      chip: "Choisissez SK6812 RGBW si le ruban a une LED blanche séparée, sinon WS2812B.",
      speed: "La vitesse définie dans votre sketch Adalight, {{usual}} pour la plupart. À une autre, le ruban reste éteint.",
      colorOrder: "À changer si les couleurs sont inversées, par exemple du rouge qui apparaît vert.",
      health: "Vérifie le port et la réponse du contrôleur.",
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
      notSent: "Le ruban n’a pas été atteint. Vérifiez qu’il est connecté et réessayez.",
      busy: "Un test utilise les lumières. Arrêtez-le, puis réessayez.",
      failed: "Le ruban n’a pas pu clignoter. Réessayez.",
      help: {
        title: "À vérifier dans l’ordre :",
        ground: "Le ruban a sa propre alimentation 5 V, dont la masse est reliée à celle du contrôleur.",
        data: "Le fil de données est sur la broche de données du contrôleur et entre dans le ruban par son extrémité DIN (les flèches s’en éloignent).",
        firmware: "Le réglage du firmware ci-dessous correspond à celui du contrôleur.",
      },
    },
    firmware: {
      assumed: "Le contrôleur n’a pas indiqué son firmware : le plus courant, {{profile}}, est choisi.",
      mismatch: "Le contrôleur utilise {{advertised}} ; avec {{chosen}}, le ruban reste éteint.",
      confirm: "Le contrôleur utilise {{advertised}} ; avec {{chosen}}, le ruban peut rester éteint. L’utiliser quand même ?",
      confirmYes: "Utiliser {{chosen}}",
      cancel: "Annuler",
    },
    speed: {
      current: "Vitesse : {{speed}} bauds",
      inUse: "Si le ruban s’allume, la vitesse est la bonne.",
    },
    chip: {
      ws2812b: "WS2812B",
      sk6812rgbw: "SK6812 RGBW",
    },
    health: {
      passed: "Tout va bien · {{time}}",
      portWorks: "Le port fonctionne · {{time}}",
      never: "Pas encore lancée",
      inUse: "Le ruban est utilisé. Éteignez les lumières, puis vérifiez à nouveau.",
    },
    add: {
      newAddress: "Nouvelle adresse",
      newAddressHint: "Si l’adresse de l’appareil a changé, saisissez-la ici. Sa disposition reste.",
      changing: "Son nom, sa disposition et ses réglages ne changent pas.",
      already: "Cette lumière est déjà dans votre liste.",
      gone: "Il n’est plus là. Branchez-le ou relancez la recherche.",
      tooMany: "32 lumières au maximum.",
      notSaved: "La modification n’a pas été enregistrée. Rien n’a changé.",
      needsSetting: "LumaSync a d’abord besoin d’une précision de plus. Rien n’a changé.",
      hasParts: "L’appareil a plusieurs lumières. Ajoutez-les une par une depuis la liste.",
      failed: "L’ajout a échoué. Réessayez.",
    },
    ledCountValue: "{{count}} · selon l’appareil",
    roomMapFailed: "Le ruban n’a pas pu être ajouté au plan de la pièce. Ajoutez-le à nouveau depuis son menu.",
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
      SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
        label: "Pas de réponse",
        hint: "Si le firmware du contrôleur n’est pas celui de LumaSync, choisissez Adalight à la ligne Firmware.",
      },
      SERIAL_HEALTH_IO_ERROR: {
        label: "Connexion perdue",
        hint: "Vérifiez le câble et réessayez.",
      },
      SERIAL_HEALTH_VERSION_MISMATCH: {
        label: "Version de firmware inconnue",
        hint: "Si le ruban reste éteint, mettez LumaSync à jour.",
      },
      SERIAL_HEALTH_PROTOCOL_ERROR: {
        label: "Réponse inattendue",
        hint: "Essayez un autre câble USB ou vérifiez la ligne Firmware.",
      },
      SERIAL_HEALTH_WORKER_PANIC: {
        label: "Vérification interrompue",
        hint: "Réessayez ; si cela se répète, redémarrez LumaSync.",
      },
      LIST_PORTS_FAILED: {
        label: "Ports illisibles",
        hint: "Fermez toute autre app qui utilise les ports, puis réessayez.",
      },
      PORT_NOT_FOUND: {
        label: "Port introuvable",
        hint: "Vérifiez le câble et rebranchez-le.",
      },
      PORT_UNSUPPORTED: {
        label: "Adaptateur non pris en charge",
        hint: "Choisissez un autre port.",
      },
      SERIAL_SPEED_UNCONFIRMED: {
        label: "Vitesse non confirmée",
        hint: "Si le ruban s’allume, tout va bien. Sinon, choisissez la vitesse définie dans le sketch.",
      },
      CONNECT_FAILED: {
        label: "Impossible d’ouvrir le port",
        hint: "Rebranchez le câble et réessayez.",
      },
      CONNECT_INVALID_INPUT: {
        label: "Réglages du port refusés",
        hint: "Choisissez à nouveau le port.",
      },
      CONNECT_PERMISSION_DENIED: {
        label: "Accès au port non autorisé",
        hint: "Votre compte ne peut pas ouvrir ce port. Sous Linux, ajoutez-vous au groupe dialout et ouvrez une nouvelle session.",
      },
      CONNECT_TIMEOUT: {
        label: "Ouverture du port trop longue",
        hint: "Rebranchez le câble et réessayez.",
      },
      CONNECT_IO_ERROR: {
        label: "Le port n’a pas pu être ouvert",
        hint: "Une autre app utilise peut-être le port. Fermez-la et réessayez.",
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
      ipRequired: "Saisissez l’adresse IP de votre appareil WLED.",
      status: {
        discoveryTimeout: "Rien ne répond à cette adresse. Vérifiez que l’appareil est allumé et sur le même réseau.",
        discoveryUnreachable: "Cette adresse est injoignable. Vérifiez que l’appareil est allumé et sur le même réseau.",
        bridgeUnreachable: "L’appareil WLED est injoignable. Vérifiez qu’il est allumé et sur ce réseau.",
        protocolMismatch: "L’appareil à cette adresse n’est pas un WLED. Vérifiez l’adresse.",
        ledCountMismatch: "L’appareil annonce un nombre de LED différent de celui attendu.",
        invalidIp: "Cette adresse n’est pas utilisable. Saisissez l’adresse IP de l’appareil.",
        invalidLedCount: "Le nombre de LED de l’appareil WLED est à 0. Réglez-le dans WLED.",
        clientBuildFailed: "LumaSync n’a pas pu se connecter à l’appareil. Redémarrez LumaSync.",
        sinkNotStarted: "Connectez l’appareil avant de le tester.",
        workerFailed: "LumaSync n’a pas pu terminer la demande. Réessayez.",
      },
    },
  },
};

export default device;

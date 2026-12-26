import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enDevice from "@/locales/en/device";

const device: AddedCatalogue<typeof enDevice> = {
  strip: {
    color: {
      default: "Standard",
      summary: "{{kelvin}} K · γ {{gamma}} · ×{{saturation}}",
      edit: "Anpassen",
      hint: "Gleicht die Farben der Lichter einander an. Gilt für alle zugleich.",
    },
    // One word per strip state (`model/stripState.ts`); a closed set.
    state: {
      connecting: "Verbindet…",
      connected: "Verbunden",
      unlit: "Leuchtet nicht",
      reconnecting: "Ausgesteckt",
      replug: "Kabel neu einstecken",
      firmwareMismatch: "Firmware passt nicht",
    },
    name: {
      rename: "{{name}} umbenennen",
      renameHint: "Eingabe übernimmt den Namen, Esc verwirft ihn. Bleibt das Feld leer, gilt wieder der Name des Geräts.",
      saveFailed: "Der Name ließ sich nicht speichern.",
    },
    row: {
      controller: "Controller",
      layout: "Anordnung",
      firmware: "Firmware",
      speed: "Geschwindigkeit",
      chip: "LED-Chip",
      colorOrder: "Farbreihenfolge",
      color: "Farbe",
      health: "Funktionsprüfung",
      device: "Gerät",
      ledCount: "LEDs",
    },
    hint: {
      switch: "Ist er aus, kann ihn eine andere App nutzen.",
      firmware: "Die meisten fertigen Controller und Arduino-Sketche nutzen Adalight. LumaSync v1 ist für die eigene Firmware von LumaSync.",
      chip: "Mit eigener weißer LED im Streifen SK6812 RGBW wählen, sonst WS2812B.",
      speed: "Die im Adalight-Sketch eingestellte Geschwindigkeit, meist {{usual}}. Stimmt sie nicht, bleibt der Streifen dunkel.",
      colorOrder: "Ändern, wenn Farben vertauscht sind, etwa wenn Rot grün erscheint.",
      health: "Prüft den Anschluss und die Antwort des Controllers.",
    },
    layoutValue: "{{count}} LEDs · {{edges}} Kanten",
    layoutNone: "Nicht eingerichtet",
    action: {
      connect: "Verbinden",
      retry: "Erneut versuchen",
      flash: "Blinken lassen",
      flashing: "Blinkt…",
      settings: "Anpassen",
      openInMap: "Im Raumplan öffnen",
      addToMap: "Zum Raumplan hinzufügen",
      edit: "Bearbeiten",
      setUp: "Einrichten",
      check: "Prüfen",
      checkAgain: "Erneut prüfen",
      checking: "Prüft…",
      checkSpeed: "Geschwindigkeit prüfen",
      identify: "Reihenfolge finden",
      more: "Mehr zu {{name}}",
      changeController: "Controller wechseln",
      forget: "Entfernen",
    },
    flash: {
      question: "Hat der Streifen geblinkt?",
      yes: "Ja",
      no: "Nein",
      notSent: "Der Streifen war nicht erreichbar. Verbindung prüfen und erneut versuchen.",
      busy: "Ein Test nutzt gerade die Lichter. Erst stoppen, dann erneut versuchen.",
      failed: "Der Streifen konnte nicht blinken. Erneut versuchen.",
      help: {
        title: "Der Reihe nach prüfen:",
        ground: "Der Streifen hat ein eigenes 5-V-Netzteil, und dessen Masse ist mit der Masse des Controllers verbunden.",
        data: "Die Datenleitung liegt am Datenpin des Controllers und führt am DIN-Ende in den Streifen (die Pfeile zeigen davon weg).",
        firmware: "Die Firmware-Einstellung unten passt zu dem, was auf dem Controller läuft.",
      },
    },
    firmware: {
      assumed: "Der Controller hat seine Firmware nicht gemeldet, daher ist die häufigste gewählt: {{profile}}.",
      mismatch: "Auf dem Controller läuft {{advertised}}; mit {{chosen}} bleibt der Streifen dunkel.",
      confirm: "Auf dem Controller läuft {{advertised}}; mit {{chosen}} bleibt der Streifen vielleicht dunkel. Trotzdem verwenden?",
      confirmYes: "{{chosen}} verwenden",
      cancel: "Abbrechen",
    },
    speed: {
      current: "Geschwindigkeit: {{speed}} Baud",
      inUse: "Leuchtet der Streifen, stimmt die Geschwindigkeit.",
    },
    chip: {
      ws2812b: "WS2812B",
      sk6812rgbw: "SK6812 RGBW",
    },
    health: {
      passed: "Alles in Ordnung · {{time}}",
      portWorks: "Der Anschluss funktioniert · {{time}}",
      never: "Noch nicht geprüft",
      inUse: "Der Streifen ist in Gebrauch. Lichter ausschalten, dann erneut prüfen.",
    },
    add: {
      newAddress: "Neue Adresse",
      newAddressHint: "Hat das Gerät eine andere Adresse bekommen, hier eingeben. Die Anordnung bleibt.",
      changing: "Name, Anordnung und Einstellungen bleiben, wie sie sind.",
      already: "Dieses Licht ist schon in der Liste.",
      gone: "Nicht mehr da. Einstecken oder erneut suchen.",
      tooMany: "Mehr als 32 Lichter sind nicht möglich.",
      notSaved: "Die Änderung wurde nicht gespeichert. Es wurde nichts geändert.",
      needsSetting: "LumaSync braucht dazu erst noch eine Angabe. Es wurde nichts geändert.",
      hasParts: "Es hat mehrere Lichter. Bitte einzeln aus der Liste hinzufügen.",
      failed: "Hinzufügen fehlgeschlagen. Erneut versuchen.",
    },
    ledCountValue: "{{count}} · laut Gerät",
    roomMapFailed: "Der Streifen ließ sich nicht zum Raumplan hinzufügen. Über sein Menü erneut hinzufügen.",
    codeTip: "Grund",
    codeLabel: "Code",
    forgetConfirm: "{{name}} entfernen? Anordnung und Einstellungen gehen verloren, und LumaSync verbindet sich beim Start nicht mehr damit.",
    forgetFailed: "Der Streifen wurde nicht entfernt. Es wurde nichts geändert.",
    forgetLightFailed: "Das Licht wurde nicht entfernt. Es wurde nichts geändert.",
    hardwareFailed: "Die Änderung wurde nicht gespeichert; die bisherige Einstellung bleibt.",
  },
  healthCheck: {
    failTitle: "Funktionsprüfung fehlgeschlagen",
    failBody: "Kabel prüfen und die Prüfung wiederholen.",
    serialHealthCodes: {
      SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
        label: "Keine Antwort",
        hint: "Läuft auf dem Controller keine LumaSync-Firmware, in der Zeile „Firmware“ Adalight wählen.",
      },
      SERIAL_HEALTH_IO_ERROR: {
        label: "Verbindung verloren",
        hint: "Kabel prüfen und erneut versuchen.",
      },
      SERIAL_HEALTH_VERSION_MISMATCH: {
        label: "Unbekannte Firmware-Version",
        hint: "Bleibt der Streifen dunkel, LumaSync aktualisieren.",
      },
      SERIAL_HEALTH_PROTOCOL_ERROR: {
        label: "Unerwartete Antwort",
        hint: "Ein anderes USB-Kabel probieren oder die Zeile „Firmware“ prüfen.",
      },
      SERIAL_HEALTH_WORKER_PANIC: {
        label: "Prüfung abgebrochen",
        hint: "Erneut versuchen; bricht sie wieder ab, LumaSync neu starten.",
      },
      LIST_PORTS_FAILED: {
        label: "Anschlüsse nicht lesbar",
        hint: "Andere Apps schließen, die die Anschlüsse nutzen, dann erneut versuchen.",
      },
      PORT_NOT_FOUND: {
        label: "Anschluss nicht gefunden",
        hint: "Kabel prüfen und neu einstecken.",
      },
      PORT_UNSUPPORTED: {
        label: "Nicht unterstützter Adapter",
        hint: "Einen anderen Anschluss wählen.",
      },
      SERIAL_SPEED_UNCONFIRMED: {
        label: "Geschwindigkeit nicht bestätigt",
        hint: "Leuchtet der Streifen, ist alles in Ordnung. Sonst die im Sketch eingestellte Geschwindigkeit wählen.",
      },
      CONNECT_FAILED: {
        label: "Anschluss nicht zu öffnen",
        hint: "Kabel neu einstecken und erneut versuchen.",
      },
      CONNECT_INVALID_INPUT: {
        label: "Anschlusseinstellungen abgelehnt",
        hint: "Anschluss neu wählen.",
      },
      CONNECT_PERMISSION_DENIED: {
        label: "Keine Berechtigung für den Anschluss",
        hint: "Dieses Benutzerkonto darf den Anschluss nicht öffnen. Unter Linux das Konto zur Gruppe dialout hinzufügen und neu anmelden.",
      },
      CONNECT_TIMEOUT: {
        label: "Öffnen des Anschlusses dauerte zu lange",
        hint: "Kabel neu einstecken und erneut versuchen.",
      },
      CONNECT_IO_ERROR: {
        label: "Der Anschluss ließ sich nicht öffnen",
        hint: "Vielleicht nutzt eine andere App den Anschluss. Diese schließen und erneut versuchen.",
      },
      CONNECT_REPLUG_REQUIRED: {
        label: "Das System verweigert den Anschluss",
        hint: "USB-Kabel abziehen, einige Sekunden warten und wieder einstecken.",
      },
    },
  },
  page: {
    rail: {
      plugged_one: "{{count}} eingesteckt",
      plugged_other: "{{count}} eingesteckt",
      label: "Geräte",
      usbStrip: "USB-Streifen",
      wledStrip: "WLED {{ip}}",
      unboundStrip: "Streifen",
    },
    wled: {
      manualIp: "WLED-IP",
      manualIpPlaceholder: "z. B. 192.168.1.50",
      invalidIp: "Eine IPv4-Adresse eingeben, zum Beispiel 192.168.1.42.",
      ipRequired: "Die IP-Adresse des WLED-Geräts eingeben.",
      status: {
        discoveryTimeout: "Unter dieser Adresse antwortet nichts. Prüfen, ob das Gerät eingeschaltet und im selben Netzwerk ist.",
        discoveryUnreachable: "Diese Adresse ist nicht erreichbar. Prüfen, ob das Gerät eingeschaltet und im selben Netzwerk ist.",
        bridgeUnreachable: "Das WLED-Gerät ist nicht erreichbar. Prüfen, ob es eingeschaltet und in diesem Netzwerk ist.",
        protocolMismatch: "Das Gerät unter dieser Adresse ist kein WLED-Gerät. Adresse prüfen.",
        ledCountMismatch: "Das Gerät meldet eine andere LED-Anzahl als erwartet.",
        invalidIp: "Diese Adresse ist nicht verwendbar. Die eigene IP-Adresse des Geräts eingeben.",
        invalidLedCount: "Auf dem WLED-Gerät steht die LED-Anzahl auf 0. In WLED einstellen.",
        clientBuildFailed: "LumaSync konnte sich nicht mit dem Gerät verbinden. LumaSync neu starten.",
        sinkNotStarted: "Vor dem Test das Gerät verbinden.",
        workerFailed: "LumaSync konnte die Anfrage nicht abschließen. Erneut versuchen.",
      },
    },
  },
};

export default device;

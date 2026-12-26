import type { AddedCatalogue } from "@/features/i18n/catalogue";
import type enDevice from "@/locales/en/device";

const device: AddedCatalogue<typeof enDevice> = {
  strip: {
    color: {
      default: "Standard",
      summary: "{{kelvin}} K · γ {{gamma}} · ×{{saturation}}",
      edit: "Anpassen",
      hint: "Weißpunkt, Tönung und Sättigung, damit die Lichter zueinander passen, und wie dunkel das Bild werden darf, bevor sie ausgehen. Vorerst gilt eine Einstellung für alle, Streifen wie Hue.",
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
      renameHint: "Namen eingeben; Eingabe übernimmt ihn, Esc verwirft ihn. Bleibt das Feld leer, gilt wieder der Name des Geräts.",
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
      switch: "Ist er aus, gibt LumaSync ihn frei, und eine andere App kann ihn nutzen.",
      firmware: "Das Protokoll, das die Firmware des Controllers spricht. Die meisten fertigen Controller und Arduino-Sketche nutzen Adalight. LumaSync v1 ist für Firmware, die für LumaSync geschrieben wurde; sie meldet sich beim Verbinden.",
      chip: "SK6812 RGBW nur für Streifen mit eigener weißer LED wählen. Für WS2812B, WS2811 und andere dreifarbige Streifen gilt WS2812B.",
      speed: "Die Baudrate, mit der der Adalight-Sketch erstellt wurde, meist {{usual}}. Bei jeder anderen bleibt der Streifen dunkel. Unterstützt der Sketch eine höhere, sinkt die Verzögerung, vor allem bei langen Streifen.",
      colorOrder: "Für Streifen mit vertauschten Farben, etwa wenn Rot grün erscheint. „Reihenfolge finden“ ermittelt sie.",
      health: "Prüft, ob der Anschluss da ist, unterstützt wird und sich öffnen lässt, dann, ob die Firmware antwortet. Adalight antwortet nie, daher endet die Prüfung dort am Anschluss; bei einer anderen als der üblichen Geschwindigkeit wartet sie danach noch auf Daten vom Controller.",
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
      notSent: "Das Blinken kam nicht beim Streifen an. Verbindung prüfen und erneut versuchen.",
      busy: "Ein Test oder ein Testbild nutzt gerade die Lichter. Erst stoppen, dann erneut versuchen.",
      failed: "Das Blinken ließ sich nicht starten. Es wurde nichts geändert.",
      help: {
        title: "Was sich prüfen lässt, das Wahrscheinlichste zuerst:",
        ground: "Der Streifen hat ein eigenes 5-V-Netzteil, und dessen Masse ist mit der Masse des Controllers verbunden.",
        data: "Die Datenleitung liegt am Datenpin des Controllers und führt am DIN-Ende in den Streifen (die Pfeile zeigen davon weg).",
        firmware: "Die Firmware-Einstellung unten passt zu dem, was auf dem Controller läuft.",
      },
    },
    firmware: {
      assumed: "Der Controller hat nicht gemeldet, was auf ihm läuft. Der Streifen beginnt daher mit {{profile}}, dem häufigsten Profil.",
      mismatch: "Der Controller meldet {{advertised}}; mit {{chosen}} bleibt der Streifen dunkel.",
      confirm: "Der Controller meldet {{advertised}}. Trotzdem {{chosen}} verwenden? Der Streifen bleibt dunkel, wenn seine Firmware das nicht spricht.",
      confirmYes: "{{chosen}} verwenden",
      cancel: "Abbrechen",
    },
    speed: {
      current: "Geschwindigkeit: {{speed}} Baud",
      inUse: "Die Lichter nutzen diesen Streifen gerade. Leuchtet er, stimmt die Geschwindigkeit.",
    },
    chip: {
      ws2812b: "WS2812B",
      sk6812rgbw: "SK6812 RGBW",
    },
    health: {
      passed: "Alles in Ordnung · {{time}}",
      portWorks: "Der Anschluss funktioniert · {{time}}",
      never: "Noch nicht geprüft",
      inUse: "Die Lichter nutzen diesen Streifen gerade. Erst ausschalten, dann erneut prüfen.",
    },
    add: {
      newAddress: "Neue Adresse",
      newAddressHint: "Hat der Router dem Gerät eine andere Adresse gegeben, hier eingeben. Die Anordnung des Streifens bleibt erhalten.",
      changing: "Name, Anordnung und Einstellungen bleiben, wie sie sind.",
      already: "Dieses Licht ist schon in der Liste.",
      gone: "Nicht mehr da. Einstecken oder erneut suchen.",
      tooMany: "Mehr als 32 Lichter sind nicht möglich.",
      notSaved: "Die Änderung wurde nicht gespeichert. Es wurde nichts geändert.",
      needsSetting: "LumaSync braucht dazu erst noch eine Angabe. Es wurde nichts geändert.",
      hasParts: "Es hat mehrere Lichter. Bitte einzeln aus der Liste hinzufügen.",
      keyNotSaved: "Der Schlüsselbund hat seinen Schlüssel nicht angenommen. Bitte den Schlüsselbund entsperren und erneut versuchen.",
      failed: "Hinzufügen fehlgeschlagen. Es wurde nichts geändert.",
    },
    wledProtocol: "Sendet {{protocol}} an Port {{port}}.",
    ledCountValue: "{{count}} · laut Gerät",
    roomMapFailed: "Der Streifen ließ sich nicht zum Raumplan hinzufügen. „Zum Raumplan hinzufügen“ in seinem Menü versucht es erneut.",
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
      SERIAL_HEALTH_OK: {
        label: "Handshake in Ordnung",
        hint: "Die LumaSync-Firmware hat geantwortet. Antwortzeit und Profil sind bekannt.",
      },
      SERIAL_HEALTH_HANDSHAKE_TIMEOUT: {
        label: "Keine Antwort auf den Handshake",
        hint: "Keine Antwort innerhalb von 2 s. Läuft keine LumaSync-Firmware, in der Zeile „Firmware“ Adalight wählen.",
      },
      SERIAL_HEALTH_IO_ERROR: {
        label: "Verbindung verloren",
        hint: "Die Verbindung zum Streifen brach während der Prüfung ab. Kabel prüfen und die Prüfung wiederholen.",
      },
      SERIAL_HEALTH_VERSION_MISMATCH: {
        label: "Andere Protokollversion",
        hint: "Die Firmware meldet eine Version, die diese App nicht kennt. LumaSync sendet weiter v1; bleibt der Streifen dunkel, nach einer neueren LumaSync-Version suchen.",
      },
      SERIAL_HEALTH_FIRMWARE_MISMATCH: {
        label: "Anderes Firmware-Profil",
        hint: "Der Controller meldet ein anderes Profil als das gewählte. In der Zeile „Firmware“ das gemeldete wählen.",
      },
      SERIAL_HEALTH_PROTOCOL_ERROR: {
        label: "Protokollfehler",
        hint: "Der Controller hat unerwartet geantwortet: Das Kabel ist gestört, oder die Firmware spricht ein älteres oder anderes Protokoll. Ein anderes USB-Kabel probieren oder die Zeile „Firmware“ prüfen.",
      },
      SERIAL_HEALTH_WORKER_PANIC: {
        label: "Funktionsprüfung unerwartet beendet",
        hint: "Die Prüfung wurde nicht fertig. Wiederholen; endet sie wieder so, LumaSync neu starten.",
      },
      LIST_PORTS_FAILED: {
        label: "Serielle Anschlüsse nicht lesbar",
        hint: "Das System hat keine Liste der Anschlüsse geliefert. Prüfen, ob eine andere App sie belegt, dann erneut versuchen.",
      },
      PORT_VISIBLE: {
        label: "Anschluss gefunden",
        hint: "Das System führt den gewählten Anschluss auf.",
      },
      PORT_NOT_FOUND: {
        label: "Anschluss nicht gefunden",
        hint: "Der gewählte Anschluss ist nicht aufgeführt. Kabel prüfen und neu einstecken.",
      },
      PORT_SUPPORTED: {
        label: "Unterstützter Adapter",
        hint: "Der USB-Adapter steht auf der Liste der unterstützten Controller.",
      },
      PORT_UNSUPPORTED: {
        label: "Nicht unterstützter Adapter",
        hint: "Dieser Anschluss ist kein unterstützter USB-Controller. Einen anderen Anschluss wählen.",
      },
      CONNECT_OK: {
        label: "Anschluss geöffnet",
        hint: "Der Anschluss ließ sich öffnen.",
      },
      SERIAL_SPEED_CONFIRMED: {
        label: "Geschwindigkeit bestätigt",
        hint: "Der Controller hat bei dieser Geschwindigkeit geantwortet.",
      },
      SERIAL_SPEED_UNCONFIRMED: {
        label: "Geschwindigkeit nicht bestätigt",
        hint: "Der Controller hat bei dieser Geschwindigkeit nichts gesendet. Viele Adalight-Sketche bleiben stumm; bleibt der Streifen dunkel, die im Sketch eingestellte Geschwindigkeit wählen.",
      },
      CONNECT_FAILED: {
        label: "Anschluss nicht zu öffnen",
        hint: "Kabel neu einstecken und erneut versuchen.",
      },
      CONNECT_INVALID_INPUT: {
        label: "Anschlusseinstellungen abgelehnt",
        hint: "Das System hat den Namen oder die Einstellungen des Anschlusses abgelehnt. Anschluss neu wählen.",
      },
      CONNECT_PERMISSION_DENIED: {
        label: "Keine Berechtigung für den Anschluss",
        hint: "Dieses Benutzerkonto darf den Anschluss nicht öffnen. Unter Linux das Konto zur Gruppe dialout hinzufügen und neu anmelden.",
      },
      CONNECT_TIMEOUT: {
        label: "Öffnen des Anschlusses dauerte zu lange",
        hint: "Das System hat den Anschluss nicht rechtzeitig geöffnet. Kabel neu einstecken und erneut versuchen.",
      },
      CONNECT_IO_ERROR: {
        label: "Der Anschluss ließ sich nicht öffnen",
        hint: "Vielleicht nutzt ihn eine andere App. Diese schließen, das Kabel neu einstecken und erneut versuchen.",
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
      ipRequired: "Die IP-Adresse des WLED-Geräts eingeben, um es zu finden.",
      status: {
        discoveryTimeout: "Unter dieser Adresse antwortet nichts. Prüfen, ob das Gerät eingeschaltet und im selben Netzwerk ist.",
        discoveryUnreachable: "Diese Adresse ist nicht erreichbar. Prüfen, ob das Gerät eingeschaltet und im selben Netzwerk wie dieser Computer ist.",
        bridgeUnreachable: "Das WLED-Gerät ist nicht erreichbar. Prüfen, ob es eingeschaltet und in diesem Netzwerk ist.",
        protocolMismatch: "Unter dieser Adresse antwortet etwas, aber kein WLED-Gerät. Prüfen, ob die IP zum WLED-Controller gehört.",
        ledCountMismatch: "Das Gerät meldet eine andere LED-Anzahl als erwartet.",
        invalidIp: "Diese Adresse ist nicht verwendbar: Die eigene IPv4-Adresse des Geräts eingeben, keine Loopback-, Multicast- oder Broadcast-Adresse.",
        invalidLedCount: "Das WLED-Gerät meldet eine ungültige LED-Anzahl (0).",
        clientBuildFailed: "Der lokale HTTP-Client ließ sich nicht starten.",
        sinkNotStarted: "Vor dem Test das Gerät verbinden.",
        workerFailed: "LumaSync konnte die Anfrage nicht abschließen. Erneut versuchen.",
      },
    },
  },
};

export default device;

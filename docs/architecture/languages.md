# Languages

The app speaks English, Turkish, German and French: the window, the tray, notices, dialogs and errors. How a
text is written, and what each thing is called.

## The pair and the added languages

- **English and Turkish move together.** A key in one and not the other does not compile, fails the parity test
  and fails `check:i18n`.
- **German and French may lag.** A branch that adds or changes a word leaves them alone or writes them, as it
  likes. They are typed `AddedCatalogue`: known keys only, any may be absent, and an absent one reads in English,
  because `i18n.ts` loads English beside them. That is a second file from the local disk, for every added language,
  gaps or not: a flag saying "complete" would have to be kept true by the very branch that adds a word.
- **`check:i18n` fails on what is wrong and lists what is missing.** Wrong is a key the app has not, a placeholder or
  tag that is not the English one's, an empty text, or a loose space before a sign (below). Missing texts, and
  those whose English changed since they were translated, are listed by key. The second comes from
  `scripts/verify/i18n-translated-from.json`, a fingerprint of each English text.
- **Before a release** both lists are worked off, then `node scripts/verify/i18n-keys.mjs --translated` writes the
  fingerprints anew. Run it only after reading every listed text: it takes them all as up to date.
- **The files keep the order of the English ones**, comments included, so a merge and a side by side stay easy.

Another language is a folder under `src/locales/`, a line in each of the three lists in `i18n.ts`, and a line in
`src/locales/index.ts`. Its plural forms may be more than English's two; the check asks for those the language
uses, and i18next picks them. A form for 1 alone may type the number in ("1 LED"); French counts none as one
("0 lampe"), so there `{{count}}` stays, and the check says so. Cyrillic, Greek, Chinese, Japanese and Korean
also need a font the package does not load.

## What the user meets

- **The list in Settings** names each language by its own name, in that order.
- **A first start takes the system's language when it is one of the four** (`languagePolicy.ts`), whatever the
  region, and saves it. Any other system starts in English and names none.
- **An install that never named a language stays in English.** Nobody is asked and nothing moves by itself.
- **The tray** gets its words from the page and keeps them for the next start ([`ui-and-shell.md`](ui-and-shell.md),
  "The tray menu is Rust's"). Rust holds no words but the English ones for the very first start.

## How a text is written

- **Percent sits in the text**, `common:percent` for a bare one: `80%`, `%80`, `80 %`. Numbers go through
  `formatNumber`.
- **A sign that may not begin a line has a no-break space** (U+00A0) before it: `%` in German and French, and in French
  `:` `;` `?` `!` and the inner side of `« »`. The check fails on an ordinary space there.
- **Keys are named as the keyboard of the language prints them**: `common:keys` for Ctrl and Shift (Strg, Umschalt; Ctrl,
  Maj), `roomMap:shortcuts.keys` for the rest. On a Mac the signs stand instead.
- **German addresses nobody.** Neither "Sie" nor "du": buttons and instructions are infinitives ("Kabel prüfen und
  erneut versuchen"), and "your" is left out or becomes "eigene". Quotes are „…“, a dash is – with spaces.
- **French says "vous"** in instructions ("Vérifiez le câble") and the infinitive on buttons ("Enregistrer"). Quotes are
  « … », apostrophes ’, a dash is – with spaces.
- **A German word for a light's state begins with no noun** (`lights:state`): `lowerFirst` puts it inside a line, where a
  noun keeps its capital.
- **What an empty field or a switched-off setting does is a whole clause**: "Bleibt das Feld leer, …", "Ist dies aus, …";
  "Si le champ est vide, …", "Si l’option est désactivée, …". A bare "Leer" or "Vide" goes to the subject after it: "Leer
  steht er auf dem Tisch" has the screen empty. A test refuses it.
- **A name put into a sentence gets no verb where it may be two** ("USB, Hue"): "{{targets}}: Stoppen fehlgeschlagen".
- **A word too long for its place is replaced by a shorter one**, never set smaller. The narrow places: the notice
  line and the word beside a switch in compact, the rail and the first column in Devices, the labels over the
  room dock's fields, and the room's list of shortcuts, whose lines may not wrap.
- **The first step's notice leaves "Welcome" out** in German and French, so that compact shows what to do.

## The words

The Turkish ones are in [`design-language.md`](design-language.md), "One word per thing". Philips Hue, Windows and
macOS are quoted as their makers write them in that language: "Entertainment-Bereich" and "espace de loisirs" are
those of Philips' own help pages. WLED's interface is English, so "Info" and "Sync" stay as they are.

| English | German | French |
|---|---|---|
| light, lights (whatever shines) | Licht, Lichter | lumière |
| light, a single Hue lamp | Lampe | lampe |
| a Hue bulb, by its shape | Leuchtmittel | ampoule |
| house light (one LumaSync does not drive) | normale Lampe | lampe ordinaire |
| strip | Streifen | ruban |
| Hue Bridge, the bridge | Hue Bridge, die Bridge | Hue Bridge, le Bridge |
| entertainment area, area | Entertainment-Bereich, Bereich | espace de loisirs, espace |
| zone (room map) | Zone | zone |
| pair, re-pair | koppeln, neu koppeln | associer, réassocier |
| Off, Ambilight, Solid, Effect | Aus, Ambilight, Farbe, Effekt | Éteint, Ambilight, Fixe, Effet |
| solid colour | feste Farbe | couleur fixe |
| scene | Szene | scène |
| Go back (Hue, when off) | Wie vorher | Comme avant |
| brightness, saturation, response | Helligkeit, Sättigung, Reaktion | luminosité, saturation, réaction |
| Blink | Blinken lassen | Faire clignoter |
| Find order | Reihenfolge finden | Trouver l’ordre |
| LED setup | LED-Einrichtung | configuration des LED |
| layout (of the LEDs) | Anordnung | disposition |
| edge, stand gap | Kante, Standfußlücke | bord, espace du pied |
| controller, firmware | Controller, Firmware | contrôleur, firmware |
| health check | Funktionsprüfung | vérification |
| port | Anschluss | port |
| screen | Bildschirm | écran |
| screen capture | Bildschirmaufnahme | capture de l’écran |
| test picture | Testbild | image de test |
| room map | Raumplan | plan de la pièce |
| room-aware | Raumanpassung | adapté à la pièce |
| outputs | Ausgänge | sorties |
| notice (in the window) | Hinweis | avis |
| compact window, full window | kompaktes, großes Fenster | fenêtre compacte, grande fenêtre |
| Try again, Check again | Erneut versuchen, Erneut prüfen | Réessayer, Revérifier |
| Forget (a strip, a bridge) | Entfernen | Oublier |
| Delete, Remove | Löschen, Entfernen | Supprimer, Retirer |
| sleep (of the computer) | Standby | veille |
| notification area, menu bar | Infobereich, Menüleiste | zone de notification, barre des menus |
| log | Protokoll | journal |

Out of the window, the release notes' lines, the guides, the website and the Windows installer stay English.

# Design language

What every surface looks like and the accessibility and i18n contract it keeps. The palette is one
deliberate dark theme; the rules below are the ones a new component breaks without anything
failing, so most of them are review responsibilities rather than tests.

The window's shape, the two UI modes and the shared control primitives are in
[`ui-and-shell.md`](ui-and-shell.md); i18n key rules and error parsing are in
[`contracts-and-state.md`](contracts-and-state.md). This file does not repeat them.

## Decisions

**One palette: amber dark (Rev 07), dark-only.** The tokens are the `--lm-*` custom properties in
`src/styles/tokens.css`; read the values there. `:root` sets `color-scheme: dark` so native controls
take the dark system look whatever the OS says, and there is no light variant. `theme.css` gives the
colour tokens Tailwind names (`text-ink`, `bg-panel-2`, `border-line-2`, `ring-amber/60`), and a
component uses those names or the `lm-*` classes — never a hex, never the arbitrary
`[var(--lm-*)]` form where a name exists. `bun run verify:design-tokens`
(`scripts/verify/design-tokens.mjs`, in `check:all`) enforces all three: every bare `var(--lm-*)`
must resolve, no arbitrary form where a named utility exists, and the raw-hex count in `src/` may
only fall (`scripts/verify/hex-literal-baseline.txt`). The hex that remains is SVG and canvas art,
zone identity data and LED test-pattern swatches.

**Chrome is amber in every mode; there is no dynamic accent.** A per-mode accent layer
(`useAccentTheme`, `--accent-color`) was orphaned by a redesign and removed in #358. Where a surface
shows the user's live colour — the Solid stage and its swatches — it reads that colour from its own
state (`useSolidColorDraft` carries the drag draft), not from a global variable. Bringing a global
accent back is a design decision, not a refactor.

**Zone colours are data, not chrome.** `--lm-zone-1..6` identify room-map zones and object types
(`room-map/model/zoneColor.ts`); USB strips map to `--lm-zone-6`, a cyan. Those are not a legacy palette to migrate.

**The old palette is gone.** Raw Tailwind `zinc-*`, slate and palette colours are in no component; nothing new
starts on them, and there is no third palette beside the tokens and the zone colours.

**No component or icon library.** Tailwind 4, the `lm-*` classes and `src/shared/ui/` only. Icons
are hand-drawn inline SVG in `src/shared/ui/icons.tsx` (`stroke="currentColor"`, `fill="none"`); an
icon used in more than one place goes there, a single-use one may stay inline beside its caller.
Four rules for a drawing:

1. Draw on a 16 grid; a mark of 12 px or less, on a 12 grid.
2. Icons side by side have the same line weight on screen: about 1.2 to 1.4 px at 14 to 16 px.
3. One drawing, one meaning on a screen. The sun is Solid's, so daylight in the room is a sun on the
   horizon and the title bar carries only the wordmark. An explanation is always ⓘ (`IconInfo`).
4. A character the app's font lacks is drawn, not typed: each system lends its own (`IconOpenExternal`).
   A typed `›` after a word is text and is fine.

**A brand is its name and our drawing.** Lights of other makers stand by their plain name in the app's own type, beside
a drawing of what such a light is: a strip, a bulb, panels, a string (`setup/ui/brandDrawings.tsx`, `drawings.tsx`). No
logo, no brand colour or typeface, no product picture and no badge that reads as an approval: those are their owners',
and the name is enough to say what the app works with.

**Compact is a separate layout, not a narrow full.** `SettingsLayout` renders `LightsCompact`
(`features/lights/ui/`) in compact mode, so a control added only to a full-mode section does
not exist for a compact user. Decide which mode it belongs to; do not assume it appears in both.

**The interface is direct and quiet, not corporate.** What the maintainer asked for, settled while
rebuilding LED Setup; apply it to every new screen:

- **Work on the thing itself.** Edit where the object is drawn (numbers on the canvas edges, × and +
  on the edge) rather than in a form of labelled rows beside it.
- **Few words.** No uppercase or monospace captions, no explanatory
  sentences on screen: values, short names and buttons. An explanation goes in one ⓘ, in plain
  sentence case, a line or two. In a panel the names stand on the left with their ⓘ, the controls on the right edge, and
  what does something is a filled button with its mark, whose word says what comes of it ("New room from a template…").
  The room's panel had five small sentences between grey words to press, and nobody could say which was which.
  Why a menu's items are off stands under them in the menu (`Menu`'s `note`), not on the page.
- **A value whose name the eye cannot supply carries it, small, over it.** There were to be no labels
  above controls, and on LED Setup, where the number stands on the edge it counts, there are none. In
  the room map's dock the numbers stand away from what they measure, and a letter or a glyph for each
  was a code to learn: the maintainer could not tell a height from an axis. There each value has its
  name over it, 11 px in `--lm-ink-dim`, starting where the value does.
- **No enterprise chrome.** No left-border accent on rows, no button stack in the bottom-right, no
  "card of rows". Actions live in one place close to the work (LED Setup's floating dock).
- **Nothing moves under the pointer.** Controls that change label or state keep a fixed width; a
  control that is not needed yet keeps its place instead of shifting the others, and never leaves an
  empty hole — a state it can show instead (the save capsule's "✓ Saved").
- **A screen opens on its stored values.** A control never renders a default and then slides to
  the real value when a read comes back. A stored preference comes from the preferences store
  (`persistence/preferences.ts`), read at boot before the first render; a value only the OS or a
  device knows keeps its place empty until the first answer and is remembered for the session
  (launch at login in Settings; LED Setup's display list, which a page with nothing true to draw
  yet waits for rather than drawing a guess).
- **Opening a page is not a change.** What mounts as a page opens is already in place; entrances
  answer something happening on it (an edge switched on, LED #1 moved), not the visit. LED Setup
  opened with seven animations at once before this was a rule.
- **Typing applies.** A field applies on leaving it, not only on Enter; Esc and out-of-range put the
  old value back.
- **Realistic limits.** Bounds come from the hardware (LED density per metre, screen size), not from
  the backend's safety ceiling.
- **One accent at rest.** Amber marks what to do next: at rest only the primary action (and the
  marker the canvas shares) is amber; secondary controls are grey and warm up on hover. A passive
  state reads as text, not as a framed disabled button; its frame and fill arrive with the state that
  needs them. No surface inside a surface — separators group, a tint appears only on hover.
- **Values at rest, controls on intent.** At rest a screen shows values; the controls that change
  them (− + ⛓ × beside a count, where LED #1 can go, adding a stand) appear on hover or focus of the
  thing they act on, and what they act on lights while the rest steps back. A value's controls open
  on the value itself, not on a wider area around it: opened from an edge, a count's controls
  covered the very LED the pointer was there to pick, and hidden controls must not catch the pointer.
  What waits for the pointer waits near the thing it acts on, not anywhere on a large stage: LED
  Setup's rings once answered the whole stage, which runs up under the display picker, so its list
  opening and closing over them blinked them on and off. They come with a short wait and go with a
  longer one, so a pointer passing through does not blink them either.
- **Whatever answers a click shows the pointer.** `base.css` gives it to every control and role, so a
  component does not set it; it sets only a cursor that says more (grab, resize, not-allowed). LED
  Setup's counts once set a text cursor because a click turns them into a field — the field shows
  that itself, and until then they read as not clickable. A click on a backdrop or a canvas's empty
  ground is not a control and keeps the arrow.
- **Where values, actions and facts share a row, each has a look of its own, at rest.** A value to
  change is a quiet box, an action a filled button, a fact plain text (the room map's cards,
  `room-map.md`). "Values at rest" holds where the value is on the thing itself; in a row of ten with
  no frames, nobody could say which to press.
- **A value that opens a list looks like one at rest.** A quiet box with a chevron that turns while
  the list is open, as LED Setup's display. The strip's colour order first showed as bare "RGB"
  beside its label, and read as plain text: nothing said it could be changed. In a row of settings
  the box sits on the right with the other choices; left beside the label it read as out of place
  next to the firmware and chip rows' segmented choices.
- **Light and fast.** Static canvas, one delegated listener, memoised geometry, hover through CSS on
  a data attribute rather than a render; performance is a requirement, not a polish step. No
  `filter`, `backdrop-filter` or `will-change` held at rest on a window-sized surface: each is
  redrawn on every frame of a resize (the title bar's blur and the shell's resting `blur(0px)` made
  the zoom stutter). Apply them only while the motion that needs them runs.
- **Motion runs on `transform` and `opacity`**, which keep moving while the main thread is busy;
  `width`, `height`, `left`/`right` and a colour's alpha freeze behind a long task and then jump (in
  this webview, a third of the travel in one frame behind 150 ms), so they animate only where the
  layout itself has to move.
- **Something that opens does not push.** A question or a list that appears from a control floats
  over the page (`Popover`) rather than opening a panel that moves the rows below it; the beta
  channel's confirmation started inline and moved to a popover for that reason. Pressing the
  control that opened it closes it again. A yes/no a control asks is a `ConfirmPopover` beside it —
  from a "…" item, `Menu`'s `confirm` puts it beside "…" — with sentence-case row buttons, the answer
  amber (red for a letting-go, which starts on Cancel). The centred `ConfirmDialog` is only for a
  question nothing on screen asked, such as leaving LED Setup with an unsaved layout: the Hue
  channel pull asked through it, with the old uppercase mono buttons, and read as another app's
  dialog over the page. A popover moves with its control while the page scrolls or the window is resized,
  and closes once the control has left its scroller. It opens on the side it asks for unless it would run off the window
  there and fits on the other: a colour-order list opened below a row near the foot of the window
  was cut off by it.
- **Before building, show options.** Two or three directions with a sketch each, a recommendation,
  then build; iterate on the running app with hot reload.

**The 3D room is the exception, on the maintainer's word.** Inside the room view's canvas — its
scene, its lighting, its scene moods, its camera and light motion — the target is expressive: lamps
that bloom and light the room, coloured spill, a camera that travels to what was picked. "Quiet"
and "motion is small" below hold for the chrome around it (the dock, the face switch, the
controls), not for the room itself.

**Motion is small, light and answers a change.** The maintainer's taste, stated plainly: tiny,
sweet micro-animations, never big ones and never a loop on a button. Each one shows what just
changed and is gone in about a quarter of a second. The patterns are components — reach for them
before writing a transition by hand: `StateSwap`, `PageSwap`, `SpinSwap`, `StageSwap`, `TickWord`,
`Popover`, `PickerList`, `Menu`, `SwatchRow` and `Reveal` in `src/shared/ui/`, and LED Setup's dock parts (`NumberField`, `CommitCapsule`,
`AsyncToggle` in `features/calibration/ui/dock/`, feature-agnostic, promoted on a second use — all but
`NumberField`, as the room's number field behaves differently):

- **State swap:** both states stay mounted in a fixed-size box and crossfade with a few pixels of
  travel; nothing around them moves (the LED Setup save capsule, "Saved" ⇄ "↶ | Save").
- **A busy word stays long enough to read.** Once "Checking…", "Refreshing…" or "Taking…" shows, it
  stays at least 600 ms (`useHeldFlag`), however fast the answer: a LAN call answers in a few
  hundred ms and the label flashed and came back. A re-read of something already on screen keeps
  what it shows rather than swapping in a loading word; only what was never read says it is
  loading (Hue's Channels row flipped to "Loading" on every Revalidate).
- **Pass, don't blink:** the leaving item keeps moving while it fades (~.2 s), the arriving one
  follows ~40 ms later (~.26–.32 s). They cross in different places, so there is no pile-up and no
  blank moment — a longer gap reads as a flicker (the first-LED name paging with ‹ ›, the direction
  arrow spinning the new way).
- **Land, don't slide:** a mark that moves reappears where it now is with a small scale-in and a
  one-shot ripple, rather than travelling across the stage.
- **Tick:** a number that changes nudges in by ~3 px, and a word that says how something is comes in the
  same way (`TickWord`); a number moving inside the same sentence only updates.
- **A pane that gives way to another passes on** (`StageSwap`): the old one leaves as a still copy, so
  nothing in it runs twice. A scroller around one says `overflow: hidden auto`, or the few pixels of
  travel flash a sideways scrollbar.
- **A slider holds the user's value until the value given back catches up.** A drag commits faster
  than the lights answer (retunes are coalesced), so what comes back meanwhile is behind the pointer;
  taken as it came, it pulled the thumb back and shook the readout. `RangeRow` keeps the user's
  value while the pointer is down and until the prop equals it (or ~1.2 s after the last move), and
  a readout given as a function follows that value rather than the prop. Every stage slider is a
  `RangeRow` — Solid's temperature included, through its `track` — so this lives in one place.
- **A value set from outside glides; a drag does not.** A stage slider (`RangeRow`) whose value
  changes under it — another effect's default, a scene applied — eases its thumb and fill there and
  ticks its readout and a new name in; the value the user is dragging follows the pointer untouched.
  The glide is React state for its quarter second, not a write to the input: React puts a
  controlled input back on any render in between, which showed as a one-frame jump to the end.
- **What leaves, leaves in place:** a row that goes when the rows around it change (an effect's
  setting it no longer has) fades out where it stood while the others slide over it — `useFlip`'s
  `exits`, an inert, unnamed copy — instead of vanishing and letting the rest jump.
- **Morph a change of shape:** when what is drawn changes proportion (LED Setup's monitor on a
  display switch), it eases from the old shape to the new with a transform (FLIP), and what cannot
  morph (an SVG path — WebKit does not animate `d`) steps out and draws again once it has landed.
- **A hover highlight never flickers:** its target is one continuous area (LED Setup's edge band, not
  the gaps between LEDs), and leaving it waits a beat (~90 ms) so a pointer grazing past does not
  dim and brighten everything around it.
- **One or two things per gesture,** near where the eye already is; the canvas reacting counts as one.
  Long travel across the screen is out (a pick "flying" 80 px into its control was tried and removed).
- **Motion says where it came from:** ‹ › page sideways, a pick from a list that opens above drops in
  from above, a list grows out of the control that opened it (its notch is the scale origin).
- **What arrives with motion leaves with it.** Something that eases in and is then unmounted at
  once has no exit; keep it mounted for its exit (`Popover`'s closing state) or leave it mounted and
  transition it both ways. A row that leaves a list (a port unplugged, a bridge paired) is the same
  case: `RevealList` and the rail keep it where it stood, closing, until it has gone
  (`Reveal/useLeavingItems.ts`); mapped straight from the array it vanished in one frame. What a
  popover says leaves with it too: content cleared as it closes shrank it to an empty strip.
- A persistent state is a static cue (a soft halo, a filled dot), not a pulse. Timing comes from the
  motion tokens in `tokens.css` (`--lm-ease-out`, `--lm-ease-leave`, `--lm-ease-land`,
  `--lm-dur-quick/base/slow`, `--lm-dur-follow`), not raw values; direction goes in class names, not
  CSS variables inside keyframes (WebKit is unreliable with those).

## Accessibility

**Focus is an amber ring on `:focus-visible`.** The `--lm-focus-ring`, `-inset` and `-soft` tokens
are box-shadows, so a ring never shifts layout; the utility form is
`focus-visible:ring-2 focus-visible:ring-amber/60`. A button or canvas that shows a ring on every mouse click is wrong — `:focus` is for
text fields, where the browser treats click focus as visible anyway. A ring painted on an element
that opaque children cover is invisible: the room-map editor draws its ring on a `::after` above
them for that reason. That ring keys off a Tab landing on the editor (`data-tabbed`), not
`:focus-visible`: WebKit counted the focus an action hands back to the editor as visible and ringed
the whole room after a shortcut or a drop.

**Text clears 4.5:1 on the page.** `--lm-ink-faint` is the quietest text colour, used for captions,
inactive tabs and the outputs' second lines; it was `#4d5564`, 2.7:1, until an audit read it as unreadable and
it rose to `#737c8c`. A colour quieter than that is for borders and marks, never for words.

**32 px is the tap-target floor**, for every clickable element. `IconButton` guarantees it and a
name; a hand-rolled control has to guarantee both itself.

**Colour is never the only signal.** A status pairs its colour with text or a shape — the notice and
`Callout` tone dots differ in shape (disc, diamond, ring, square) so they survive forced colours.

**Every animation carries its own reduced-motion guard**, and every chrome surface its own
`@media (forced-colors: active)` rule, in the stylesheet of the component that animates or draws it (Tailwind's
`motion-reduce:` is the inline form). The guard is a `:root[data-reduced-motion]` selector (`:global(…)` in a
CSS Module), never `@media (prefers-reduced-motion)`: Settings → Appearance "Reduce motion" has to switch it
on, and a media query only answers the OS. `applyReducedMotion` (`shared/lib/motion.ts`) keeps the attribute
on the Settings choice or the OS request in every window, set from the boot read before the first render;
`prefersReducedMotion()` reads it for motion driven from JavaScript, and `motion-reduce:` is redefined on it in
`styles.css`. `stylesheetSanity.test.ts` fails on a media-query guard and on a transition or animation in a
stylesheet with no guard; motion driven from JavaScript is not checked, and forced colours can only be
verified by hand on Windows. A component that drops the old content on `animationend` asks
`prefersReducedMotion()` first, since no animation then ends.

**A modal dialog is `role="dialog"` + `aria-modal="true"` + `aria-labelledby`, with
`useDialogFocus`** (`src/shared/lib/`) trapping focus, closing on Escape through `onClose`, and
returning focus on close — or it is a `ConfirmDialog`, which does all of that. `aria-modal` without
the trap is worse than neither: assistive technology treats the background as inert while Tab still
walks into it. A popover that does not block (the shared `Popover` as a `dialog`, the room-map shortcut list)
says `aria-modal="false"`. A scrim starts at `var(--lm-titlebar-h)`, never `inset: 0`: covering the
title bar takes the drag region and the window controls with it (`modalScrimLayering.test.ts`).
What the trap cannot reach asks `isModalOpen()` (`src/shared/lib/modalOpen.ts`), which `useDialogFocus`
counts: the app-wide shortcuts, the zoom keys, and the title bar's tabs and mode toggle. It
dims with `--lm-scrim`: the three modals had drifted to three depths.

**Live regions are `polite`.** The one `assertive` region is the error boundary's fallback.

## i18n in components

**Every user-facing string goes through `t()`**, EN and TR in the same change; rich text uses
`<Trans>` (`OutputsRail`), never concatenation, and a count uses i18next plural keys
(`key_one` / `key_other` with `{ count }`), never a ternary in code.

**Parity cannot see a hardcoded literal.** An English string written straight into JSX has no key in
either locale, so the parity test and `check:i18n` both pass while a Turkish user sees English
inside Turkish chrome — the room-map rename dialog and the status-bar key hints shipped that way.
Catching it is review's job; no gate can.

**One word per thing, in every language.** The German and French words are in
[`languages.md`](languages.md). A first-time audit found the same act called Flash,
Identify, Tanıt and Tanımla on four screens, and "output", "calibration" and "frames" in sentences
a user reads. The words, settled 2026-10:

| Thing | EN | TR |
|---|---|---|
| A light strip, USB or WLED | strip | şerit |
| What lights at all (strips and Hue) | light, lights | ışık, ışıklar |
| Making a real light show itself | Blink | Yanıp söndür |
| Working out a strip's colour order | Find order | Sırayı bul |
| Counting the LEDs on each edge | LED setup (the screen: LED Setup) | LED kurulumu |
| The controller's program | firmware | bellenim |
| Philips' hub | Hue Bridge | Hue Bridge |
| A Hue streaming group | entertainment area | eğlence alanı |

"Output", "calibration", "frames" and "worker" stay in code. English is British ("colour"),
sentence case everywhere except the tray menu, which follows the platform's title-case menus.

**The global error boundary's hardcoded English is deliberate.** It can fire before i18next has
loaded, so it carries fallback copy for that case; everywhere else it is localised.

## Errors and shortcuts

**A swallowed error is gone for good.** `main.tsx` bridges `console.*` into the Rust log sink, so a
logged failure survives in the user's log file and a dropped one leaves nothing to diagnose (the
rule itself is in [`contracts-and-state.md`](contracts-and-state.md)). No lint catches an empty
`catch`. The binding-less ones left in `src/` each carry a comment saying why ignoring is correct;
a new one needs the same, and `rg -nU "catch\s*\{" src` finds them where a one-line grep misses
multi-line blocks.

**Every window is wrapped in an error boundary at its root** (`renderRoot` in `main.tsx`):
`GlobalErrorBoundaryWithI18n`, which logs and offers a real process relaunch, or `TwinErrorBoundary`
for the twin overlay and the preview scene window, both full-display ([`ui-and-shell.md`](ui-and-shell.md)). A new window goes through the
same function. The boundary reaches Tauri only through `platform/platformApi.ts` and
`shell/launchApi.ts`, which import nothing but `shared/`: the fallback has to render when a feature
module is what threw, so no bridge it uses may pull feature code in.

**No false affordances.** A global shortcut is declared once in `KEYBIND_REGISTRY`
(`shared/contracts/shell.ts`); `useGlobalKeybinds` handles it and `ModeStrip` and Settings → Help draw
their badges from the same entry, so a badge cannot outlive its handler — before that hook the badges
were decorative. The mode digits match on `event.code`, because on a Turkish layout `Alt+1` produces `¡`
in `event.key`; the settings comma matches on `event.key`, because the key that prints a comma there is
not the one `event.code` calls `Comma`. A field that takes text swallows the key, so a rename field is
not a mode switch; a slider does not, since it keeps focus after a drag. The room-map editor's shortcut
list is its own. Its letters (`Z`, `D`, `R`) are read through `shared/lib/pressedLetter.ts`: the letter the
key prints, since `event.code` names a place on a US keyboard, where German, French and Turkish F keep
another letter. The place decides only on a layout that prints no Latin letter there. ⌘0 takes the key
marked 0 with or without Shift, which French needs for a digit.

**The error screen says what happened in a line and offers one thing to do.** Restart is its one
amber; Report opens a prefilled issue in the browser with the version, the OS and the error cut
short (nothing is sent — the user reads and submits it, or closes the tab), and the log folder and
a copy of the error sit beside it as quiet links, with the raw stack behind "Details". It was a
card of four buttons and a paragraph naming each of them. On Windows and Linux the main window's own
minimise and close are gone with the title bar that crashed, so the screen draws the two itself, from
nothing the crashed tree could have broken; the bar over the preview has no such permission and gets none.

## Gotchas

- **An undefined custom property fails silently.** The declaration is dropped and the element renders unstyled — the room-map zoom controls once lost their focus ring this way. `verify:design-tokens` catches the bare form; the story is in [`testing-and-verification.md`](testing-and-verification.md#the-quietest-failure-css-has).
- **`var(--lm-x, fallback)` passes the gate on purpose, except on a `:root` token.** A fallback is how a property set inline at runtime (`--lm-fill`) says "undefined here is intended". On a `:root` token it can never be used and drifts from the real value, so it fails.
- **A utility always beats an `lm-*` rule**, whatever the selector's specificity, because of the stylesheet layer order — see "Stylesheet layers" in [`ui-and-shell.md`](ui-and-shell.md).

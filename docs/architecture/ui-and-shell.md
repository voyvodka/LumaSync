# Window, tray, and UI shell

How the application presents itself. The shape here is a deliberate product decision, not a
framework default, and several things that look like oversights are the decision working.

## Decisions

**Tray-first.** The window is a place you visit, not where the app lives. Closing it hides to the
tray rather than quitting; day-to-day operation is switching mode, scene and brightness from the tray
menu, and on Windows from compact beside the icon. A change that assumes the window is always open is working against this.

**The tray menu is Rust's** (`src-tauri/src/tray/`). It has to be right with the window hidden, before the
page has loaded, after a reload and while the page is dead, so Rust writes its lines itself, from what it
knows: the lighting snapshot, the retune store (`tray_looks`), and the two settings it follows as they are
saved (`note_saved`: `lastLitKind`, `lightingIntensityPreset`). `menu.rs` turns those facts into lines and is
plain data, `items.rs` holds the native items, `texts.rs` the words, `trouble.rs` when something is wrong.

- *The page hands over what only it knows*: the words (`update_tray_labels`, with `{{…}}` left in for Rust
  to fill), the modes its own buttons have disabled, whether there is a light to show on the screen, what it
  calls each light and whose page is open, and the scenes, ready to play (`update_tray_scenes`). The languages stay the frontend's: Rust has no list of its own but
  `trayTextsFallback.json`, for the first start of all, which a test holds to the English catalogue.
- *The last words and scenes are kept* in `ShellState.trayMenu`, so a login start, which shows no window,
  speaks the user's language and has their scenes at once. Written only when they change.
- *A page that reloads takes its disabled modes with it* (`page_leaves`); until the next one speaks, the
  transaction's gates answer. The scenes are pushed only once the stored list is read, or the seeded one
  standing in for it would take the place of the kept one.
- *The first line adds "(Update Available)"* from what the last check came to (`commands/updater.rs`), which Rust
  holds for the install. It is no dot: nothing is wrong.
- *One line turns the lights off or on, and does what stood there when the menu opened.* It says "off" as
  soon as something runs or is starting, since Off is what ends a start that waits on the bridge; "on"
  brings back `lastLitKind`, as Lights' power button does. The state can turn while the menu is open, so a
  menu that is open is not redrawn, and a press is read against the menu as it opened (`Desk::pressed`), the
  scenes in it too: they are pressed by their place and looked up by id. The system says when it opens and
  closes: Windows sends `WM_ENTERMENULOOP` and `WM_EXITMENULOOP` to the icon's hidden window (`open.rs`),
  macOS posts `NSMenuDidBeginTracking` and its end. Linux says nothing: the desktop draws the menu from what
  it is sent and follows each change at once, so there a press does what was drawn last.
- *Only a line that reads differently is touched* (`changes`), and nothing is polled: every publish and every
  save comes by. A press ticks and unticks its own line natively whatever comes of it, so it puts every tick
  back.
- *`muda` belongs to the main thread.* A menu call from another thread blocks until the main thread runs it,
  and a quit can hold that thread while a transaction still publishes. So a change is noted under a lock and
  the draw is posted, never waited on; a draw takes the newest facts, so their order does not matter.
- *A name cannot break its line* (`menu_line`): `&` would underline the next letter and is doubled, a tab
  would start the shortcut column, and a line break or a change of writing direction runs into the
  neighbours. A name is cut at 40 letters.
- *The brackets say what a press brings*: Solid's colour by the name a scene of it would have, the effect by
  its own. The name of a colour and which scene is the running one are worked out in both languages, and a
  parity file holds each pair together (`colourName.parity.json`, `activeScene.parity.json`).
- *The icon says the mode and the brightness on hover*, on Windows and macOS. "Lights off" is only said of
  lights the user turned off, or an app keeps off: after a fault it says the fault.
- *The icon is the app's own and says nothing of the lights*: the text on hover and the menu do. Whether a light is
  lit comes from the list of lights (`follow_lights`, told where the main window is), not from the mode: a mode can run
  on with its last light gone, and a test picture lights the strip over Off. Windows makes its bar anew after Explorer broke off, and later
  than an app that starts at login; whatever was said in between never reached it, so the icon and its text
  are said again then, and when the main display takes another scale (`Heard::BarChanged`). A word on Windows'
  colours is another matter (`Heard::BarColoured`): it comes several times for each change, and for the apps'
  colours too, so only a dot the taskbar's colour is now wrong for is drawn again
  ([`build-and-release.md`](build-and-release.md), "The icons are drawn per size"). These draws run inside the
  icon's window procedure. That is safe: `Shell_NotifyIconW` handles no message another thread sends while it
  waits for Explorer (measured on Windows 11), so no draw starts within a draw.
- *Under the light of an app* the brackets still name the user's own colour and effect, which a press brings, the
  percent and the ticked scene are the run's, and the tooltip's first line adds "for the open app", by `forApp` in
  the snapshot. The menu has no line for it ([`app-light.md`](app-light.md), "The page").
- *A test picture is said as what it is, and no mode is ticked*, as in the windows: the lights show the picture
  and not the mode under it. The tooltip reads "Test picture", over Off too, where "lights off" would be
  false, and the on/off line says "off", which ends it. While it is still on its way the mode
  under it runs and is said, but "off" is offered already. The brightness line keeps the mode's value, which is
  what a step changes.

**The line that says what is wrong** stands second in the tray's menu while something is, and nowhere else.
There is no line for "all is well": the tick, the icon and the tooltip say that. It names one light and how it
is, or counts them, and a press leads to where it is put right. The dot on the icon and the second line of the
tooltip go with it.

- *How a light is comes from the list of lights* (`contracts-and-state.md`), never from a rule of the tray's own.
  `trouble.rs` decides only which of it concerns the user now, and is told the time, so every case is a row of a
  table in `trouble_tests.rs`. The words are the windows' (`lightViewOf`; `trayWords.parity.json` holds the two
  together), but for a light that is not reached: "not connected", not "unreachable" or "connecting". While the
  window is hidden and Hue is not live nobody asks the bridge, so "unreachable" could be an hour old, and "not
  connected" stays true: LumaSync still is not. The page behind the line asks again and says more.
- *A light is named only where somebody wanted its light*: it is on, and the mode runs, or the last choice failed,
  or the mode ended by itself. The user's own Off clears the line, and a strip pulled out with the lights off
  raises none. A light the user let go of (`isLetGo`) is nobody's trouble here, though the window says "not
  connected" of it: another WLED device was connected in its place, and a dot for that would never go.
- *A drop that heals within ten seconds is not said* (`SETTLES_IN`). A choice that failed is explained at once.
- *With nothing running the line goes* with the next choice, when that light's page is opened (the page says which
  one is, `TrayLabels.openLight`; a press on the line counts too), when the light is there again, and for Hue
  and a WLED device after ten minutes (`NOBODY_ASKS_AFTER`), since nobody has asked them meanwhile. A strip's
  port is watched all the time, so its line may stand. While a mode runs none of this applies: the light is
  asked for, and the line is true.
- *A light that is switched off raises nothing*, neither a line nor a dot nor a message, and switching off the last one
  is as good as an Off. One that is switched on in its place and is not there is said at once, since nothing runs then.
- *A screen that is off is waited for, not a fault*: the line says so and leads to choosing another,
  and there is no dot. Neither is there one for "No light connected", which only says why every mode is grey, and
  for "LED setup needed", of a light that takes nothing until somebody says how many LEDs it has: nothing broke,
  so it is not counted with what did either. A strip without a layout is lit in one colour, and the menu says nothing of it. Only a press that has just failed for it brings the dot. The page's word
  that there is a light (`hasALight`) keeps the second one away while its row is still on the way.
- *A launch that lights nothing for want of a strip says nothing here*, as it says nothing anywhere: nobody chose
  just now. One that gave Hue up, or never saw the screen, is said, since the window has a notice for it too.
  So is a strip that did not come back after a lock or a sleep, once the wait for it is over: the lights are off
  for want of it then, and "lights off" is only said of lights the user turned off.
- *A room that goes dark by itself is told by the system*, when nothing came back within the same ten seconds
  (`Watch::went_dark`): the last strip or Hue lost, or a screen capture nothing tries for any more. Rust sends it,
  so it comes with the page dead too, and only while the main window is not on screen. Once for each time, and
  not at all for one of several lights (the dot is enough), a screen that is off, the user's Off, a lock, an
  app that closed or keeps the lights off, or a choice that failed, which has a message of its own
  (`lighting-transaction.md`, "Every choice's answer rides the snapshot"). "By itself" is worked out from what
  the snapshot says: a mode that is off with no answer to anybody, and either a strip that was unplugged or
  nobody away and no app's light before it that has been let go of. Nobody is told while they are away: where
  the lights stay on for a lock, what went out behind it is told ten seconds after the return, unless it came back
  by then. The return reaches the tray on its own (`follow_away`), since no lights change with it. Lights that were
  put out for the lock and stay dark for want of their strip are told the same way, but only once the wait for it is
  over (`Watch::put_out`): it is not there, or it is listed and does not start.
- *The light of an app is one like any other here*: what it lacks is said while it runs, and it is told when it
  ends by itself. The app's end and the lights it keeps off are as good as the user's Off. One that did not start
  is said in its row in Settings alone ([`app-light.md`](app-light.md), "The page").
- *A press shows the window and sends it on* (`SHELL_EVENTS.GO_TO`, `useTrayPlace`). The page goes there as its
  own links do, so from compact it is an errand and the next launch opens what it opened before, an unsaved
  draft asks first, and a dead page still leaves a window.

**Two window modes with their own sizes.** `UI_MODE_SIZES` and `UI_MODE_MIN_SIZES` in
`src/shared/contracts/shell.ts`: full 900×620 (minimum 800×560), compact 320×480 (minimum
320×460, the same in the window configs' `minWidth` and `minHeight`). Compact is a real target, not a responsive afterthought — anything added has to survive
320 pixels of width.

**Interface size grows the content, never the title bar, and changes behind a fade.** Settings →
Interface size is the webview's own zoom, and the frame grows by the same factor so the layout
keeps its design viewport. The zoom grows everything the webview draws, but the macOS window
buttons the bar lines up with are native and stay put, so at 125 % the bar outgrew them: `useUiZoom`
keeps `--lm-chrome-scale` (100 / size) on `:root`, the bar takes it as CSS `zoom`, and
`--lm-titlebar-h` multiplies by it, so the content offset and every modal scrim follow. A change
runs through `useUIMode`'s three phases, like a compact/full switch: the content fades out, the
main webview is zoomed from the frontend (`setZoom`) with the counter-scale set right after it and
the frame refitted, then the content fades in. Rust zooms the main webview only at boot, before
the page loads. When Rust also zoomed the main window after the write, and the variable changed on the
preference, the bar and the page reflowed in sight a few frames apart — the flicker this replaced. What is set
on the real screen keeps its window at 100 %, since the picture under it has no zoom, and scales its bar alone.

**Font faces are hand-declared, not `@fontsource/*` imports, and `font-display` is `block`.**
`src/fonts.css`. Every `@fontsource` bundle ships `swap`, and a `@font-face` descriptor can't be
overridden after the fact — `swap` paints a metrically-unrelated fallback first and reflows when the
woff2 lands, and this app opens a webview per calibration overlay and for what is set on the
screen, so the same reflow would repeat on every one of them. `block` is correct because the
woff2 is bundled and served over the local asset protocol, well inside the block period, so text
paints once already in the right face. `optional` was rejected — it permanently drops a window to
the fallback face on a cold-launch miss, which is worse than the bounded wait `block` accepts.

**Per-window bundles.** Every window loads the same `index.html`, so everything `main.tsx` imports
statically is parsed by the main window and by the windows over the real screen. The
entry holds only React, i18next, the console bridge, the error boundaries, and the label switch;
each window's root (`App`, `OnScreenApp`, `PictureApp`) is a dynamic `import()` started
before the language read, so the chunk and the shell-state IPC load in parallel rather than one
after the other. Inside the main window, the full-only sections — `CalibrationPage` (through
`calibration/ui/CalibrationPanel`), `DevicesPage`, `RoomMapSurface` (the room map) and
`SettingsPage` — are split out through `preloadableComponent` (`src/shared/lib/`). Compact mode
never renders them, so it never fetches them; full mode warms them all on idle after it paints, so
a tab switch rarely meets the blank `SectionPlaceholder`. The map opens on the room, so its
Edit face (`RoomMapEditor`, the marks over the room, the flat picture, the dock and the cards) is a chunk of its own, read as the
View | Edit switch is pointed at or focused, and never on idle; a press that comes first keeps the
room up until it is in. The first-run templates are another, read by a map with nothing in it under the
line the map itself was read under. LED Setup opens inside Devices, so it is
warmed with Devices; its warm-up also reads the
displays it opens on, so even a first visit draws the real monitor rather than filling in. `LightsPage` stays in the `App`
chunk: it is the page full mode opens on, and a first-paint wait would show. Locale catalogues load per language (`LOCALE_LOADERS` in `i18n.ts`); a switch fetches the
other catalogue before `changeLanguage`, so no frame renders raw keys. A TR window does not fetch
the EN fallback — key parity is a CI gate, so the fallback is never reached. A German or French one
does, since those may lack a text ([`languages.md`](languages.md)). The first launch
starts in the system's language when it is one of ours and saves it (`languagePolicy.ts`). On any
other system it runs in English and saves no language: a saved `"en"` means that somebody or their system
asked for English, so a language added later can be offered to those who never did. An
older install with no language saved stays in the English it has been in, and nothing but the user
moves it after that. The label switch lives
in `main.tsx` alone, and `scripts/verify/window-grants.mjs` follows `import()` as well as static
imports, or a lazy section would drop out of the main window's required grants. The 3D room view
(`room-view/ui/RoomView3D`, three.js) is the heaviest chunk and follows stricter rules: it is
fetched only when the view opens and never warmed on idle; it draws on a change rather than every frame;
and when it is let go it disposes the scene, forces the WebGL context lost and shrinks the canvas to
1×1 — measured, WebKit otherwise kept ~120 MB in its GPU process until something else collected the
canvas. That is not the moment the face closes: a view that was left, or whose window is covered, is
kept for a while first (`room-map.md`, "The map belongs to the surface, not to a face"), so its memory
right after a switch is not a leak. Its lazy `import()` sits
inside `RoomView3DHost`, so neither warming the room map's chunk on idle nor its first-run templates
fetch three.js. A failure to draw it — no context, one lost for good, or the chunk not loading — falls
back to a flat picture with a line and another try (`room-map.md`), and logs, rather than reaching the
window's error boundary. An editor or template chunk that
cannot be read says so in its own place, with a retry, and leaves the switch above it: the window's
error boundary would take the room down with it.

**Shell state reaches sections through stores.** `App.tsx` used to hand `SettingsLayout` every
lighting value, the navigation state and the updater's, two of them as fresh closures, so the
layout's `memo` never held: every render of the shell — a Hue poll, a runtime revision, each
download-progress event — re-rendered the whole page. Now four stores carry it, each a
`createStore` (`src/shared/lib/store.ts`) read through `useSyncExternalStore` with a selector, so a
consumer re-renders only when its own slice changes:

- *Lighting control* (`mode/state/lightingControl.tsx`): the orchestrator's view of the runtime
  snapshot plus the non-Hue inputs of the output gate, and the actions — change mode (an apply, or
  a coalesced retune), change outputs, release Hue, save calibration.
- *Navigation* (`shell/navigationStore.tsx`): owns the active section and a notice's Devices
  category; mirrors `uiMode`, which `useUIMode` keeps owning because it owns the fade.
- *Updater* (`updater/UpdaterProvider.tsx`): `useAutoUpdater` sits in a provider *above* the shell,
  so a progress event re-renders the provider and `UpdateModalHost` and stops there; the shell
  reads only the status, the failed-check notice and whether the modal is up.
- *Hue status* (`hue/state/hueShellStatus.tsx`): what the sections show about Hue — configured,
  reachable, the probe's verdict, streaming, reconnecting, failed — as the shell folds the health
  monitor's snapshot (`hue/state/useHueHealth.ts`) with the saved pairing and the driven outputs.
  The Devices card reads the snapshot itself through `useHueHealth` selectors (`hue.md`).

Each provider wraps its actions with `useStableHandlers`, so the actions object never changes
identity and the caller may pass fresh closures. A hook-owned value is mirrored with
`useMirroredStore`, which writes in a layout effect: subscribers re-render in the same frame,
before paint. Every section in `SettingsLayout` is a memoised panel that selects its own slices;
the layout itself takes no props, and neither does `LightsCompact`. A value put into a store must keep its
identity between renders when unchanged — `localSink` is memoised for exactly this — or every
reader of it re-renders.

**Code lives with the feature that uses it.** A feature owns its components and their styles:
`features/<feature>/ui/Foo.tsx` sits beside `Foo.module.css` (and `__tests__/Foo.test.tsx`). A
component moves to `src/shared/ui/<Foo>/` — with its stylesheet and tests — when a second feature
needs it, or when it is a primitive that knows nothing of any feature (`Toggle`, a motion swap);
written for one feature but without importing it, the move is a folder change. `src/styles/` keeps
only what is global: tokens, the theme mapping and
element rules. The rule is for the whole frontend, applied screen by screen rather than in a
sweep: when a screen is reworked, its code comes to this shape in the same change — components split and kept beside
their styles, anything a second
feature uses promoted to `shared/ui`, motion on the tokens. A feature has no `index.ts` barrel: callers import
the module that owns the symbol, so a grep lands on it, and `verify:window-grants`, which follows
imports, does not see a whole feature's commands behind one import. For styles that means: no plain
`.css` outside `src/styles/` (bar `fonts.css`), no feature's sheet in there, and
every `*.module.css` wholly inside `@layer components`, or `primitives` for a shared control's.

A component that needs its feature's model stays in that feature, and another feature imports it from
there; `src/shared/` never imports a feature. `ui/` holds components and the drawing helpers only they
use, `state/` hooks and stores, `model/` plain logic that imports neither, bar a type; the `*Api.ts` bridges sit at
the feature's root. A hook that serves one component's DOM work may stay beside it. Components may share
a sheet only for the classes they really share.

A change that gives `RoomMapEditor` or `RoomView3D` new state takes a coherent part out in the same
change, or its pull request says why not. Length alone is no reason to split; a part with its own state,
or one a test can only reach by mounting the whole, is.

**Stylesheet layers.** `src/styles.css` is an ordered import list over `src/styles/`: tokens and
the element rules go into Tailwind's
`base` layer.
A CSS Module wraps its whole file in `@layer components { … }` itself, since its component, not
the list, loads it; its class names are scoped, so its place in the source order cannot tie with
another sheet's. The exception is a shared control whose element a caller also classes — the
room map's corner capsule and dock rail put their own look on an `IconButton`. Two classes on one element do tie, and the winner would be whichever sheet happened to
load last, so `IconButton`, `Toggle` and `Callout` sit in a `primitives` layer declared between
`base` and `components` at the top of `styles.css`, ahead of Tailwind's own list: every feature
rule outranks them whatever the load order. Declared anywhere later, the layer would append after
`utilities` and outrank everything instead.
`theme.css` maps the colour tokens and `--lm-mono` into `@theme inline`, so a utility names the
token — `text-ink`, `bg-panel-2`, `ring-amber/60`, `font-mono` — and still compiles to
`var(--lm-*)`; `verify:design-tokens` rejects the old arbitrary `[var(--lm-*)]` form where a named
utility exists.
Layer order is theme < base < primitives < components < utilities and it is decided before specificity, so a
utility on an element beats any `lm-*` rule that sets the same property — `.lm-x .lm-y:hover`
included. That is the point: a utility is the local override, with no `.lm-x.hidden`-style
counter-rule needed. The cost is the reverse case. A container rule that sizes its children
(`.lm-hue-repair svg { width: 13px }`) cannot beat a size utility on the child, so shared icons that
sit in such containers declare their default size as `width`/`height` attributes, which any
stylesheet rule overrides. Within a layer, source order still decides equal-specificity ties,
which is why the import list is kept in cascade order. A feature
file is never imported without a layer. The error screen is a module like any other: it no longer
sits on a shared card whose rules it had to outrank.

**Selection state is styled from ARIA where the element carries it.** A tab's selected look is
`[aria-selected="true"]`, a toggle button's `[aria-pressed="true"]`, a radio's or a switch's `[aria-checked="true"]`, the
device rail's `[aria-current="page"]` — the attribute a screen reader announces is the same one the
stylesheet reads, so the two cannot disagree. Where the element has no such attribute, the class is
`is-on`; `is-sel` and `is-selected` are gone. `is-active` survives only for things that are not
selection: a step tracker's current step.

**Controls come from `src/shared/ui/`, looks stay with their surface.** `IconButton`,
`Toggle` (a `role="switch"`), `Segmented` (a radio group), `RangeRow`, `ConfirmPopover`, `ConfirmDialog`, `StateWord` (a device's state in a word with its dot) and `Callout`
own the behaviour and the accessibility contract — one tab stop per
radio group with arrow keys, Home and End (`shared/lib/useRadioGroup`), a name on every icon-only button, a
focus trap in every dialog — while each call site keeps the class that draws it. That split is what
let the three mode strips (`features/mode/ui/ModeStrip.tsx`) gain arrow keys
without a pixel moving. A slider that commits while it moves goes through `useThrottledCommit`
(leading and trailing, flushed on release), so a drag neither floods the lighting runtime nor drops
the value the user let go on. A new control that needs one of these behaviours uses the primitive;
a feature that is touched for another reason migrates its hand-rolled copy then. A device's state
row — the Hue bridge, a USB strip, a WLED device — is `DeviceStateRow`: the word and its actions
swap together, the live region stays outside the swap, and each page passes only what differs.

**Pages of rows share one frame.** Settings and every device page take `SettingPage.module.css`: a
720 px column in a scroller that carries the padding, a 32 px title, rows on one step. Each page had
its own copy before, and going from Devices to Settings moved the column 32 px sideways and the title
5 px up. In a `SettingRow` the name, the value and the control's words sit on one baseline although
their sizes differ (13, 12.5 and 12 px): font metrics round to whole pixels, so centring alone put
the name a pixel above the rest at 100 %. A control with another type size needs the same care.
A page's own ⓘ stands beside its title (`hintKey` in `settingsRegistry.ts`). A value picked from a list is a
`ValueList` (`shared/ui/`), a strip's colour order and an app's light alike.
On a page with values (`.rows`) the name has a 148 px column, so the values start on one line. A value
too long for the row is cut and says the whole of itself on hover; it is cut before the device's
state or its buttons are, and only past an address's width does the name's column give way.

**Lights is one column in every mode, with the outputs at the window's edge.** The mode strip, the
scenes and the stage share 712 px, so there is one left edge; the Effect stage used to grow past the
others in a wide window, which moved that edge on a change of mode and left its sliders' right side
empty. The outputs list stays at the window's right edge at every width, however far that is from the
column: bringing it beside the column in a very wide window was proposed and turned down (2026-12).

**The list of lights is the one place in the full window that says how they are (`OutputsRail`).** A light in
trouble used to be said three times, in the status bar, in a notice and in its row, with three words, and
the row, the plainest of them, could not be pressed. Now a failing row opens that light's page, and the
status bar is gone from every page.

- **No bar at the foot, so a page is as tall on every tab.** Keeping an empty bar for what it alone held
  was turned down: an empty strip is a hole. The update is the title bar's arrow in both windows, live
  stats stand beside what they are about (below), and "Capture ready" said nothing the picture does not.
  On Devices, Room and Settings, where no light is in sight, a notice says every fault in the light's own
  name and word ("A light in trouble has a line where it has no word", under the notice queue).
- **A row for each light the user has, none for one nobody added.** Each row says what that light itself is
  connected as and how many LEDs its layout has (`Light.sink`, `Light.leds`): read from the page's one
  driven strip, every strip in a list named the same device.
- **A row's switch is that light's own** (`lightSwitch`, `switchLight` by the light's id), and it is saved. With two
  lights or more the heading counts the ones switched on, not the ones that shine: it is what the user set. With one
  light the page has no count. The last light can be switched off too: it used to be held on, and a strip could then
  not be let go of for another program. The stage then says "No light is switched on" and the modes wait (`"off"` in
  `outputAvailability`), which is no fault and offers no link, nor the button that turns a mode on: it could not be
  pressed, and the switches stand beside it. Switched on again a strip takes two seconds to open;
  until then it is `"checking"`, or the only light would read "No lights connected yet · Add a light" beside its own
  "Connecting…". A light of another brand has no port and no session the page could ask, so its own row answers for it
  (`canLight`), and what the session went without (`usb` on every fresh install) never switches it off.
- **What goes off with a press on another light is said in one line** (`switchedOffBeside`, `SWITCHED_OFF`): of two
  WLED devices one runs, and a row that went off by itself read as a fault. The line starts with the
  light's name, since compact shows only its beginning. `useLightSwitches` reads the list during the press, so the
  line does not wait for a strip that is still opening.
- **The followed screen is at its foot**, since it is a fact about where the light goes and not a setting of
  one mode's stage. It is there with two screens or more, in Ambilight and while the lights are off, which
  is when a user sets it right before turning them on; Solid and an effect follow none.
- **The mode tiles say what each mode does, not the brightness.** There is one brightness for all modes, and
  it stood on three tiles above its own slider.

**A link in compact opens the full window as an errand.** Pairing Hue again or laying out a strip is one
thing to do on the way, and any such link used to save full as the window mode, so the next launch opened
there. Now the title bar's window button leads back from it, and says so in its tip; outside an errand the same
button chooses a window. For a time it said "‹ Compact" in words. A person who stays in the full window has that before
them the whole while, in the place of an icon they know, and it read as a fault.

- `switchUIMode("full", { errand: true })` is every way to the full window but that icon: a section, LED
  Setup, a scene link, ⌘,. `resizeToMode` then gets `remember: false` there and on the way back, so the
  saved `uiMode` stays the user's while the size and the place are saved as ever.
- Focus goes to the page it opened (`focusOpenedPage`), since the link went with compact: Tab goes on into the
  page, and a screen reader says its name. What a page focuses itself, a new scene's name, stays.
- Compact goes back to where it stood (`rememberedCompactPlace`). From a corner of the screen the full window has to be pushed
  inwards, and compact, shrunk around that window's centre, came back a hand's width from its corner. A full window the
  user moved takes compact with it. The place is held for the page's session only, so after a reload, or a
  quit in the middle, compact opens around the full window's centre.
- It never goes back by itself. Closed to the tray in the middle, the tray opens the same page with the same
  button; a quit simply ends it, since nothing was saved.
- After it the full window opens on Lights: the page it led to was the errand's. A page left through the
  window icon is kept, as before.
- The saved mode is not the one on screen, so nothing may read it for that. `framedUiMode()` says what the
  frame is; a change of interface size reads it and saves no mode at all. Read from the saved mode, such a
  change threw the window back to its last full size.
- A page reload keeps the window, so the page has to know what it is in: `windowErrand.ts` notes the errand
  in `sessionStorage` beside the launch marks, and `openingMode` gives bootstrap and the lifecycle one
  answer. A launch starts a session without it.

**Compact beside the tray icon** (`src-tauri/src/tray/beside.rs`, Windows). A left click on the icon opens
compact next to it, and a click anywhere else, or a later one on the icon, closes it: brightness by feel and one
light left out are both awkward in a menu. The menu is on the right click alone. macOS asks for a menu there and
Linux passes no click on, so both keep theirs, and nothing of this runs.

- *It is the main window, borrowed.* A second window would keep a second page alive all day. Rust owns the click,
  the place and the end (`beside.rs`); the page owns its layout (`useBesideIcon`, `beginVisit` and `endVisit` in
  `useUIMode`). One event goes to the page (`SHELL_EVENTS.BESIDE`), and it answers twice: how large compact is, so
  that Rust puts the hidden window there, and that it is laid out, so that Rust shows it. In one step the window
  opened on the last picture of the other layout. A page that does not answer in a second, dead or still
  loading, leaves the window as "Open LumaSync" opens it.
- *Nothing of a visit is saved.* Rust keeps the window's placement, a maximized one included, and puts it back
  once it is hidden, without the fade Windows gives a closing window (`hide_page_before_a_move`): that is drawn
  where the window has been moved to by then. The page goes back to its layout, its section and its errand. While the frame is lent
  (`lendFrame`), `persistWindowState` writes nothing. "Open LumaSync" then opens what the user had left.
- *What would be lost keeps its window.* With LED Setup or a dialog open, a pairing, the colour order wizard or
  an edit of a Hue area under way (`useUnfinishedWork`), or the cursor in a field, the click brings the window as
  it is. So it does with Settings → Apps open, which the user leaves to open the app to be added. An open
  edit of a scene is no such thing: compact has a line that leads back to it. What does go is what a page holds
  only while it is up: how far it was scrolled, and the room map's undo.
- *An open window only comes forward*, unmoved and in its own size.
- *Moved or resized by hand it is an ordinary compact window* from then on, saved as ever; which window the next
  launch opens stays the user's. By hand means with a mouse button down: a change of the interface size moves the
  frame too.
- *A way to the full window puts it back first* (`leave_beside`), so that it grows from its own place and not out
  of the corner. For a user of the full window that is simply that window.
- *A double click is one* (`click.rs`). Windows sends down, up, double, up, so the last one would close what the
  first one opened. It also takes the focus from the window with the press itself: within the double-click time
  that closes nothing, and the second release gives the focus back. For the same reason a release does not open the
  window that its own press has just closed.
- *While the LEDs are on screen it stays open* without the focus, since the user is looking at those. Once they are
  off the focus is looked at again: it is gone already, so no click elsewhere would ever close the window.
- *Where it stands* is worked out in `place.rs` from the icon, the display that is on and its scale: on the side of
  the taskbar, clear of it when it hides itself, and clear of the list behind ^ when the icon is in that. The
  list is known by its window class: once it has closed, whatever fills the screen is under the icon's place, and
  the desktop and the folder windows belong to the list's own process.
- *No floor is larger than the screen*, compact's beside the icon and the full window's once it is back
  (`floor_within`, `takeFrameBack`): Windows refuses every size below it, so the window could never be made to fit.

**Brightness is the first line of every stage.** It is the setting changed most, and it moved with the
mode: third in compact's Solid, last in its Effect, under the wheel and under four rows of tiles in the
full window, where the smallest one had it out of sight. The choice of effect stays above its palettes,
which come and go with it.

**Compact is the daily remote: modes, scenes, brightness, and each light with its switch.** It holds what
is reached for every day, in the full window's order, and sends the rest there: making, editing and
sorting scenes, an effect's speed. At its smallest size nothing scrolls in English or Turkish, a notice's
line included: the spaces between the blocks give way first.

- **Two rows of whole scene chips (`CompactScenes`).** One sideways row showed two and a half scenes and
  no way to see how many there were. `packChips` fills two rows from the chips' own widths, measured on
  copies out of sight because the shown ones are stretched to the edge; what does not fit is behind
  "All", which takes the running scene's colour and mark while that one is out of sight. "All" is always
  measured with that colour, a small dot, so picking a scene from the list moves no chip. Chips shorten a
  long name, the list has it whole. A longer language only packs fewer.
- **The lights bar is the window's foot (`LightsBar`).** Each light by name, its word
  (`lightViewOf`) and its switch; one in trouble is a single button to where it is put right, so
  the word and the way out are one press. A single light has no switch, since the power button is that,
  unless it is found switched off: then its switch is the only way to light it from here. Without any
  light there is no bar. From three on they no longer fit beside each other: one line names the first in
  trouble, else a chosen one still on its way, and opens the list; a long name gives way there, never the
  word. Live stats put the rate beside the first lit one.
- **With nothing to light, the stage names the user's own light** (`lightToFix`) and opens its page, in
  both windows. "No lights connected yet · Add a light" is for a user without any, in compact, where it opens the
  list in the full window; there Lights is that list itself. It was said to one
  whose only strip had been pulled out, and it stayed after the notice that explained the dark had gone. A bridge
  that is paired and has no area yet is a light in the list, and off, but its switch would light nothing
  (`Light.unfinished`): the stage says that it has no area and leads to where one is made or chosen. One whose key is gone says "Hue: Not set up" and opens its page.
- **What the bar or the stage says gets no notice line** (`saidOn` on the notice, below).
- **An update is an arrow in the title bar**, as in the full window.
- **An edit left open in the full window is one line in the scenes' place** that leads back to it; so is
  an empty list, which opens the full window with a new scene started, and asks for the lights while they
  are off. A brightness set in compact meanwhile is the user's: the edit's bar is not in sight there, and
  taken as the scene's it lasted as long as the edit was left open.

**The effect gallery has 4 or 6 columns, never as many as fit.** Sixteen effects make four full rows
at 4; at 6 they take three, the last holding four tiles, which keeps the sliders in view at the
default window size. Filling by width left one tile alone on a row and cut the longest names.

**One word for how a light is.** An unplugged strip read "Off" in one place and "No strip
connected" on Lights; a refused key read "Left out", "re-pair required" and "Key refused" on three
screens. Rust now says how every light is (`contracts-and-state.md`, "The list of lights"), and
`lightViewOf` in `lights/model/lightState.ts` is the one place that turns its state and reason into a word and
a tone: `lit` gets light, `rest` could or was switched off, `wait` settles by itself, `fault` needs the user.
The shell publishes the lights (`useShellLights`, `LightsProvider`) for the list on Lights, the lights bar and the
notices; Devices and the room map read the rows and ask `lightViewOf` as well, and so must every later
surface, the tray's included. A state or a reason that Rust adds does not compile until it has a word.

- A light's own page may know more (pairing, a cable to plug in again, a blink the user did not see) and has
  words for that, but where it shows a state Lights knows it takes the word from there (`HUE_STATE_VIEW`,
  `stripViewOf`), so the two cannot disagree. "Key refused" stays on the Hue page because "Re-pair" is the
  button beside it. Under a strip that is not lit the page adds one sentence of why (`lightWhyOf`), with the
  code behind ⓘ.
- What is wrong is said of a light that is switched on. One that is off is "Off", whatever its bridge or its
  cable is like: nobody asked anything of it. Its own page says "Off" too and keeps what it knows as the
  note, with the button that puts it right: "Key refused" stood on the Hue page beside "Off" in the rail
  (`offWins` in `HUE_STATE_VIEW`). A state only that page knows, and the steps of setting Hue up, keep their
  word: a paired bridge with no area is "Paired" there, and "No area" or "No area chosen" on every other surface
  while Hue is on (`lightsOf`, from what the shell found out: `hue.md`, "A bridge without an area").
- A light this build does not drive (`isNotDriven`: a later build added it, or its brand is not offered here) is not on
  and has no switch, and still says why: "Off" would promise that it can be switched on. Lights and Devices list it, its
  page holds its name and Forget, and no notice and no line in the tray is about it.
- A strip that is off has its switch on its page and nothing else to press: LumaSync holds no port of it, so a blink or
  a check could only fail. The same switch stands on Lights. It took the place of Disconnect, which lasted until the
  next start while Lights went on saying that the strip was on. The switch stays through every state of the page
  (`power` in `DeviceStateRow`), so focus never leaves it.
- A strip with a layout and no device is on Devices alone, where it is given one. It is what forgetting a
  WLED device leaves, and a user who had gone on with Hue would have read "No controller" on every page
  after each launch.
- One that was let go of while it is on (by adding another strip, or a WLED device beside the one that is bound) reads
  "Not connected", and its page has the way back: a switch that says on beside "Off" would be a riddle. That button is
  the switch pressed on once more, since `retry_light` refuses the second of two WLED devices.
- A Hue that dropped is `silent` with no reason and reads "Connecting…", since the app is getting it back; a
  strip that is `silent` reads "Unreachable", since only the user can.
- A light in trouble has no switch (`lightSwitch` answers `null`), so its row is one
  press to where that very light is put right (`openLight`), its page. A strip with no layout is in no trouble: it is lit in
  one colour, says so ("One colour · show its place"), and has both, its switch and the way to LED Setup (`leadsOn`). Focus on a control that goes this way moves
  to what takes its place (`useKeptFocus`).
- A light still on its way keeps the switch as the user left it. A Hue the app is getting back can take
  hours, and it read off and could not be left out; one whose area the launch waits for is out of the
  session's outputs, so `on` counts it in.
- A light that left the session's outputs through no choice of the user's (unplugged, left out) is never
  "Off". Its reason goes with the next choice, so the snapshot names such outputs apart (`missingTargets`):
  it reads Ready, with its switch off, since nothing but the user puts Hue back.
- A light has the name the user gave it, else its kind's; two unnamed ones of a kind are numbered in the order
  they were added, here and in the Devices rail (`ordinalsOf`), so a word never stands beside a name that
  could be either.
- With several strips the telemetry's one code for failing sends names none, so the notice that says it gives
  way to the strip's own line, with its name.
- A word has to fit beside a switch in half of 320 px, in every language; the longer Turkish and English
  ones were shortened for it ("Connecting…", not "Reconnecting…").

**Off is a power button, not a fourth mode.** On Lights and in the compact window the strip is a
power switch followed by the modes that light something. Off as an equal tile made it read as a
setting like the others, and choosing it swapped the whole stage for one line of text, so every
toggle moved the page. Then the last lit mode's stage stayed under a veil with a grey frame round that
mode, and nobody could tell at a glance whether something ran (December 2026). Now nothing shows but what is
so: no mode is marked, and where the stage was one line says that the lights are off, with "Turn on Solid"
beside it (under it in the compact window, where a language needs the space). Nothing stands under the stage,
so its going moves nothing else. What it brings back is the last lit mode,
which Rust saves as `lastLitKind` with every lit choice (an Off leaves it), so it survives a
relaunch. Turning on sends the kind alone, and Rust applies that mode's saved settings, but for a scene with a level of its own, which comes back at that level
(`lighting-transaction.md`, "A scene plays at a level without storing it"). ⌥1 is still Off. A choice made while they are
off gets a new mark on its own mode: the old one slid there from a mode nobody had just left.

**A choice in flight holds presses; it does not dim.** Starting Ambilight's capture takes a few
hundred milliseconds, and the strip and scenes used to go to 40 % for it and come back, which read
as the app stalling. While a transaction runs they ignore presses (`busy`), and only a real lock —
no output — shows as disabled. Off is the exception and is taken at once: a choice that
starts Hue can wait many seconds on the bridge with the lights on, and Rust lets the Off through. No
`aria-busy` either: on the power switch it hid
the switch's state from a screen reader for the length of every change.

**A scene is made and edited with the page's own controls, inside an explicit edit.** "+" and a
scene's Edit in the library turn the scenes row, in place, into a bar with the scene's look, its
name, Cancel and Save; the mode strip and the stage below it then shape the scene, and the lights
preview every change. Save writes the look and the name in one edit of the list; Cancel applies
the light (and Ambilight's smoothing) as it was when the edit opened. The first version saved the
running light at once with no name, and an update button appeared beside "+" once the light
changed after a scene was chosen — nothing said that the page's controls were editing a scene, so
the way to change one was never found. A duplicate set of controls in a scene editor was the other
option; it would have been a second copy of every stage to keep in step. A brightness set on this page
while an edit is open is the scene's, so it goes as that run's level (`useStageChange`) and the user's stays
(`lighting-transaction.md`, "A scene plays at a level without storing it"). Under the light of an app the edit
changes that light and nothing of the user's (`app-light.md`). The edit lives in
`scenesStore` rather than in the row, so leaving the page and coming back finds it still open.
While it is open the Effect stage folds its gallery into one sideways row: at the full window's
smallest size the four rows of tiles pushed the palettes and sliders — what an edit shapes — below
the fold. The compact window already picks from a list and is left as it is.

**A closed set of kinds is a table, not a scattered `switch`.** Sections (`SECTION_REGISTRY` in
`SettingsLayout.tsx`), Devices rail rows (`RAIL_ROWS` in `device/ui/deviceRailRows.ts`), lighting mode kinds
(`MODE_KINDS` in `features/mode/model/modeKinds.ts`) and room-map object kinds (`ROOM_OBJECT_KINDS` in
`features/room-map/model/roomObjectKinds.ts`) are each one object declared `satisfies Record<Kind,
…>`, so adding a kind is a compile error until every row exists — the room map alone used to branch
on the object kind in about fifty places. A row may hold `null` for "this kind cannot"; the caller
skips it rather than testing the kind. The one cast per table sits in its accessor
(`roomObjectAdapter`, `modeKind`, `sectionEntry`), which ties a parsed kind to its row's parameter
types. A missing row does not compile.

**Inline feedback is a `Callout`, not a card.** A message about the control right above it — a save
that failed, a duplicate answer, something the bridge refused — uses the notice strip's vocabulary:
a tone dot whose shape (disc, diamond, ring, square) survives forced colours, one sentence, at most
one text-link action. No tinted box and no coloured side bar; a list of them sits in one container
that is the live region, with `announce={false}` on each so a screen reader reads the list once.

**The compact/full mode transition is sequential, never a cross-fade.** `useUIMode.ts`: fade the
current content out, resize the window to the target mode, then mount the incoming layout and fade
it in. Pinning the incoming slot at its target size while the window is still animating toward that
size produces progressive clipping — a cross-fade needs both layouts live at once, and one of them
is always the wrong size for part of the transition. A second `switchUIMode` call while one is
already running is neither queued nor allowed to interrupt: it gets the running transition's
promise and resumes when that one settles. With motion reduced the same three phases run with no
fade and the window takes its new size at once.

**`useUIMode` is the only frontend caller of `resizeToMode` after boot.** A section change from
compact (a notice's deep-link, a CTA, ⌘,) used to resize the window itself and then set the mode,
while ⌘, also called `switchUIMode` — two resize animations raced on the same window, and the
section change skipped the fade entirely. Anything that needs full mode awaits `switchUIMode("full")`
and sets its section before the await, so the full layout mounts on the right page (as an errand, above). The boot restore
in `initWindowLifecycle` is the one other caller; it runs before React exists.

**No wait in that chain may depend on animation frames alone.** The webview stops firing
`requestAnimationFrame` while the window is hidden, occluded, or behind a locked screen. The resize
animator's per-frame wait and the double paint before the fade-in both awaited rAF unbounded, so a
toggle made in that state — tray, ⌘, or a title-bar click as the window was covered — never
finished: the lock stayed held, the content sat at opacity 0 with pointer events and shortcuts off,
and every later toggle was dropped until frames resumed. Both now go through `waitForFrames` in
`frameWait.ts`, which races the frames against a 250 ms timer and cancels the loser. That is far
above a visible double paint (~33 ms, ~66 ms at a throttled 30 Hz), so it does not win while the
window is on screen; if a janky frame does let it win, the fade-in only starts a frame early from a
container that is already at opacity 0, so nothing flashes. The animator's progress is wall-clock,
so a timer-paced loop still lands on the final rect. Timers can themselves be throttled while
hidden, but they fire; rAF does not. The opacity waits already had their own safety timeout. A
rejected resize is logged and fades the old layout back in instead of leaving it invisible.

**The window-state plugin restores nothing; our own store does.** The Tauri window is *created* at
compact dimensions in `tauri.conf.json` (320×480, `visible: false`) and `tauri-plugin-window-state`
is registered with `skip_initial_state("main")`. `windowLifecycle.ts` then restores position and the
persisted mode's size from `shell-state.json` before its one `show()` — see the boot-restore gotcha
below. Letting the plugin restore size or visibility would show and size the window before the
bootstrap has, and two restorers disagreeing is a visible jump on every cold start. It tracks `main`
alone (`with_filter`): unfiltered it also saved and restored every other window by label, and since
their labels restart their counters each launch, an overlay came back at another session's display size and
visibility.

**Background polls are visibility-aware, and that is a repo-wide convention, not a per-hook
choice.** `useRuntimeTelemetry` uses a recursive `setTimeout` rather than `setInterval`, pauses
while `document.visibilityState` is `hidden`, and re-arms with an immediate tick on
`visibilitychange`. Hue health has no frontend poll left: its store tells the Rust health monitor on
every `visibilitychange` whether the window is visible, and the monitor stops asking the bridge
while it is not (`hue.md`, "One health monitor"). The tray window can sit hidden for hours with the
React tree mounted, so an unconditional interval keeps firing requests nobody can see; the immediate
resume is what makes a chip look fresh the instant the window comes back. A new poll that skips this
is a regression even though nothing will fail. The one deliberate exception is Rust's serial port
watcher (`spawn_serial_watch`, `device-output.md`): lighting runs from the tray with every window
hidden, and an unplug must still be noticed there. It lists ports without opening any.
`useWindowPresence` splits hidden in two for a consumer that must tell them apart: "covered" is a
shown window whose document reads hidden — another window over it on macOS, or another Space — and
"hidden" is Rust's word that it is in the tray or minimised. WebView2 never hides the document for
a covered window, so on Windows "covered" does not occur. The 3D room keeps its WebGL view while
covered (`room-map.md`) and a poll should not care which of the two it is.

**Every window with a page is shown and hidden through `window_visibility.rs`** (`show_page`,
`hide_page`), those over the real screen included, so what a page does while nobody sees it can be decided
in one place. On Windows that takes two requests of our own, since Tauri's `hide()` hides the native
window only; WebKit on macOS and Linux follows the window by itself.

- **At once: the page is hidden** (`IsVisible` on WebView2's controller). It stops drawing, its timers
  slow down and its document reads `hidden`. A show tells the page first and the window second, or
  the window would open on what the page drew last.
- **After a minute: give memory back** (`MemoryUsageTargetLevel`), and take it again on show. The
  minute spares a window that is closed and opened at once. It is counted in Rust, one count per
  window, and asked again on the main thread, where a show that came first wins. A launch into the
  tray starts the same minute, because most computers start the app that way and its window was never
  hidden by anybody. The window itself is asked then too: a page that cannot read how it was launched
  shows its window without `show_page`, and would go blank a minute later.
- **The page is not suspended** (`TrySuspend`). The update check and some notices still live in it,
  and Rust's events would pile up. It fits once Rust owns all of that.

What it gives back is modest for a page this small: the compact window's page went from about 385 to
300 MB of working set and from 250 to 235 MB of private memory, and opened again within 40 ms either
way. `tray_page` measures it, with 50 hides and shows that each have to end in the picture drawn
meanwhile (`testing-and-verification.md`, "The bench").

**`document.visibilityState` alone is not enough on Windows.** Nothing tells WebView2 of a window that
is minimised, or that a launch into the tray has not shown yet, and it goes on reporting `visible`.
So the telemetry loop and
`useCapturePermissionRecheck` read `isWindowVisible` / `useWindowVisible`
(`features/shell/windowVisibility.ts`) instead: the document *and* Rust's answer for the native main
window (shown and not minimised). Rust re-reads the window after every show or hide it makes itself,
and on the main window's `Resized` and `Focused` events, since nothing reports show, hide or minimise
as such; a change is emitted as `shell://main-window-visibility`. A `show()` the frontend makes (the
boot show) is not seen by Rust, so the store asks `get_main_window_visibility` again whenever the
document turns visible or the window takes focus. Until Rust answers, and on any failed read, the
native half counts as visible — a missing signal falls back to the document, never to a poll stopped
for good. The Hue health store declares `visible` to Rust's monitor from the same combined answer.

**Telemetry is read only while "Live stats" is on.** The setting (`ShellState.showNerdStats`,
absent ⇒ off) gates by *mounting*: off, Lights and the lights bar leave out `LiveStats` and Settings →
Appearance leaves out the telemetry readout, so no subscriber of the shared telemetry loop exists and
nothing polls. On, the full window says the rate and the time per frame once: beside the followed screen,
where the frames come from, or beside the first lit light where no screen is named (one display, Solid,
an effect). Compact has room for the rate alone. Hiding them with CSS would have kept the IPC running.
What must show regardless — the capture-stall notice and the serial link-budget note — reads the
pushed `RuntimeHealth` instead ([`capture-source.md`](capture-source.md)). The preferences
store (`persistence/preferences.ts`, one row per preference) holds the value for both readers and
follows other windows' writes, so a flip takes effect at once.

**The FPS pill's colour says whether the output keeps up, never how high the number is.** Capture
counts distinct frames and asks for 20–30 fps, so the fixed 45/25 thresholds it started with painted
Hue-only sessions and any still screen red with "Low FPS". The colour now comes from the queue and the
link (`useRuntimeTelemetry`'s `health`): green while healthy, amber when the link limits the effect or
frames start being overwritten, red with the words only when the queue is critical.

**Every lighting choice goes to one Rust transaction.** The main window, the tray and the launch
restore all send `apply_outputs`, and the window renders the
runtime snapshot (`useLightingRuntime`). The ordering rules, the Hue start and stop, the saving and
the launch's wait for a held Hue area are Rust's ([`lighting-transaction.md`](lighting-transaction.md));
what is left in the main window's orchestrator is the notice copy, its timers, and the
screen-recording preflight. The frontend orchestrator it replaced kept those rules in a React hook,
reachable only through a mock of the backend, and the buttons of a second window never
followed them.

**A nudge within the running kind is a retune: coalesced, deduped, and never a transition.** A
brightness or colour drag commits at 20 Hz. Each commit goes to `retune_lighting`, which waits for
no transition, through `retuneCoalescer.ts`: one call in flight, the newest value next, and a value
equal to the last one sent — compared with sorted keys, since a re-render rebuilds the same payload
in another key order — is not sent at all. What another surface changes, the tray say, reaches the window only as a
snapshot: once that shows something else running, or the last send failed, the value is sent again —
otherwise picking a colour back after it was changed elsewhere was dropped, and the stage showed it
while the strip kept the other one. A snapshot only clears the remembered value, never replaces it: a drag's own
publishes trail its sends, and a stale one taken as what runs would drop the newer value. The old path sent each commit, and every settings panel
re-dispatched the whole mode on a change; on hardware that was 68 `set_lighting_mode` calls in one
session, twenty of them in a second. A saved setting the running mode reads (display, preset,
colour correction, output settings, room map) is now re-applied by Rust once the save settles,
whichever window saved it (`lighting-transaction.md`, "Settings refresh"). A kind the newest choice is still bringing up counts as
running, so a drag during a start retunes rather than choosing again.

**`isModeTransitioning` is this window's own choices, not the snapshot's phase.** It disables the
mode buttons and the brightness slider, and disabling a slider mid-drag makes the browser release
pointer capture — the symptom is a drag that dies after one commit. The snapshot's phase also moves
for a settings refresh Rust runs on its own, which must never do that.

**A newer choice supersedes; it does not queue.** The frontend used to queue a kind change made
during a transition and replay it from a closure that still held the pre-transition state, so an
Off pressed during a start from Off read "nothing running" and left the start's worker going. The
transaction writes each request as the intent on arrival and reconciles to the newest one, so an
overtaken choice leaves nothing to undo.

Frontend work that is not a lighting request follows the same rule with
`createLatestOperationGuard` (`shared/lib/latestOperation.ts`): a run that commits state checks
`isLatest()` after every `await`, not once at the top. Nothing is cancelled; a slower earlier run
simply stops committing. The display picker queues a second pick behind an in-flight switch rather
than handing back the first one's promise — handing it back dropped the newer `displayId` and left
the store, the page and the overlay on three different monitors — and the updater's checks use the
same guard.

**One list adds every light** (`features/setup/ui/AddLight.tsx`). What was found, each with one button: "Light it", or
"Connect" for a bridge, which is paired first. It is the whole Lights page while there is no light, the page behind
"+ Add a light" on the Devices rail, and the page that gives a strip another device. "+" on Lights and "Add a light"
in compact lead to the second. A guide in the notice slot used to send a newcomer from page to page (devices, LED
setup, turn on), with one page for strips and another for the bridge; the first light now comes from the first page.

- *The first start opens the full window* (`shell/firstStart.ts`): no light, no window ever chosen, and
  `hasCompletedOnboarding` not set, which older builds wrote at the end of their guide. An update has one of the three,
  so nobody who is set up sees it. Both are saved once the window shows, and the full window stays until the user
  chooses the other. Compact does no step of setup: a strip needs LED Setup, which only the full window has.
- *A USB row is a "USB device" until it has lit*, whatever brand its ids allow. A CH340 is on printers too, the ids of a
  Lytmi strip are on oscilloscopes, and opening a port can reset such a board.
  One whose ids are only another kit's asks "Is this your strip?" before it is opened, as an unknown one does.
  So one that was there before is never the amber row; one plugged in while the page looks on is, and else the first
  on the network. Rows keep their place, and one that turns up later stands last (`model/foundRows.ts`).
- *A press that takes something away asks first*, beside the button: of two WLED devices one runs,
  one device may be the one that is missing, a second bridge replaces the paired one. Of two answers only
  the one that turns a light off asks about that, next and by its name. After the answer no notice repeats it.
- *What failed keeps its row*: the light's own word, the reason behind ⓘ, "Try again".
- *Nobody pressed for this search*, so it stays in the home network: `discover_hue_bridges` with `localOnly` leaves
  Philips' server out. "Not in the list?" is a press, and asks it. On macOS the search waits for a press as well, since
  the system asks about the local network. What is not in the list is asked for by its address, WLED first and then Hue.
- *A light of another brand is one more row*, called by its maker, with a mark for what it is. What stands on this
  computer (a mainboard, OpenRGB) comes last and is never the amber row, since it is there with every start. The system
  lists some USB devices only while somebody looks, so those of the first round do not count as plugged in just now.
- *What a light needs first is a step of the same page* (`model/addStep.ts`, `state/useBrandSteps.ts`): a drawing, one
  sentence, one thing to do (`StepPage`). Its button (`pair_light`, let go of with the step), a switch in its maker's app, a
  number it cannot say, or its address where it never answers. What answers the step goes on by itself.
- *"Not in the list?" opens the brands*: the eight that most people have, and the rest behind "More brands" (`FIRST`,
  `brandCatalogue.ts`). A brand in neither list stands last. A brand that is picked says what it wants, and the search
  goes on: a light of it that comes while the page looks on is lit without a press, after 1.5 s in which no second one came. One that was there already waits for a press.
- *A search that found nothing says so*, and goes on without moving dots. For what is on USB or in this computer one look
  settles it (`isLocal`): the page says at once that there is none, why in a sentence, and for a mainboard that OpenRGB may have
  it. In the network it says so after 12 s, with what the light needs still beside it.
- *A light that can never say that it is lit* (`confirmed: false`) blinks, and the user is asked once whether it lit up.
  "No" takes it out of the list and brings back what was typed, its count alone where the light was found. The first
  start's page goes as soon as there is a light and no step holds it, so the light is out before the step changes.
- *A light that is given another device is not asked for its count*: `replace_light` takes that from the light's row, and
  the light's page has it to change. Only brands that could take its place are offered.
- *What comes by itself is lit only while its page is looked at*, and a button is waited for only there too.
- *A device with several lights asks once which of them* (`LightParts`): all are meant, one press lights them one after
  another, and what did not open stays there with why. A row says the part's own name, which it keeps as a light, and
  under it what it is, with a drawing of that. Two of one name are numbered, and have a bulb each: a press blinks that
  one, which is as it was after (`blink_found`).
- *A light of another brand stays in the list once it is lit* (`LitRow`), with the way to its place in the room, so three
  bulbs can be added one after another. A strip leaves for LED Setup, which it needs before anything else. At the first
  start the page then waits for "Done".
- *"Light it" on a strip without a layout opens LED Setup*, and the lights come on once that is saved
  (`useLitOnceReady`), unless a mode runs, which the strip joins by itself. The first card there says so.
- *A Hue Bridge leads to its rooms* on the same page, and to what was guessed about the one that is lit
  ([`hue.md`](hue.md), "A room lights at once").

**A light of another brand has one page, whatever it is** (`device/ui/BrandLightPage.tsx`): how it is, where it stands,
and what an Off does to it where it has something to go back to. What only its brand has comes after that, by its entry in
`lightBrands.json`, and only where the light cannot say it: a count, a universe, a colour order, an address that was typed.

- *Its place is shown there and set in the room.* The row leads there, and holds the page's amber while there is none.
- *One word and one thing to do.* A trouble has its button in place of "Blink": try again, take it back from another app,
  connect it anew, or see what its maker's app has to allow. The last two are the steps of the page that adds a light.
- *"Needs permission"* is said wherever something else has to let us in: the maker's app, or this computer with its firewall,
  its keychain or a port's rights. The line under the word says which. Of the firewall the page says it only where Windows
  does (`allowInFirewall`), and the step has "Open settings" for it, which opens Windows' own list of the apps it lets
  through. Any other light whose answers do not arrive is just that: a hint that is wrong sends people into settings
  that are right. The tray's menu, which has one line and no such
  page, keeps to "not connected" and "could not open".
- *A report is the user's to send.* The page shows the text that Rust made, and copies it or opens it in a new issue.
- *A forgotten light is spoken of by its name for the half minute in which it is put back.* Nothing says how that ended, so
  the line says what to do if it did not.

**The room map is not on the first-run path.** It is the advanced surface for people who want
per-edge placement tuned to their room, and the defaults work without it. First run must reach
working ambient lighting without ever mentioning it.

**Every shutdown path converges on one watchdog-guaranteed cleanup.** `src-tauri/src/shutdown.rs`
owns it: the tray Quit item, Ctrl+C in dev, SIGTERM and SIGHUP on Linux (a logout, a service
manager), Cmd+Q, a programmatic exit or restart, and the Windows update installer all go through the same `ShutdownCoordinator`. The first trigger wins and later ones
are logged and ignored. Cleanup runs on a worker thread (never the macOS main thread — running it
inline from a tray callback was the v1.5.1 deadlock) in three bounded steps (lighting 1.5 s, Hue by
3.3 s, sink), and a separate watchdog thread forces the exit after 4 seconds regardless of what
cleanup is doing. That is what guarantees no `?E` zombie process: a stuck `SCStream`/DTLS `Drop` can
hang, but the process dies anyway. Exactly one thread ends the process; whoever loses that claim
parks.

- *Cmd+Q holds the main thread.* tao does not register `applicationShouldTerminate:` (0.38 still has only `applicationWillTerminate`), so Cmd+Q
  cannot be intercepted — it arrives as `RunEvent::Exit` from inside `applicationWillTerminate`, and
  AppKit calls `exit()` the moment that callback returns. The handler used to kick the cleanup off and
  return, so the process died under the cleanup thread: the Hue step and everything after it never
  ran, whatever the comment beside it claimed. It now waits on the cleanup (bounded by the watchdog)
  and ends the process itself. It still never returns into Tauri's teardown, which runs on the main
  thread after `applicationWillTerminate` and is where an `SCStream` drop was seen to deadlock; the
  cleanup does not need the main thread (the capture stream's stop is detached onto its own thread).
- *`RunEvent::ExitRequested` is prevented, and our cleanup ends the process.* Tauri ignores
  `prevent_exit` for its restart code, so a restart (`relaunch()` from `GlobalErrorBoundary`, the
  updater after an install) goes on to `RunEvent::Exit` and relaunches from the main thread there.
  It has to: Tauri's plugins release the single-instance lock on that event, and a new process
  spawned before it would hand its launch to the dying one and exit. The cleanup thread therefore
  never relaunches on its own. A relaunch drops `--tray`, since it is always one the user asked for.
- *The Windows installer runs the cleanup inline.* The updater plugin launches the installer and
  calls `process::exit` itself, so `on_before_exit` runs the same three steps synchronously, without
  a watchdog to race it. The installer relaunches the app. With a shutdown already under way the hook waits for
  that cleanup, since the process ends as soon as it returns. An installer that does not start after the hook
  has run leaves an app without windows and lights, and every later quit would be ignored as a second one:
  `relaunch_after_failed_installer` restarts it, with a watchdog of its own.

**An update restarts the app on macOS and Linux.** There the plugin replaces the bundle (or
AppImage) in place and returns, and nothing used to restart it: the modal sat on "Installing". The
install command now calls `request_restart`, which takes the restart path above.

**A login launch stays in the tray.** Autostart passes `--tray`; `get_launch_context` reports it
and `initWindowLifecycle` restores the geometry but skips its one `show()`, so "Open LumaSync"
opens the window where it was left. The startup marker is still logged. A failed read shows the
window: an app that never appears is worse than one that opens at login. A second launch carrying
`--tray` (the autostart entry firing over an instance already running) does not raise the window
either. The entry holds the path of the program that wrote it, so after a change of installer, a
moved app or a newer AppImage it still started the old one, or nothing, with the switch on. A release
build whose entry is on and names another path registers itself again at launch (`autostart.rs`); of
two installed copies, the one started last wins. It writes only on a difference, since macOS
announces each rewritten login item, and never from a disk image or a translocated app, whose path is
gone by the next login. On Linux the plugin calls an entry on as long as its file exists, while startup
tools switch it off with a line inside (`Hidden=true`, `X-GNOME-Autostart-enabled=false`); such a file
is left alone. On macOS a Dock-icon click (`RunEvent::Reopen`) shows and focuses the main window, like the
tray's Open LumaSync.

**A Linux desktop without a tray gets a minimised window, not a hidden one.** A plain GNOME shows no tray
icons: a closed window was gone, with the lights on and no way back that the user could see. The desktop is
asked (`tray/host.rs`) at each close and at a login launch, never in between: whether a status notifier host
is registered on the session bus, then, outside Wayland, whether the X server has a system tray, which the
icon falls back to. With neither, or no answer within a second, closing minimises, and `--tray` comes up
minimised (`LaunchContext.startMinimized`). The questions wait for another process, so they are asked off the
main thread. A second start brings the window back there as everywhere.

**The first close says where the icon is**, by system (`CloseToTray.to`), and is marked as said
(`trayHintShown`) only once the system has shown it. It was marked before it was sent, so a notification that
was refused was never tried again.

**A hard exit bypasses Tauri's plugin `destroy()`, which leaks the single-instance socket.** Every
shutdown path here ends in `std::process::exit`, including the watchdog's forced one, so the
single-instance plugin's `/tmp/com_lumasync_app_si.sock` is never cleaned up by the plugin itself.
The next launch's `connect()` succeeds against the stale socket and silently `exit(0)`s against it —
looking like the app failed to start. The shutdown's exit removes the socket explicitly
before exiting so a normal quit starts the next launch clean; a killed dev process (`kill -9`) skips
that path entirely, which is why the clean restart in [`../debugging.md`](../debugging.md) runs `rm -f` on the socket before
every restart. Debug builds skip the single-instance plugin altogether for the same reason — the
common `cargo build`/hot-reload hard-exit would otherwise leak it on every iteration. Release keeps
the plugin on: tray-first UX needs the single-instance contract, and the explicit socket cleanup
above covers the hard-exit path there too.

**Startup readiness is signalled by one log line.** `initWindowLifecycle` emits
`STARTUP_READY_MARKER` as its last statement, after window restore, `show()`, geometry persistence
and the close-to-tray hint. `scripts/verify/launch-smoke.mjs` reads the constant out of the source rather than
hardcoding it, so renaming the string is safe — but separating the constant from the call, or
removing either, breaks CI rather than silently passing.

**Devices → USB has one add path.** A controller plugged in and not a strip yet is a faint row in the rail and a
row on "Add a strip", both from what Rust found (`FoundLight`); Add makes it a strip of its own beside the ones
that are there (`device/state/addLight.ts`). Two controllers of one make are named by their port. What the search
finds on the network is on the page alone: it comes and goes with the search. One add runs at a time across the
pages (`useLightAdding`), and a user who went on to another page is not pulled back by it.

When exactly one strip has lost its device and something of its kind turns up, the row asks "Is this the same
strip?" in place of Add. "Yes" gives the strip the new port with `replace_light`, so its name, layout, settings and
place in the room stay: on Windows an adapter in another socket has another COM number. "No" adds it. The same
page, opened from "Change its controller" behind a strip's "…", gives any strip another device, and a strip
without one has nothing but that page.

What the user adds also gets a place in the room map (`device/model/usbStripRoster.ts`): nothing is
written if a placement of it names both its id and its port, and a new one takes its LED count from that strip's layout (60
before there is one). A placement drawn before strips carried a port is adopted rather
than duplicated, but only when that is unambiguous — it is the one unlinked placement, and there is no
other strip light of any kind; otherwise a second controller would relabel the first one's strip. A strip that is given another
port takes its placement along in every room (`moveStripToPort`; `room-map.md`, "A strip in the room names its light"). The write goes through `shellStore.update`, a
revision-guarded replace, because a plain save of `roomMap` would revert Hue channels or zones written
between its read and its write. A strip that comes back by itself writes nothing, so an existing setup
gains no strip it did not ask for; one missing from the map offers "Add to room map" behind its "…", which runs
the same function and is the way on when a write failed, which the strip's page says. What was just added opens as
the strip it became and asks whether it lit: one blink and a question beside the button, because a port that opens
says nothing about the ground and data wiring a strip also needs.
The placement a connect makes changes no light: wherever it lies, a strip nobody has moved goes on by its layout, and
only one the user has put away from the screen is read by its place (`picture-quality.md`, "A strip away from the
screen"). So the room map stays off the first-run path. A strip linked to
a port does not make the map "non-empty" (`room-map/model/roomTemplate.ts`), so a USB user's first
visit still opens on the template picker, and applying a template keeps every port-linked strip —
the first takes the template's strip placement — along with the Hue channels and zones. USB devices that fail the VID/PID allowlist are named behind "Not in the list?", each with "Try" and one question before anything is opened (`device-output.md`, "A board nobody knows is asked about"): off the list itself, since most of them are something else. A port with no USB id, the computer's own or a Bluetooth one, is not named.

**A strip that was added and has no layout is told of until it has one.** Its press opens LED Setup; for whoever leaves
that, `LED_SETUP_NEXT` (`useLedSetupPrompt`) points back to it, a second strip's as well though the first has its own.
Only what the user adds counts (`lightAdded`): keyed on a strip being connected, it had nudged a user with no layout on
every launch.

**LED Setup asks how long the strip is before the per-edge counts.** With no saved layout the panel
opens on "How many LEDs does your strip have?" with the rows hidden (`FirstRunCard`, a piece of its own). LEDs or
metres, one is enough: metres need how many LEDs a metre has, LEDs do not, and with a density the two fields follow
each other (`calibration/model/tapeEntry.ts`). The first fill used to come
from the display's pixel width (60/22/60/22 for anything 3440 px and up), so a 3600-px laptop panel
got 164 LEDs whatever strip was on it: pixels say nothing about how long a strip is. The count is a
fact about the hardware, so the user supplies it — or a bound WLED panel does, since it reports its
own (the saved WLED strip's `ledCount`), and that pre-fills the question and the draft; a saved layout that
disagrees with the panel offers its count one click away. Without one nothing is guessed.
`distribute` (`calibration/model/ledLayout.ts`) then shares the total out:

- Each lit edge gets a share proportional to its length on the display — top and bottom its width,
  the sides its height — so only the aspect ratio counts, and a portrait display gives the sides the
  long share.
- Linked pairs (top/bottom, left/right) stay equal: they take LEDs two at a time. One LED left over
  goes to the top, which splits it from the bottom — except beside a stand, where a side takes it,
  because the gap is a measurement and a side one LED longer is how an odd strip really ends.
- The stand gap is `bottomMissing` LED pitches with no LED in them. An unlinked bottom gives up the
  gap's share (the strip's pitch is even); a linked one keeps the top's count. The only rule is one
  LED each side of the gap (`BOTTOM_GAP_NEEDS_TWO_LEDS`); a gap wider than the bottom LEDs is
  legitimate, and Rust does not refuse it, so a file an older build saved keeps running.

The counts are the user's: nothing moves another edge. The page is the canvas — each lit edge's
number sits beside it, quiet until the pointer is on the number or on that edge's LEDs; then the
edge (with its linked partner) lights, the rest steps back, and − + ⛓ × open around the number
(type, or ↑/↓). × puts an edge out and a dashed + brings it back with its old count. The stand is
drawn only when the strip has a gap for it, so the bottom number never sits on it, and adding one is
"+ Stand gap" in words, shown while the pointer is over the stage: a drawing of a stand said nothing at 14 px. A linked pair edits as one; its chain splits it. Only a changed total typed into the dock shares the LEDs out again, over the edges that are lit;
the same number confirmed again leaves counts set edge by edge alone. Links are not saved; they are derived from equal counts
whenever the saved layout moves under the page. A save keeps the page open.

**A strip can be longer than its layout, and only the user says so.** The dock's number is the strip's LEDs
(`saidLeds`): the layout's total, or `tape.leds` where some of the strip is left over. Beside it its density and its
length in metres open the same three fields as the first card; without a density no metres are said anywhere,
where 60 a metre used to be assumed. With a density and a screen of the display's shape in the room, a line over the
dock says about how many LEDs fit round it, from three LEDs and a twentieth of the strip too many on
(`spareOffer`, `calibration/model/stripLength.ts`; the tape runs 16 mm in from the edge). It names the screen's size,
so a room still on a template's screen is noticed.

- *Until "Set the rest aside" is pressed the total is the edges' sum* and no `tape.leds` is saved, so whoever ignores
  the line edits and lights as before.
- *After it the number is the strip's own.* Another number changes what is left over, and the edges only where the strip
  gets shorter than they are. An edge raised takes from the leftover and past it the strip grows; an edge lowered gives
  back to it, which is how a tape that runs further in is put right.
- *It ends with "Spread over the edges"*, or as the edges take its last LED: `tape.leds` goes and the total is the edges'
  sum again (`tapeBeside`, on every change of the draft).
- *How it is laid is picked beside where it starts*: once round, twice, or to and fro. The strip has as many LEDs after it.
  Twice round the first lap gets what fits the screen where the room knows it, else half; what was set aside before is
  what goes round again. To and fro the edges' numbers go, since they say nothing then, and the line over the dock has
  the rows with how many LEDs each has; as many rows are proposed as lie about as far apart as the LEDs. The canvas
  draws the lap or the lines from LED #1 on, the corners stay to be picked, and the direction turns the lines. Back to
  once round, the edges are as they were.
- *The draft is layout and tape together*: unsaved, saved, put back. A test runs on the draft's tape and starts again for
  a change of what the light is made from, not for a density.

**LED #1 can be any LED.** Users find it by running the test and clicking the LED that lit first,
so `LedCalibrationConfig.startLocalIndex` (optional) names an index along `startAnchor`'s edge. It
is written only when no anchor names that LED alone, and then `startAnchor` is the edge's nearest
anchor (gap anchors included), so a build that drops the field starts as close as it can. Both
`buildLedSequence` and `build_led_sequence` clamp an index past the edge onto its last LED; the
golden geometry fixture carries mid-edge cases for both. The first-LED chip in the dock (‹ ›, or its
list) stops only where a person can find the place on the strip — corners and the stand's two
sides; any other LED is picked on the canvas. Flipping the direction at a corner keeps LED #1 at that corner, on the edge the strip now
leaves along, and an open strip is only ever read heading in from an end.

**Test plays the guide on the strip.** LED #1 green, each edge's two end LEDs blue, the two beside
the stand gap red, and a white light running in strip order over them (`TestPatternKind::Guide`,
`test_pattern.rs`) — the start, the direction, the corners and the gap at once, which a bare chase
showed only as the light went by. It runs on the unsaved layout and restarts with each edit, as the
chase did. The top bar says where it goes by the strip that is laid out (`TestPatternMode`), not by whether
anything is lit: a strip that is off stays dark while Hue plays the guide, and "On the strip" beside it was a fault to
look for in the wiring. Devices' Blink and colour-order question stay on the same synthetic source.

**The canvas is static.** The strip shows the guide; the canvas does not replay it, because
re-rendering the SVG every frame replaced the element under the pointer between press and release,
so a click during a test — the one moment it matters — was lost. Picks go through one delegated
listener, and the LED dots are pointer-only (`aria-hidden`): a few thousand buttons would bury the
page for a screen reader, and the first-LED chip reaches every stop. Hover is not a render either:
the stage writes `data-active` (the lit edges) and `data-pointer` on its own element, and CSS reads
them, so moving between edges re-renders nothing. Each dot takes the colour the sample picture has
next to it, lifted to full drive, so the strip reads as the light it will throw; a blurred copy of
the picture behind the monitor is that light on the wall (one composited layer, not an SVG filter).

**The way the light runs is a line on the screen, not an arrow at LED #1.** The whole strip is a
faint dashed track inset on the screen, broken wherever the light does not continue (a gap, a
missing edge); from a dot beside LED #1 an amber line runs along about 40 % of it to a head. An
arrow beside LED #1 could not show which way the light turns at the next corner, and read as
"straight on" for a start on a long edge; the line turns the corner with the strip. It is one path:
built from short fading pieces it showed beads at their overlapping caps. The head keeps 10 units
off any corner, because a line ending exactly on one pointed its head along the next edge by a
rounding hair. On a change of LED #1 or the direction the line draws itself once
(`stroke-dashoffset`); a count change only redraws it.

**The monitor grows with the window up to 1.5×.** Past that it only gets bigger than the numbers
around it. The stage box sits in the page grid's flexible row by name: in the `auto` row it sized to
the stage, and the stage — sized from the box — never grew past its first size.

**The Devices rail lists the user's lights, not kinds of device.** Each strip and the paired Hue bridge is its own row
under "Lights" with a dot — filled while it is connected (or streaming), hollow while not — and "+ Add a light" closes
them, with a count of the USB devices that are plugged in and no light yet. What was found has no row: a group for it
came and went with every cable and scan, and stood beside the page that lists the same. The app pairs one bridge at a
time, so there is one row for it, and none before; once it is forgotten the page that adds a light says what became
of that. The group is a named group (`role="group"` labelled by the heading). A row opens that device's page.
The category rail it replaced had two rows once Displays went, and
its count badges said "1" beside a single device. The rail keeps its place empty until the strips
are read from the saved state, then remembers them for the session, so it never fills in under the
pointer on a return. Deep links keep the `strips | hue | add` vocabulary (`DeviceCategory`) and land on
the first strip or the bridge, and without one on the page that adds a light. It is the shared `Rail` (`shared/ui/Rail/`), the same one Settings
uses; its tint is placed by measuring, since group headings make the rows uneven.

**A device page is rows, not a card.** The Hue bridge page (`features/hue/ui/HuePage.tsx`) is
`SettingRow`s: the bridge with its state in a word and a dot, the area, the colour correction, what
Off does. The correction is one for every light and was on the strips' pages alone, so with Hue only
an old one kept tinting the lights unseen; `DevicesPage` hands the same row to both. A closed table
(`HUE_STATE_VIEW`) gives each state its word, its note, its one amber action and what sits behind
"…" (the shared `Menu`), so a state cannot show Validate twice or two amber buttons. The note says
what happened in a line and keeps the raw code behind an ⓘ at its end. A state change passes the
word and its actions over together (`PageSwap`) beside one stable live region — the swapped word is
remounted, and a live region mounted with its text is not read out — and the rows and notes a state
brings or takes away grow and shrink (`Reveal`, `grid-template-rows` 0fr↔1fr) instead of jumping
the rows below. A busy label is short ("Checking…"), since a button keeps the width of its longer
label. The area is picked from a
`PickerList` that floats from the area row, and picking is the choice: the card's in-place list with
Confirm and Cancel pushed the rows below it. A value edited in place (the area) keeps its row: the field
takes the value's place, the buttons the button's, and the focus goes to what took the place of the one
pressed. Start is not on the page — lighting starts from Lights —
and a disabled Start that no state here could enable is gone with it. Pairing another bridge sets the paired one
and its key aside for the run, as a typed address already did, since the key belongs to the other bridge. Going back
brings it back, key and all — without that it read as unpaired until a restart — and "Connect" waits while Hue runs on
the paired bridge, since the list could not stop that stream.

**Devices has no Displays page.** A display is the capture source, not something connected, and
most machines have one. It is one choice for every light, `selectedDisplayId`, shown where it is
used: LED Setup's top bar, where the layout is drawn on its shape, and the foot of the list on Lights
(`FollowedScreen`), only when there is more than one display. LED Setup alone held it at first, and
only a strip leads there, so someone with Hue alone could not choose the screen. The compact window
leaves it to the full one, as it does Ambilight's other fine settings. A picker in Devices stays out:
it raised "which one counts?" and showed one row on most machines. A strip's Layout row names it in its value ("Built-in · 60 LEDs · 4 edges")
when there is more than one display to tell apart; with one it would only be noise.

**LED Setup is a strip's layout, not a tab.** The tabs are Lights · Devices · Room · Settings. A
strip's settings were spread over tabs — hardware in Devices, layout and screen in LED Setup — and
"Edit ›" on a strip jumped to another tab that always edited the primary strip, whichever strip it
came from. LED Setup now opens over Devices on the strip it was asked for (`navigationStore`'s
`ledSetup`), full width as its canvas needs, with "‹ <strip>" back to that strip's page; the page
stays mounted under it, and any other way to a section leaves it, through its leave guard; so does an update, whose
installer starts the app anew. Quit in the tray does not ask. A notice about the screen leads here only with a strip in
the list, else to Lights: a layout saved without one makes a strip nobody has. Every
other way in — the "set up next" notice, "Light it" on a new strip — opens it on the strip a layout with no strip named applies to. It saves to the
strip by id (`update_light`). Test names the strip it is for and carries the layout as it is drawn, unsaved
edits and all: with several strips it lit whichever was connected, with this one's layout. A
strip forgotten while its layout is open closes LED Setup rather than letting the draft fall onto
another strip, and the compact switch leaves it too, so full mode does not bring it back. A stored `lastSection: "led-setup"` reads as
Devices. A Hue-only user has no strip and so no LED Setup, where the tab used to open on nothing.

**The shell is quiet like the pages.** The tabs are sentence case with one amber mark under the open tab, as wide as its word but never narrower than 36 px so a short word does not get a stub, that slides to the next, a WAI-ARIA tablist with one tab stop where the arrows move focus and Enter opens, so an arrow never leaves a page, and its unsaved work, on the way past it. The uppercase mono stays only in the wordmark; Settings → Help lists the shortcuts and About the version. The compact ↔ full toggle is a grey icon that warms on hover, like any secondary control; as an amber box it outshone the open tab's mark, the one amber at rest. The title bar and the notices each have their module; `shell.css` and `notices.css` are gone.

## Set on the screen

**"Set on screen" shows, on the real screen, which part of the picture one lamp takes its colour from.** It is
pressed at the lamp, on the Hue page and where it is picked in the room, in View and in Edit, and by nothing else: no hover, no launch and no
line in the tray puts anything over a film. The film runs on under it, as dark as each place counts little for that
lamp (`AreaVeil`), so what is bright is what the lamp follows. A drag of the middle
moves it, the other disc and the wheel make it wider, and the lamp follows while the hand is on it. The other lamps
stand in a bar by name, each with the colour it has now. No light and no LED is drawn on the picture: they
follow their places in the room, and a row of dots along the edge said they hung there. The two handles are dark
discs with arrows, so that at the edge of the picture they do not read as a light either. A lamp of several parts has
one middle and one width, and its parts keep their distances.

Over the bar's row a line says what the bright part is and that it is dragged: the darkened picture alone was not
understood. It leaves with the first move of an area, by hand or by key, and is there at every opening until then
(`sessionStorage`: the window is kept hidden from one session to the next and only loaded anew). In the room the button's
name says the whole of it ("Set which part of the screen its colour comes from"); in Edit its short word stands beside
the icon where the row has room for that without a value leaving it (`LeadButton`).

"Try" beside Delay is the same session with another thing in it: the screen turns black and white, and the bar has
the slider itself, since the main window is hidden behind the flash on a single screen: the same setting
(`set_on_screen_delay`), tried live and saved as it is let go. Beside it stands how long a flash takes to the lights, what is
set included.

A lamp of another brand that has a place in the room is set the same way and stands in the same bar. It has no channel, so
the page that opens the session gives it a number from the top (255 down) and names the light beside it (`lightId`); where it
looks is written to its record in the room. It needs no Hue: with none lit, only a Hue lamp is refused.

**One Rust session owns it** (`commands/on_screen/session.rs`, `OnScreenSession`), told on `on-screen://session` to
its windows and to the main one (`onScreenStore.ts`). While it is open Ambilight runs on the user's settings, borrowed
from whatever ran ([`lighting-transaction.md`](lighting-transaction.md)), so the session is over with its lights and
the lights with the session. The main window is hidden for that time where it stands on the same screen, and
comes back after it. A second press goes on with the other lamp in the window that is there.

**It ends by itself, whatever the page does,** because the overlay takes every click and has no title bar: Done and
Escape, a minute without a touch (`UNTOUCHED`, longer where one only watches or sets up a strip; the page reports keys and presses that tell Rust nothing else), a mode
or an output chosen anywhere, a light test, LED Setup, another program in front, the user away, Hue lost for good, the
light coming from another screen, "Close Stuck Windows", and a page that has not asked for its session ten seconds
after its window came (`PAGE_SILENT`). A page that breaks ends it from its error boundary. The window goes first and
the lights change after, since a change of the lights can wait on a slow bridge.

"Test scenes" under Ambilight is that session again, with the app's own pictures in it (`model/pictures.ts`, drawn by
`PictureApp`) for every light to follow: a colour on each edge, a wheel, a sunset, drifting fields, a film between black
bars. The bar has them by name and goes three seconds after the last move. One only watches, so a quarter of an hour
without a touch ends it and not a minute. "Test picture" beside a lamp offers the same ones, the last chosen first; Rust
keeps which that was (`test_scene`), and another one is only drawn, with the lights as they run.

**A strip is set up on the screen** by "Set up on the screen" in LED Setup: one LED of it is lit, and the user presses on
the screen's edge where it is. The same session with nothing playing in it (`Shown::Strip`): the overlay has one LED after
the other lit (`light_on_screen_strip`), and `model/screenPresses.ts` says which, and what the presses come to.

- LED #1 and a second one say where it starts, which way it runs and how far apart its LEDs are. Then the LED that is
  thought to be at the next corner is lit, and where it really is says to the LED where the corner is. So a strip round
  the whole screen from a corner takes four presses where its LEDs were counted (a WLED device, a saved layout), and one
  more where not: the rest is lit and pressed where it ends.
- The stand's gap is what the lower edge has too few LEDs for. It is asked only where nobody has counted them and the
  strip ends past the stand, since a hole and a shorter strip look the same in numbers. The layout has a gap in the
  middle of the edge, and so has this. Two laps and a zigzag stay with counting by
  hand, and the button says so.
- The light is a test on that strip alone (`lighting_mode/stretch_test.rs`), over the LEDs on the wire: no layout is
  known, and nothing is painted and sampled, where neighbours and the two ends of a ring share a corner. The frame names
  the LEDs itself (`CapturedFrame::lit_leds`). Each one retunes the test that runs, so the lights come back with the end as they do from any. A test that is over,
  for an unplugged strip, a mode or a user who left, ends the session (`strip_test_is_over`), behind the turn
  at the lights: its windows need the main thread, which a computer going to sleep has wait for that turn. And the end of the session
  ends that test and no other.
- What was found goes back with the session that is closed (`found`) and is an unsaved edit in LED Setup: the picture
  there is the check, and Save is the user's. Nobody has to stay near the mouse for five minutes (`UNTOUCHED_STRIP`),
  since one gets up to look behind the screen. No picture is captured, so it works on Linux too.

**What is dragged is kept as it is let go, by Rust.** Each move goes to the worker's cell alone, over the room as it is
saved (`set_on_screen_look`), at most one a frame and one on its way (`dragSender.ts`); the one with `keep` is written to
the record of every part of the lamp. A record is needed for that, so the Hue page first saves the place of a light the room has
never seen. An end takes the unsaved ones with it, and the room is read from the file again.

**Nothing of ours is in what the lights follow, but for the picture that is meant to be.** The overlay is kept out of
the capture ([`capture-source.md`](capture-source.md)). "Test picture" and "Try" have a window under it that Ambilight
sees (`PictureApp`), black until its lights are up. Where a window cannot be kept out, on Linux and on Windows before
2004, there is no button: a lamp set elsewhere can be put back to its place on the Hue page, and no more. A small picture
stood on that page to be dragged instead, and every other user read it as one more thing to understand.

**The veil lies on the film and not on its black bars.** The worker says with each frame where the content is
(`Content`), and the session carries it.

**The last press wins.** Every press that starts or ends a picture is counted (`scene_presses`), a start asks before
each slow step whether it is still the last one, and what ends late leaves alone what was pressed since. The interrupted mode is
still the one every window and the tray read as the mode that runs, where a press on it is otherwise none, so both ask
whether something is set on the screen (`isOnScreen`, `rerun_tray_lighting`), and mark no mode meanwhile.

## Capabilities

**Each window is granted the plugin, core and app calls its own frontend makes, and nothing
else.** `src-tauri/capabilities/`, one file per window. Every entry is an explicit identifier — no
`core:default`, no `<plugin>:default` — because a default set is how a window came to hold the
whole menu, tray and `image:from_path` API, every store command, `updater:*`, and write access to
the app data directory without a single call site for any of them.

| Window | Granted |
|---|---|
| `main` | event listen/unlisten; the window getters and setters `windowLifecycle.ts`, `windowGeometry.ts`, `windowAnimator.ts` and `windowApi.ts` call, plus `start_dragging`; `log`; autostart enable/disable/is-enabled; `dialog:open`; `fs:read-file` scoped to `$APPDATA/room-map-backgrounds/*`; `opener:open-url` scoped to `https://lumasync.app/*` and the repository's front page, `issues/new*`, `discussions*`, `releases/tag/*`, `LICENSE` and `docs/guide/*`; `notification:is-permission-granted`; `process:restart` |
| `on-screen-area-*`, `on-screen-picture-*` | event listen/unlisten; `log` — no window API at all |
| `calibration-overlay-*` | nothing: a static page fed by an initialization script, no IPC |

Some grants have no call site in `src/`, because the caller is a script Tauri or a plugin injects
into every webview. `start_dragging` and `internal_toggle_maximize` are `data-tauri-drag-region`'s
press and double-click. The bar has the first alone, and stops a double press in the page, since it is
never maximized. On macOS a press on the main window's title bar or the bar goes
to `start_window_drag` instead: tao's `drag_window` starts the drag from `NSApp.currentEvent`, read
when the IPC lands, which by then can be the mouse-up or another window's event, and the window
jumped sideways to anchor on that point. `start_window_drag` builds a mouse-down at
`mouseLocationOutsideOfEventStream` and does nothing once the button is up; `handleDragRegionPress`
(the title bar's and the bar's) stops the single press before the script's document listener sees
it, so only the title bar's double-click reaches Tauri; `internal_toggle_devtools` is the debug-build devtools
shortcut; `notification:is-permission-granted` is the plugin's `window.Notification` shim, which
asks once at load; `opener:open-url` is the opener plugin's handler for `<a target="_blank">`, which
is how the About link and the Settings → Help links open. "Report an issue" only pre-fills GitHub's
new-issue form (version and OS family, from `helpLinks.ts`) in the user's browser; nothing leaves
the app, and the user reads, edits and submits it there or closes the tab. Each
link has to lie inside the scope: one outside it is refused without a word.

No window holds a store permission: the store plugin is gone, and `shell-state.json` is read and
written only through the shell-state app commands (see
[`contracts-and-state.md`](contracts-and-state.md#shell-state-ownership)). The updater,
notifications and log-directory reveal all run through app commands that call the plugin from
Rust, where the plugin ACL does not apply. `copy_background_image` is checked against the fs
plugin's global scope, which the dialog widens to the picked file — capability scopes play no part
in it.

**App commands are ACL-scoped too.** `build.rs` declares an app manifest (`APP_COMMANDS`), and
with one Tauri admits a `generate_handler!` command only from a window whose capability grants its
`allow-<command>` permission. Without it, a window over the screen could call `pair_hue_bridge` or
`download_and_install_update`. Three guards keep the lists honest:
`verify:shell-contracts` holds `APP_COMMANDS` equal to the handler list;
`verify:window-grants` (`scripts/verify/window-grants.mjs`) walks each window's entry modules,
keeps the exports something live imports, and fails on any command that code can invoke and the
window is not granted, and on any grant no code of that window can reach; and
`capability_policy.rs` resolves every command against every window.

**`src-tauri/permissions/autogenerated/` is committed, not ignored.** tauri-build writes an
`allow-`/`deny-` file per `APP_COMMANDS` entry there on every build, never deletes one
([tauri#14320](https://github.com/tauri-apps/tauri/issues/14320)), and reads every file under
`src-tauri/permissions/` into the app manifest *whether or not* `build.rs` declares one. An ignored
copy therefore survives a switch to a branch without the manifest and turns on command gating that
the branch's capabilities grant nothing for — every app command refused, the updater's startup
check first. Committed, the files leave with the branch. `verify:shell-contracts` holds the
directory to exactly one file per `APP_COMMANDS` entry, so a stale file cannot keep a removed
command grantable. Two checkouts must not share a Cargo target directory either: the `lumasync`
package builds under the same hash in every worktree, and one branch's generated ACL has been seen
inside another branch's binary that way.

| Window | App commands |
|---|---|
| `main` | every one its `*Api.ts` bridges reach, and `simulate_hue_fault` for the dev mock's panel, which passes it through to Rust from this window |
| `on-screen-area-*` | `get_shell_state` (the language and the interface size); `get_on_screen`, `open_on_screen` (another lamp), `close_on_screen`, `touch_on_screen`, `set_on_screen_look`, `set_on_screen_delay`, `set_on_screen_picture`, `subscribe_on_screen_colors`, `read_light_areas`. No settings write: Rust saves where a light looks |
| `on-screen-picture-*` | `get_shell_state` (the language at boot); `get_on_screen` (what to draw) |
| `calibration-overlay-*` | none |
| no window | `request_notification_permission` — registered, but nothing in the frontend calls it. The bare mode and Hue commands the lighting transaction replaced ([`lighting-transaction.md`](lighting-transaction.md)) are no longer registered at all |

`subscribe_on_screen_colors` is refused to any overlay but the open session's. `subscribe_room_lights` and
`unsubscribe_room_lights` are the main window's, the one with a 3D room. Two withholdings are
deliberate even though the walk reaches them. `replace_shell_state` belongs to the main window: it is
the migration write-back, which the main window runs at boot before any other window exists, and a
refused write-back in another window is logged, not fatal. `patch_shell_state` is the main window's
too: the others only read the shell state at boot, and the bar's place is saved by Rust. The overlays
and the bar cannot reach pairing, credential migration,
the update check or install, or the migration write-back; `capability_policy.rs` names those
explicitly.

A missing grant fails only at runtime, as a rejected invoke in that one window.
`ipc_tests/capability_policy.rs` resolves the real capability files per window label and asserts
the tables above plus a list of removed grants, and reads through the real fs plugin to check the
scope. A new plugin or core call from the frontend needs its identifier in that window's capability
and a row in the test. A new app command needs an entry in `build.rs`, a grant in each window
whose code calls it, and a row in `APP_POLICY`; the three guards above fail until all of them
agree.

## Gotchas

- **An async `listen()` registration carries an `alive` flag.** The unlisten function arrives with the promise, and unmount can win that race; without the flag the handler registers after cleanup ran and never comes off. StrictMode's double mount hits it on every dev launch (`useTrayIntegration.ts`, `useLightingRuntime.ts`, `useOnScreenSession.ts`).
- **Dismissing the update prompt records the dismissed *status*, not `idle`.** Setting `idle` let the progress listener write `downloading` on its next tick and reopen the prompt (`useAutoUpdater.ts`, `dismissedStatus`). A download cannot be dismissed at all: the app relaunches when it is done.
- **Setup does not include the room map.** The two are separate surfaces despite both being setup-shaped; the list only links to the room for whoever has no light.
- **Native fullscreen draws a second title bar over the custom amber one.** Tauri/tao has an open upstream bug (`tauri-apps/tauri#5115`, `tao#548`) that re-applies the system `NSTitledWindow` styleMask during the fullscreen transition, so a delegate patch loses the race. `macos_window.rs` forbids native fullscreen instead of fighting it: `NSWindowCollectionBehavior::FullScreenNone` removes the fullscreen pathways, and the green button then zooms instead. It stays enabled in full: tao answers `is_maximizable` from that button, Tauri's `internal_toggle_maximize` checks it, and while it was disabled the title bar's double-click neither zoomed nor restored. Compact turns it off on purpose (`applyModeLimits`, below). A zoomed window does not persist its geometry (`persistWindowState`), so the next launch opens at the size the user chose rather than at screen size. The zoom itself goes through `animate_zoom_on_run_loop` (`macos_window.rs`): `zoom:` animates in a run-loop mode that blocks the main thread, so WKWebView commits no frame until it ends and the page jumped into place at the end (tauri-apps/tauri#13898). A `windowShouldZoom:toFrame:` added to tao's delegate class declines it and runs the same frame change through the window's animator with AppKit's own duration, so the animation stays native and the page follows it. Unzoom returns to the frame recorded before the zoom.
- **Compact mode is not a narrow full mode.** It has its own layout, `LightsCompact` (`features/lights/ui/`); a component added only to the full layout simply does not exist for compact users.
- **A popover in compact has to be portalled and placed from a measured height.** The compact layout scrolls (`overflow-y: auto` in `LightsCompact.module.css`), which clips anything anchored inside it, so the shared `Popover` renders through a portal into `document.body` at a fixed position computed from the anchor's rect. The position is set in a layout effect from the popover's measured height, before the first paint of each opening, and it stays unplaced until then so a `"fit"` popover sizes to that opening's content. An estimated height left it hanging off-screen at 320×480; one that fits on neither side takes the roomier one and scrolls inside.
- **`RoomMapEditor` is among the largest single pieces of UI in the codebase**, at the head of a large `features/room-map/` tree, for a surface most users never open. Worth knowing before adding to it. The section itself is `RoomMapSurface`, which owns the map and shows the editor as its Edit face; it lives in its own feature module, the same way `CalibrationPage` does: `SettingsLayout` is a router, not an owner.
- **No strip locks a mode, and a finished Hue setup switches Hue on.** One without a layout once did (`canEnableLedMode`), for Hue and every other strip too, and beside Hue the user had to let go of it. It is lit in one colour instead (`device-output.md`). Completing Hue setup (the start config going from missing to present after launch) switches Hue on, mirroring the strip below (`useFinishedHueOn`). A pairing that lands while the start config is already present counts too: a bridge whose key was lost (a keychain entry gone, a debug build reading its own file) keeps its bridge and area, so re-pairing it never crossed that edge and Hue stayed out of the outputs. Pairing is the user asking for Hue, so it also switches on a Hue they had turned off, and starts it if a mode is running: one that is switched on and was left out gets one more try (`retry_light`), which joins it. That goes by the saved switch and by whether Hue streams, never by `Light.on`, which stays true while the row still asks for the pairing that was just made. An area that only comes back in the same session was no press: Hue is tried again and its switch stays as it was. Off and the output rows are never locked; only a transition disables them.
- **A light the user adds is switched on with it, by Rust.** `add_light` does it in its own write, by the rule every switch follows, so the window sends no second choice. A strip that is given another device keeps its switch, unless it had no device and so no switch. One that comes back by itself leaves the switches as they were: on the registry's edge, a launch or a replug turned USB back on, and saved it, for a user who had turned it off.
- **Bootstrap must not strip `usb` from the output targets when nothing is connected yet.** The launch restore races the strip, which waits out the ~2 s bootloader settle before it can report anything; roughly a quarter of starts used to drop the user's persisted USB target that way. The target is kept, the light's own row says that it is not connected, and Rust resumes the restore when the strip connects (`lighting-transaction.md`, "The launch's wait for a strip").
- **A saved port refused at launch drops `usb` for the session, and nothing is saved.** Which refusals count, and when, is Rust's (`lighting-transaction.md`, "A saved port refused at launch leaves this session only"). The window raises the notice from `usbHeldOutReason: "portRefused"`, from the first snapshot too since Rust can have met the port before a window was there, and picks the text by whether `hue` is in the same snapshot's selection: "switched to Hue only" is said only when it is.
- **Switching a light off in a running mode re-applies the mode on what stays; it never calls `stop_lighting` for one light.** `stop_lighting` is not a USB stop — it turns the whole backend mode Off, so removing USB from `[usb, hue]` that way took the worker feeding Hue with it while the stream stayed open, holding the bridge's one streamer slot and keep-aliving its last frame. The transaction re-applies the mode on the targets that stay (`lighting-transaction.md`, phase 2), which stops the old worker and starts one that never plans the removed output, so an unplugged port is never opened. The switch is saved; an unplug saves nothing: a cable falling out is not the user giving up the strip.
- **The window only says what an unplug did; it changes nothing.** Rust sees the port go, takes `usb` out of the session or ends the mode, and puts it back on the replug (`lighting-transaction.md`, "`usb` that is only missing"). The notice comes from `usbHeldOutReason`, one text for "the other lights carry on" and one for "lighting is off". The first snapshot is a baseline for these two: an unplug from before this window is not news.
- **A strip that comes back while it is off gets a small notice, not light.** It stays off when it is there at launch or on a replug, and `STRIP_OFF` names it and offers "Turn on" (its switch) and "Don't show again" (`hideStripOffNotice`); Settings → General, "Say when a strip is off", brings it back. It is told from the first snapshot too, and its 8 s run only while the window is on screen, since a launch often ends in the tray. An action that answers a notice for good is marked `dismisses`, or the pointer that pressed it would hold the notice up. In compact the second action waits behind the toggle, which such a notice always has, and the opened strip puts both actions under the sentence: beside it they left the sentence a column one word wide.
- **A Hue left out of the mode says so for longer than its notice.** A bridge held by another session answers the reachability probe, so while the #441 busy notice said Hue was not running, its word read OK. The runtime snapshot carries the reason (`hueHeldOutReason`) until Hue joins or the user chooses again, and the light's word says it (`contracts-and-state.md`, "The list of lights"); only the notice has a timer. It yields to a live Hue session, so a stop that timed out and left Hue listed active still reads Lit beside its stop-failed toast.
- **Removing Hue from a running mode lets the worker go of Hue before the stream stops, and Off stops the worker before Hue whatever the targets.** A stop under a worker still holding its handle on the Hue sender waited out 3 s, reported `HUE_STOP_TIMEOUT_PARTIAL`, and ran the #425 light restore with the sender alive; on the HTTP fallback the next frame painted the restored lights again. The transaction's phase 3 ("Hue down, after the worker has let go") owns this now, and the reasoning is in `hue.md`. Since the worker follows the Hue runtime's live output slot it lets go at its next frame on its own, so the sender's exit no longer depends on this order; the order stays anyway.
- **The Devices Hue page stops Hue through the transaction, never with a bare stream stop.** Stop retrying (reconnecting) and Retry stop (partial stop) used to call `stop_hue_stream` straight from the bridge card (now `HuePage`), under whatever mode was running — the #445 hole with a different button. They are Hue's switch pressed off, saved like it: Hue leaves the running mode first, and a mode that ran on Hue alone ends the way Off does. It used to be for the session only, and the next start brought back a Hue the user had stopped. A stop the bridge did not confirm is asked for again by the same press; while the lights are off that press is the Off once more, so Hue stays switched on for the next mode. Start again and Reconnect try the light again (`retry_light`, or its switch where Hue is off): Hue joins the running mode with a fresh stream, the button is disabled with its reason while lighting is Off, and a request that breaks is said under the row (`hue-restart-failed`), never only logged. The row keeps the state whose button was pressed until the answer is in, since the runtime passes through Idle on the way.
- **A toast's dismissal timer does not belong in the effect that raises it.** The USB-unplug toast was raised by an effect that also rewrote `selectedOutputTargets`, one of its own dependencies. The effect therefore tore itself down and cleared the timeout it had just scheduled, so the toast stayed on screen until something unrelated re-rendered it away. The timer now sits in its own effect keyed on the flag it clears — the shape any auto-dismissing surface should copy. `useExpiringNotice` in `src/shared/lib` is that shape.
- **The windows over the screen neutralise their background synchronously, before React mounts.** They are created transparent, but `styles.css` paints `--lm-bg` on the body before anything renders, so `main.tsx` clears html/body/#root backgrounds ahead of bootstrap, i18n, and React — otherwise the overlay flashes an opaque full-screen frame on open. The picture's is painted black there, since the capture sees it. Both also reset `color-scheme` to `normal` on the root: the app declares `color-scheme: dark` so native controls render dark, and a dark scheme lets an engine give an unpainted root a dark canvas instead of leaving it clear.
- **The chrome does not select; fields and copied text do.** `base.css` sets `user-select: none` on the body, so a drag across a row or a double-click on a label no longer highlights it. Inputs, textareas and editable text are set to `text` outright, never left to `auto` under a `none` ancestor, and so are `code` and `pre` (fault codes, an error's stack). Anything else a user copies opts in with `data-selectable`: a `SettingRow` value (addresses, ports), an error `RowNote`, a fault's details, the updater's error and release notes, the stats values. The opt-in has no specificity, so a component must never set `none` on a field itself.
- **One scroller per popover, and macOS hides a second one.** The shared `Popover` scrolls its content, so a child that scrolls itself and reaches over the popover's padding (a negative margin, so its bar runs along the border) overflowed the popover's own box by that reach. macOS overlay scrollbars take no room and the extra box never showed; Windows' classic bars do, and the room map's object list and the scene library drew a second vertical bar and a horizontal one. Such a child passes `childScrolls`, and the popover's box stands down. Check a nested scroller on Windows, not on a Mac. What is in it counts by its own height alone (`inner`, `overflow: clip`): a row that rises 4 px into place counted as something to scroll to, and a scrollbar came and went as each menu opened.
- **The app is dark-only, and says so to the engine rather than to the OS.** `:root` carries `color-scheme: dark`, which is what turns select popups, number spinners, checkboxes and scrollbars dark. A `prefers-color-scheme` branch — or a Tailwind `dark:` variant, which compiles to the same media query — follows the *OS* setting, so on a light-mode machine the body was a light gradient and those variants picked their light half. Neither exists any more, and neither comes back.
- **A frame of the lamps' colours renders no React.** `useOnScreenColours` and `useRoomLights` hand each one to `LampDot`, which writes the colour on its own element: as state it rendered the overlay up to 60 times a second beside whatever plays on the screen. The app's own pictures draw 30 times a second, which is all the capture takes.
- **The windows over the screen are kept, not destroyed, between sessions.** A destroyed webview window is never freed: a bare Tauri 2.12.1 app that builds and destroys one window three times ends with three `TaoWindow`s alive in `NSApp.windows` (tao keeps its NSWindow). `end_session` hides the overlay and keeps its label (`Inner.idle`), and the picture's the same way (`idle_scene`); the next open moves it onto the display that is followed, reloads its page so it reads the new session, and shows it. Anything else the sweep finds is still destroyed, and a kept window that is gone or will not come back is replaced by a new one. The price is memory: a full-screen page keeps its process alive after the first session until quit (about 150 MB of physical footprint on macOS, measured 2026-10-14 for the overlay this one replaced).
- **The app's own picture is a window Ambilight captures on purpose, under the overlay.** Every start raises it and then the overlay over it — same level, and shown last it would lie on top. On macOS the session's capture filter leaves the whole app out; this window is excepted (`set_capture_excepted_window`, `with_excluding_applications`' second argument) once it is on screen, since ScreenCaptureKit lists no window that is not, and the update blocks until it is applied. `PictureApp` draws nothing until the session is no longer `starting`, which Rust says only after the filter and Ambilight are both up. Windows leaves the window unprotected, which is all it needs. The pictures (`light-area/model/pictures.ts`) are pure functions of size and time, so a moment always draws the same frame.
- **The windows over the screen get `ClearErrorBoundary`, not `GlobalErrorBoundary`.** Its fallback renders nothing: a card there would blanket the screen. The overlay takes every click, so clear is not enough, and the boundary ends the session as well. The main window keeps the amber-card `GlobalErrorBoundaryWithI18n`.
- **Boot restores the persisted UI mode, and the "flash" that once forbade it was never possible.** `restoreWindowState` used to carry a note that writing a persisted full-mode size at boot "would produce a visible big→compact flash before React mounts". The main window is created with `"visible": false` and nothing in Rust shows it, so the only `show()` is `showAtLaunch`'s (`launchShow.ts`), which `initWindowLifecycle` reaches after the size and position are applied. There was nothing on screen to flash. Boot now restores position at the created (compact) size, then calls `resizeToMode(mode, { animate: false })` to grow around that centre, reusing the manual-toggle path rather than reimplementing the monitor clamp and full-size memory. Two ordering rules hold it together: `sink.setUIMode` runs *before* `initWindowLifecycle`, or the shell appears full-sized still rendering compact; and `animate: false` must bypass `animateWindowRect` rather than pass it a zero duration, which would make `t` NaN and spin the loop forever.
- **Whatever fails at launch, the window is shown.** It is created hidden, so a launch that broke before the show looked like no launch at all, its error screen included. `showAtLaunch` is called from three places: `initWindowLifecycle`, whether or not placing the window worked; bootstrap's failure path, which also draws the layout the frame is really sized for and still asks for the lighting restore; and the main window's error boundary. It does its work once a launch, so a crash hours later in the tray brings nothing up, and it keeps a `--tray` launch in the tray. A corrected window position that cannot be saved is logged and the launch goes on. The move, resize and close-to-tray listeners are registered after a failure too, or that window's place would go unsaved all session; the full size is remembered only from a frame that was grown to full (`framedUiMode`), not whenever full is the saved mode. Shown and placed are separate marks in `sessionStorage`: a page reload leaves a placed window alone, and places one that was only shown.
- **The launch reads the shell state once and writes none of it before the window shows.** Bootstrap's read is handed to `initWindowLifecycle({ state })`, which passes it on to `restoreWindowState(state)` and `resizeToMode(mode, { state, persist: false })`. Each used to read the state again, one after another, so the in-flight sharing in `windowShellState.ts` never covered them. And growing to the saved mode saved that same mode and the unchanged centre back, two synced writes on the way to the first frame. Everything the first frame draws from stored state is set before that await: the layout, the Hue facts, and the section on a reload. Set after it, the first frames drew defaults and then settled. The window stays hidden until then, and there is no loader. The launch takes about half a second in a debug build, so a loader would only flash one frame and then swap it for the page. Revisit that only if a release build's first launch passes a second.
- **Launch timing is in the log.** `startup_timing.rs` logs milliseconds since `run()` for setup and the main page load, together with the epoch of `run()`. `markStartup` (`shared/lib/startupTiming.ts`) logs each frontend step with its epoch: running, language, root module, shell mounted, window shown, bootstrap done. Subtract the epoch to read a launch step by step.
- **The Windows child-HWND sweep may add `WS_EX_TRANSPARENT` and must never add `WS_EX_LAYERED`.** WebView2's children (`Chrome_WidgetWin_*`, `Chrome_RenderWidgetHostHWND`, `Intermediate D3D Window`, all owned by `msedgewebview2.exe`) do not inherit the parent's ex-style, which is why `propagate_transparent_to_children` exists at all. But a window handed `WS_EX_LAYERED` through `SetWindowLong` "will not become visible until `SetLayeredWindowAttributes` or `UpdateLayeredWindow` has been called for this window" (Win32, *Layered Windows*), and nobody calls either on a window we do not own — so ORing that bit onto the WebView2 subtree makes it paint nothing. The overlay opens blank. `schedule_clickthrough_resweeps` then repeats the marking on a decaying schedule, which turned a race into a certainty rather than causing it. The sweep now sets `WS_EX_TRANSPARENT` alone, checks `SetWindowLongPtrW` against `SetLastError(0)`/`GetLastError` (a cross-process/UIPI refusal must be visible, and the call returns 0 both for failure and for "previous value was 0"), and follows it with `SetWindowPos(SWP_FRAMECHANGED)`, because an ex-style written this way is cached until a frame change is forced. The bits stay idempotent, so a re-sweep that finds an already-marked child is free.
- **Hit-testing is already covered by the top-level, so the child sweep is a belt, not the braces.** `set_ignore_cursor_events(true)` has tao set `WS_EX_TRANSPARENT | WS_EX_LAYERED` on the *outer* window and apply it with `SetWindowPos(SWP_FRAMECHANGED)`; a top-level that is both layered and transparent is skipped by hit-testing entirely, so the mouse never reaches its children in the first place. That top-level demonstrably stays visible with `WS_EX_LAYERED` on it — tao never calls `SetLayeredWindowAttributes` either, and layered+transparent Tauri overlays render on Windows in the field — while a layered *child* is the case the Chromium/CEF "blank child window" reports describe. The CI probe settled the observable half on 2026-08-18: with the bit on the children the whole display goes solid black, without it the overlay draws over the desktop, and hit-testing falls through in both cases — so the bit was the whole blank-overlay fault and never bought any click-through. Why a layered top-level renders and a layered child does not is still a reading (DWM composition carrying the former), not a measurement. `LUMASYNC_WIN_OVERLAY_SWEEP` exists to settle which half is actually load-bearing on real hardware: `off` (no child touched), `transparent` (default), `transparent+layered` (reproduces the ≤1.5.5 behaviour). It is read once per process through a `OnceLock` and governs the initial sweep and every re-sweep alike.
- **A transparent overlay must not set `background_color`.** `WebviewWindowBuilder::background_color` writes both layers, and on Windows the *window* layer drops the alpha channel: tao stores the RGB and answers `WM_ERASEBKGND` with `CreateSolidBrush` + `FillRect`, so `Color(0, 0, 0, 0)` erases the client area to opaque black. The webview layer ignores the value anyway — wry forces `(0, 0, 0, 0)` whenever `transparent` is set — so the call could only ever hurt. `focusable(false)` is set instead, which is `WS_EX_NOACTIVATE` on Windows and `canBecomeKeyWindow: NO` on macOS; a click-through overlay has nothing to type into and must never take activation.
- **On macOS a window shows over another app's fullscreen Space only by three things together, and what is set on the screen has two of them.** `elevate_overlay_window` (`macos_window.rs`, called from `on_screen/windows.rs`) gives its windows `CanJoinAllSpaces | FullScreenAuxiliary` and `NSStatusWindowLevel`. AppKit lets a `FullScreenAuxiliary` window into *another* app's fullscreen Space only when the private `_allowedInOtherAppsFullScreenSpaceWithCollectionBehavior:` says yes, and NSWindow says yes only for a non-activating `NSPanel`: a window opened on the desktop stayed there when the user moved to a fullscreen app, whatever the activation policy, and neither `orderOut` nor a fresh `orderFrontRegardless` moved it. tao's `TaoWindow` answers that query itself — yes for a window `elevate_overlay_window` marked (an associated object), NSWindow's own answer for every other. Turning the windows into panels with `object_setClass` did the same but cannot stay: AppKit registers a key-value observer on every window (`_windowLayerContext`) and removes it in `-[NSWindow dealloc]`, and removed under a class other than the one it was added under it throws `NSRangeException` and aborts the app, measured in a bare AppKit harness. The selector is private; on a macOS without it a warning is logged and the windows stay on the Space they were shown on. That alone was not enough, found in the real window: (1) a window takes its Space when it is first shown, so both are built hidden and shown once elevated; (2) a regular Dock app's windows are not put over another app's fullscreen Space, and activating it pulls the user to its main window's Space. An app that runs as an accessory (`ActivationPolicy::Accessory`, no Dock icon) has neither, and the app used to be one while its LEDs were on the screen. What is set on the screen is pressed in the app and takes the focus, so it stays a Dock app, and over a film in another app's fullscreen Space the overlay is not to be had: play it in a window. Not tried on a Mac. The calibration overlay (`overlay_window.rs`) is only `always_on_top`, which does not reach a fullscreen Space. A new overlay that has to show over fullscreen content needs the same treatment.
- **A command that builds a window is async and hands the build to the main thread.** On Windows a webview built from a sync command never finished (Tauri documents the deadlock on `WebviewWindowBuilder::build`): a full-screen overlay stayed a black 800×600 window with no controls, nothing logged, and the app had to be killed. `open_on_screen` and `open_display_overlay` are async and run their whole open through `main_thread::on_main` (`run_on_main_thread`, awaited). Moving the open to a worker thread instead also fixed the hang but broke ordering: the page could ask for its session before it was recorded and stay blank, and a close could overtake the open and leave an overlay nobody recorded. Once it runs, each open is still one main-thread step that no close lands inside, the nested pump below being the one way in; a close sent before the open reached the main thread runs first, so the calibration page waits for an open in flight before it closes (`closeActiveDisplay`).
- **On Windows an overlay is placed in the display's physical pixels**, because a logical position is converted with the scale of the monitor the window is still on. The build and the reuse path share `place_on_display`.
- **The `OverlayState` lock must not span `build()`.** `open_display_overlay` reads the previous label and computes the next one under the lock, releases it, does the window work, then re-locks to commit — hence the split between `run_overlay_open_transition` (sequencing, pure) and `apply_overlay_open_transition` (bookkeeping, pure). Holding the guard across `WebviewWindowBuilder::build()` deadlocks the main thread on Windows: wry/webview2-com runs a nested message pump inside `build()` (`wait_with_pump`), which dispatches queued tray-menu and IPC messages re-entrantly, and `std::sync::Mutex` is not reentrant. The tray's Close Stuck Windows rescue cannot recover from that, because it needs the same main thread.
- **Windows overlay behaviour is unverifiable anywhere but Windows.** Nothing in CI or on the other two platforms enters these code paths, and the Rust cross-check dies in `aws-lc-sys` on macOS, so the first compile of a change here is the `windows-latest` CI job. The bench recipe, in order: **T0** — an external HWND probe over the overlay's tree, dumping the ex-style in hex plus `GetLayeredWindowAttributes` for the top-level and every child, and `WindowFromPoint` over the overlay area. **T2** — three runs with `LUMASYNC_WIN_OVERLAY_SWEEP` set to `off`, `transparent`, `transparent+layered`, comparing whether the overlay paints and whether clicks reach the desktop underneath. **T3** — the calibration overlay against what is set on the screen. **T4** — while wedged, does the tray menu open at all? If it does not, the main thread is blocked and the fault is the lock, not input routing. T0 and T2 no longer need a human: the `windows-latest` CI job runs them and gates on the result, keeping the `overlay-smoke-windows` artefact — see [`build-and-release.md`](build-and-release.md#the-windows-overlay-probe).
- **The tray's Close Stuck Windows is a backend-only rescue, and that is the point.** The overlays are `closable(false)`, `skip_taskbar(true)` and undecorated, so one that captures input rather than passing it through leaves no title bar, no taskbar button, and nothing clickable underneath. `close_all_overlays` ends what is set on the screen and closes the calibration overlay from Rust, then shows the main window. Depending on a round trip through the webview is exactly the assumption a wedge invalidates.
- **Only a user-driven resize records the window size, and it records the *inner* rect.** `persistWindowState` saved nothing but the centre, and `lastFullSize` was written in exactly one place — `resizeToMode`, when *leaving* full. So dragging the window edge was never persisted: a reload restored the size from the last compact↔full toggle and the window snapped back. The debounced `onResized` path now captures it, but `resizeToMode` passes `captureSize: false`, because at boot it runs while the window is still at its created compact size and capturing there wrote 320×452 over the size it was in the middle of restoring — the existing "re-entering full does not overwrite the remembered full size" case catches exactly that, and did. The stored value is logical **inner** px to match what `resizeToMode` reads back; persisting the outer rect would restore a window one title bar taller each cycle. Compact is deliberately not recorded — it is a fixed tray popup, and `UI_MODE_SIZES.compact` stays its size.
- **A minimized window records nothing, and a centre recorded from one is no saved place.** Windows reports a minimized window's frame as 160×28 at (-32000, -32000), and the debounced `onMoved` persist wrote it. A launch after a shutdown, crash or update that found the window minimized clamped that centre into the corner of the nearest screen and grew `lastFullSize` (144×19) to the full floor. `persistWindowState` now skips a minimized window as it skips a zoomed one, and older state heals itself: `restoreWindowState` reads a centre past -30000 on both axes as no saved centre, and `resizeToMode` ignores a remembered full size below the compact floor and uses the first-run size instead.
- **Compact cannot be zoomed, and leaving a zoomed full window unzooms it first.** Zoomed, compact's fixed 320 px layout stretched across the screen, and its title bar had no room for three window controls — the close button was clipped. `applyModeLimits` sets the window maximizable only in full, which on Windows and macOS also stops the drag region's double-click (Tauri checks the same flag); tao ignores the flag on Linux and answers it with true, so the title bar stops a compact double-click before Tauri's script sees it. The Windows/Linux title bar draws no zoom button in compact. `resizeToMode` reads the rect it leaves full from, so a zoomed window gave it the screen's size; that became `lastFullSize` and came back as an ordinary window over the screen's edge. It unzooms before the read, only on leaving full, so an Interface size change in a zoomed window stays zoomed, and waits until the window reports the unzoom, since GTK's goes through the window manager. macOS is left zoomed: AppKit runs the unzoom as an animation that ends long after `unmaximize` returns, its zoom is only a frame the mode resize replaces, and the size remembered before the zoom stays.
- **A target window size is clamped down to the work area, and never up.** `ensureWindowRectOnScreen` only ever moved a rect — width and height passed through untouched — so the 900×620 full default, and any `lastFullSize` remembered from a bigger display, were applied to whatever screen the window happened to be on. Too tall and the bottom edge is off-screen with the resize grip on it, so nothing the user can do brings it back. `fitSizeToWorkArea` shrinks the target in `resizeToMode`, and the same clamp applies to `setMinSize`: a floor larger than the screen is worse than none, since the OS then refuses every resize that would fit. It reads `Monitor.workArea`, not `Monitor.size`, so a tall taskbar counts — and falls back to full bounds when a platform reports no work area, because a missing dock inset must not silently turn the clamp into a no-op. A remembered size is never grown: since #286 the full size the user chose wins. The one exception is a genuine first run, with no remembered full size, where 900×620 is scaled uniformly toward 62% of the work area of the window's own monitor, floored at 900×620 and capped at 1.6× (1440×992) before the same shrink clamp — a fixed default is a postage stamp on a large display, and there is nothing the user chose to respect yet. Note the position clamp still uses full monitor bounds; `WINDOW_EDGE_MARGIN = 0` is deliberate there and left alone.
- **The App content slot is a flex column, and an in-flow banner above a `height: 100%` layout is why.** The notice slot and `SettingsLayout` are siblings inside the `absolute inset-0` slot, and both compact (`LightsCompact`'s `height: 100%`) and full (`h-full`) size themselves to the whole slot. As a plain block column the banner therefore pushed the layout down by its own height and the backdrop's `overflow-hidden` clipped exactly that much off the bottom — above the layout's own scroll container, so the lost strip was unreachable rather than scrollable. Measured in Chromium at 320×480: a 162 px banner took the entire compact scene row 78 px past the visible edge; full mode lost 58–73 px. The column plus a `min-h-0 flex-1` box around the layout makes the two share the height instead. The banner's own `flex-shrink: 0` is part of it — without it the banner gives up height rather than letting the layout scroll. Separately, the banner wraps its actions onto a second row below 480 px: unwrapped it is 132–162 px against the `< 80 px` this surface is documented to cost, and only compact ever reaches that width since full floors at 800. None of this is assertable in `happy-dom`, which has no layout engine, so `App.notices.test.tsx` guards the structure and this entry carries the numbers.
- **Every shell notice goes through one queue and one slot.** Nine toasts used to sit at fixed bottom offsets of `3.5rem` each while their real heights were 74–90 px, so they overlapped — the permission toast's only button among the covered — and several shared a slot outright; they were z-50 like `UpdateModal` and later in the DOM, so they drew over it outside its focus trap; and in compact the onboarding and offline banners together took over half of the 422 px body and arrived seconds apart, pushing the mode strip down ~200 px under the pointer. Now `buildShellNotices` (pure) turns every source into a `ShellNotice` — severity, `condition` or `event`, one action plus an optional second one, a stable id — and `orderNotices` sorts them by tier: error conditions (permission denied, capture stalled, no output, the calibration lock), error events (start, stop, preview-open failures), warnings (Hue left out or waiting, USB unplug and unsupported, Hue colour), then info (checking outputs, and last a failed startup update check). `useShellNoticeQueue` adds only what a source's timer cannot know; `ShellNoticeSlot` shows the top notice and a "+N" that expands the rest in place. Both modes put the slot in flow above the content, flush to its edges, so it pushes the controls and never covers them. Each notice is one 32 px strip line — a severity dot, one sentence, a text-link action, then × and the "+N" — with the text inset to the content below (12 px in compact, 22 px in full). The line was a rounded card with a left accent bar, a glyph, a title over a body and outlined buttons, 44–48 px each; the card read as decoration and the title and body said the same thing twice, so every notice is now a single sentence that leads with what happened. The action's 32 px hit area is the row's full height, not a box drawn round the label. A sentence that does not fit ends in an ellipsis: the native tooltip carries the rest, and because a tooltip needs a pointer, a cut line also gets its own toggle that wraps it. Whether the line is cut is measured (`scrollWidth` against `clientWidth`, re-measured on resize) and only while it is unwrapped, so the toggle that wrapped it stays to fold it back. Expanded, every line wraps. The dot differs in shape as well as colour — disc, diamond, ring for error, warning, info — so severity survives forced colours; the spoken label before the sentence carries it for a screen reader.
  - *Conditions clear by state, events by their source's timer.* The queue has no clock for either. What it adds for events: pointer or focus inside the slot holds any event whose source let go (released 1.5 s after it leaves), and an event raised while the update prompt was open waits under it and gets 4 s once the prompt closes. A × hides one occurrence, not the id — a source raising a new value, or the same one again after it cleared, is shown again. Retention is decided during render, not in an effect, or the card under a keyboard user's focus would unmount for a frame and drop it. The queue keys on the notices' content rather than the array, because callers rebuild the list on renders where nothing changed and the render-phase retention would otherwise never settle.
  - *Screen-recording permission is a condition.* It was an 8 s toast for a state that lasts until the user acts, so the explanation and the only button vanished while nothing had changed. The orchestrator no longer times a `permission`-bucket start failure out; it clears when a later mode apply succeeds (including the start the advisory probe ran ahead of — the probe cannot tell "denied" from "never asked") or when `useCapturePermissionRecheck` sees the non-prompting probe answer GRANTED, which it asks every 3 s while the window is visible and at once when the window regains focus. Only GRANTED clears it: the probe reads a failed call as NOT_REQUIRED.
  - *A page that shows the condition itself wins.* On Devices → Hue the bridge card's state already says what every Hue notice says — left out (auth, unreachable, config, busy), the boot retry, a Hue-only stop failure, the colour that could not reach the stream — so the strip said everything twice and its "Devices →" pointed at the page already open. A notice now names that screen in `shownBy` (`NOTICE_VIEW`), and `useShellNoticeQueue` leaves it out of `entries` while `currentNoticeView` returns it: full mode, Devices, with the mounted page reporting `hue` as its rail choice (`visibleDeviceCategory` in the navigation store). The filter sits after the occurrence tracking, not in the builder, so the notice keeps its occurrence while hidden: a × given before the visit still holds after it, and nothing is re-announced. A stop failure that also names the strip stays up, since the card knows nothing about the strip. Compact has no Devices page and hides nothing. Where the light's own word already says the whole of it, the notice goes: the launch waiting for a bridge an earlier session holds is its "Waiting", so only giving up raises the boot-retry notice. The notice and the card's partial-stop state also share one label, `hue:actions.stop`, since the same stop under two names read as two actions.
  - *No output and checking follow the Lights mode buttons.* They explain why those buttons are dim, so they show where the buttons are: in compact (where the stage says all but the check and its retry), and on the Lights section in full. Full mode used to draw its own copies inline on the Lights page (`OnboardingBanner`, `OutputCheckingNote`), in a second visual language, beside the queue's card for the same state. Only the queue says them now, and the page just disables what they cover. The full banner's two buttons survive as the notice's `action` and `secondaryAction`: once the bridge probe has given up, "Check again" leads and "Open devices" sits beside it. The second action shows on the full line and in an expanded compact strip, never on the compact line, which has room for one.
  - *A page with the lights in sight gives no line to what they say themselves.* That is compact and, in the full window, Lights (`saidOnView`). A notice with `saidOn: "lights"` repeats a light's own word, or the stage's one button, and leads to the same page: a strip unplugged while others go on, an unreachable bridge, a refused key, no area, no lights in it, nothing to light. The line pushed the page down to say it twice, cut in half. What the word cannot say keeps its line: why everything went dark, a bridge that will be joined by itself, an app that holds the area, everything about the capture. Which is which is decided in `buildShellNotices`, beside the notice, and against the words that stand there now.
  - *What the stage says, it says while the lights are off.* Its button stands in the line that says so. With a mode set and no light to use, the page said no word of why, so there "No light to use" keeps its line (`lightsOff`), in both windows.
  - *A light in trouble has a line where it has no word.* An event tells of a choice or a launch that went on without a light; a key refused in the middle of a run raises none, and once the status bar was gone Settings and Room said nothing. `light-fault:<id>` says it for every light whose tone is `fault`, lights on or off, one line each, in the light's name and word with the action of its row (`openLight`). It gives way to an event about the same light, which says more, and follows it; to the light's word on Lights and in compact, where it is only spoken; and to the light's own page (`stripNoticeView`, `DEVICES_HUE`). It waits 0.8 s: a strip reads as gone until its port is listed. A condition, but with a ×, because it can stand for good, a strip left at home. A light that settles by itself ("Connecting…") gets none.
  - *A bridge that answers again gets a notice of its own.* Nothing puts Hue back into a mode that went on without it, and the sentence that it cannot be reached had gone, or was no longer true. `HUE_READY` says so once, with "Turn on Hue", as a strip that comes back with USB off is told of (`useHueReadyNotice`). It waits a second first: a launch takes such a bridge back by itself.
  - *Full mode puts the slot on top, not bottom right.* It was a bottom-right stack while it held only events. Once it held conditions that can last a whole session, a floating card there covered the bottom right of the page at every scroll position, the end of the Lights column included, and put "no reachable output" about 400 px away from the dim mode buttons it explains. In flow at the top it sits directly above those buttons and covers nothing. The cost is that an event (a USB unplug) moves the page down by one card while it is up, as it already did in compact; only one card is ever in flow unless the user expands "+N".
  - *Spoken once, from outside the slot.* `ShellNoticeAnnouncer` is mounted once and speaks each occurrence once, when it first reaches the top — never while the prompt is open. A notice the page gives no line is spoken all the same, since nobody hears a word change, from a second region: in one, whichever came second would have taken the other's place. Cards carry no `aria-live`.
  - *Under the update prompt.* The slot renders before `UpdateModal` in the DOM, at z-index 45 against the prompt's 50, and is `inert` while the prompt shows. The prompt itself fits 320×480: its body scrolls and its actions stay pinned, and the card keeps clear of the bar at the bottom while the scrim still covers it.
  - *A background update check never takes the screen.* The startup check fails on every offline boot, and one that failed at the invoke layer on a broken build opened the blocking prompt labelled as a failed installation. Now `useAutoUpdater` separates the automatic check from one the user started. An automatic failure is logged with `[LumaSync]` and raised as an info event (`update-check-failed`), listed last, since nothing about the lights depends on it, and gets an 8 s timer that counts only while the window is visible, since the check usually finishes with the window still in the tray. Its "Try again" is a user check: the notice stays up with the button pending and no countdown while the check runs, and leaves when it answers — through the prompt if it failed again or found an update. The prompt's error wording follows the failed step (`phase: "check" | "install"`) rather than the code, because an invoke rejection carries none. Automatic checks are not only at launch: `useBackgroundUpdateChecks` runs one at start, then every 24 h while the app runs, and retries a failed one after 1, 5 and 15 minutes before falling back to the daily interval (`updateCheckSchedule.ts`) — a tray app runs for weeks, and the launch check fails on every boot that beats the network. The timer is re-armed at most an hour ahead and judged by the wall clock, because a pending timeout does not advance through sleep on every platform. A scheduled check is skipped while any check is in flight, during a download or install, and while the prompt shows an update or an error. An update put off with "Later" is checked again, so a newer one replaces it, and what a background check finds is offered in the title bar only (`UpdateStatusItem`). A check still in flight when the user moves on has no say: an install ends it, a prompt opened meanwhile stays up, and a failed "Check now" goes back to the update it started from. A saved change of channel withdraws the offer, which came from the feed just left, and asks the new one at once; Rust keeps no answer from a channel that is no longer the chosen one. Closing an install that failed looks the update up again: Rust hands what it found to one install attempt, so the old offer could only answer that there is nothing to install. Both ask the schedule for the check (`updateCheckRequests`) instead of running it themselves, so one that fails is retried in minutes rather than the next day.
  - *Nothing times out in the tray.* The queue's `suppressed` is the update prompt *or* the main window being off screen (`useWindowVisible`, not `document.visibilityState`, which WebView2 keeps `visible` in the tray). An event raised or let go while hidden is retained unseen and gets its fair look once the window is back; the update-check notice and the one that nothing could be set on the screen pause their own countdowns on the same Rust-backed signal. The live region is cleared when the notice it spoke leaves, so a screen reader never finds "Checking outputs…" standing there after the check.
  - *A failed settings write says so once.* `windowShellState.ts` latches every rejected shell-state write (`persistence/writeHealth.ts`) and clears the latch on the next one that lands; the shell turns it into one dismissible warning, `settings-not-saved`. Choices already applied — the language, stats for nerds — hold for the session, which is what the notice promises. The update channel still snaps back, because Rust reads that field off disk to pick the feed.
  - *Space is held, not jumped.* Checking outputs occupies the slot from the first frame, and "no output" replaces it in place. While boot is still pending, a slot that has shown something keeps its 32 px even when empty, so the strip does not rise and fall again.
  - *Actions only where a destination exists.* Hue auth, unreachable and not-set-up open the Hue category in Devices (`DevicesPage`'s `categoryRequest`, a nonce so asking twice counts); a vanished display opens LED setup, as the copy says; a failed Hue stop retries through `stopHueOutput`, never `stopHue`. A strip that would not stop has no button — the copy says to switch the mode Off instead — rather than a retry that could not reach it.
- **Frontend console output is bridged into the Rust log sink.** `src/main.tsx` wraps `console.log/info/warn/error` and forwards them into `tauri-plugin-log`, so frontend lines land in the same file as `log::info!`. Plugin-log records with a caller use targets shaped like `webview::<location>` (2.9.2 onward; earlier releases wrote `webview:<location>`, which fern's `level_for` inheritance — it only walks Rust's `::` separator — never matched). The debug logger keeps `Info` as its global floor, which covers frontend records under either shape, so do not reintroduce a `level_for("webview", ..)` as the only thing letting them through. A rejected bridge call is reported once through the original console.

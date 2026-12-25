# The light of an app

The user lists a game or a player and gives it a light. The light starts by itself when that app comes to
the front and ends when the app closes. This note is about knowing the app and deciding; what is done to
the lights belongs to [`lighting-transaction.md`](lighting-transaction.md).

Implementation in `src-tauri/src/app_light/`: `saved.rs` reads the list, `key.rs` is what an app is known
by, `rule.rs` decides, `watch.rs` runs it, and `windows.rs`, `macos.rs` and `x11.rs` tell what is on the
desktop. The shapes are in `src/shared/contracts/appLight.ts`. What it asks for is done in
`commands/lighting_mode/outputs/app_light.rs`. The list is a page of Settings, in `src/features/app-light/`.

## Decisions

**It starts after two seconds in front and ends only when the app closes** (`IN_FRONT_FOR`). Two seconds
keep a splash screen or a pass through Alt+Tab from doing anything. Closed means that the last window is
gone: another app in front, a second display or minimising ends nothing, and an app that goes to the tray
has no window left and counts as closed. Forums about lights and mice that follow an app are full of the
profile that drops on Alt+Tab.

**A gap under a second is not a close** (`GONE_FOR`). A game that changes its display mode makes its window
anew, and some start themselves again. So the end comes one to two seconds after the last window went.
Only a `Look` ends a light or wakes a quiet app, never another event that comes late: the new window can be
behind another app, where nothing but a look finds it. A look asks for everything first and is decided on
once.

**A choice by hand wins and stays, also after the app closes.** Every listed app open at that moment is
quiet until it is closed and opened again. All of them, or pressing Off in a game and then touching a
listed player on the second display would light the room again.

**The first of two listed apps keeps the light until it closes.** If another listed app is in front then,
its light follows without the light from before in between, and that stays the one from before the first.

**The lights belong to others first.** Nothing is decided before the launch has put its own light on,
while the user is away, or during a test, a picture of the preview, LED Setup or an edit of a scene (`Hold`);
what happened meanwhile is decided afterwards, after a return two seconds later (`SETTLES_IN`). The preview's
switch alone holds nothing, since it changes no light and can stay on all day. LED Setup and the edit are
held by the main window's page (`hold_preview`, `hold_app_lights`), which can go without a word: a page that
loads anew and a window that is put away let go of both (`page_leaves`). An edit is kept when its page is left,
so it holds only while that page is in front of the user (`useHoldAppLights`): on another page, in compact or
in the tray it would silence the rule for good, with nothing on the screen that says why.

**An edit of a scene goes on in the app's light and picks none** (`ScenePlay.adjusts`). Opening it, every
slider and mode set on its page, Reset and Cancel change the light that runs, for that run alone, and no app is
quiet for them; a scene or a mode pressed with no edit open is a choice. Sent as choices, the first move of a
slider ended the game's light and saved its look as the user's own. The Restart of a notice and a light's Try
again are sent as such a step too: they name the kind that runs, to start a capture or a worker that died, and
under an app's light that kind is the app's. An edit begun over one light is closed
where it finds another on its page again, an app's come or gone meanwhile (`strayed` in `Scenes.tsx`): Save
writes what runs.

**A light that did not start is not asked for again and again.** What ran before runs on, and the next try
is when the app comes to the front anew, after a return, after a hold, or after a change of the list. A
light that ends by itself, as when its strip is unplugged, makes its app quiet and gives nothing back.

**Other apps in full screen are one more row**, off until it gets a light, in the same rule. Its end is
the window closing or going back to a normal one. Minimising ends nothing (`Stands::Aside`): many games do that
by themselves when they lose the front, so the user who looks for another light in LumaSync's window would
have found the game's already gone, and back over their choice once the game returned. A listed app never
counts as another one, not even when its own light is gone.

**An answer can be late, so it says when it was made** (`Turn`). The rule and the user are on different
threads, and a start that was decided just before a choice by hand could take its turn at the lights after
it. `hand_choice` counts before it tells the rule, and `Turn::is_overtaken` compares.

## The page

Settings, Apps: a row for each app with the light it has, "Add app" with the apps open now, and the row for
other full-screen apps. It is a page of Settings since it is set up once and names are long; Lights keeps its
room, and compact leads there through the full window.

- **The window alone writes the list** (`appRulesStore.ts`, a read-modify-write like the scenes'), read with
  the boot read, so the page opens on it. What this build cannot read stays in the file where it is, and an
  entry that has a light without a name is shown by what it is known by, since Rust runs it.
- **The open apps are asked for at each press** (`list_open_apps`), as the user opens the game and comes back.
  Nothing of that list is kept. On Windows a left click on the tray icon brings that page back, and not compact
  (`ui-and-shell.md`, "Compact beside the tray icon"). Asked once as the page first opens, it also says whether the system can do
  this at all (`supported`); until then the button's place is empty.
- **An app is added with Ambilight**, the one light everybody has, and the focus goes on to its light. The
  list offers modes as they were last set and scenes; Solid and Effect are offered through their scenes only,
  though an entry may have them.
- **× asks nothing and "Undo" puts the same entry back** where it stood, also by Ctrl+Z, until the next
  change of the list. The entry keeps its id. What it was quiet for is not kept: the next time that app comes
  to the front it has its light.
- **A row says what Rust says of it** (`AppLightsSnapshot`, `get_app_lights` and `app-light://changed`): that
  its light is on, or why it did not start, by the reader of a refused choice (`choiceFailureReason`). Where
  that names nothing, the row has its own words, since a choice's "what was running still runs" and "the
  lights are off" are both guesses here. That the user has every output switched off is the page's own word too
  (`APP_LIGHT_NO_OUTPUT_ON`): nothing is missing then, and a choice says nothing of it. A scene that is gone or a newer build's says so itself. The reason
  stays after the app closed, which is when the user reads it. No system message is raised for it.
- **What is stored and that nothing is sent is said on the page**, behind the ⓘ beside its name.

**Lights, compact and the tray say what runs, and for whom.** `forApp` in the lighting snapshot is true while
what the outputs show is an app's light, and false for what a lock or an unplug left of one. The response of
an app's Ambilight is in its payload and not in the settings, so the response, the running scene and a scene
made from the light read it there (`useRunningResponse`, `app_smoothing` in the tray). One line under the
stage says that the light and a change of its look are for the open app only, but not while a scene is edited,
since Save keeps that one, and the first line of the tray icon's tooltip says the same, which Rust writes from
`forApp`; the name of the app stands on the page alone. What a press on another mode brings is still the user's own, so the tray's brackets and Lights' tiles
never keep an app's colour. The scene an app plays is ticked, and pressed it is chosen, in the tray as in the
window: it stays once the app has closed.

## How an app is known

By the first of these that is there, and two apps are the same only where it is the same kind of key:

1. The id its window carries (`System.AppUserModel.ID`). It tells apart what one program shows: a Store
   app in the shared `ApplicationFrameWindow`, a web app of the browser.
2. The package its process came in.
3. The file's name with its folder. A whole path breaks when a library moves, a bare name fits a launcher
   and its game. A folder that is only a version is stepped over, since some updates install beside the
   old one.

A program that runs others' apps (`javaw.exe`, the Store frame) and has no id on its window is not offered
in the list and starts nothing. Its package does not help: Python from the Store runs every script in its
own. Only `WWAHost.exe` runs each app in that app's package. macOS goes by the bundle id and X11 by the
window class.

## What runs, and when

| | What runs |
|---|---|
| Nothing listed | nothing: no thread, no hook |
| Listed, no light on | a hook that hears another window come to the front, and one more look two seconds after each that is no listed app |
| A light on, or an app quiet | a look at that app's window every second, since nobody tells that a window closed |
| The full-screen row has a light | a look at the front window every second, since going into full screen is no change of the app in front |
| Away | no look |

Measured on Windows 11 with a debug build and a handful of windows open: a look at the known window takes
2 to 3 µs, the window in front 0.1 ms, every open window 0.7 ms (only once the known one is gone, or on a
choice by hand). The list with its names takes 30 ms, nearly all of it asking the Start menu for names, so
it stays off the main thread.

The one more look is for a program that comes to the front before its window shows, or that names itself
after it is there: Windows tells of neither. Its light then starts up to four seconds after it came.

**A thread that breaks off leaves the feature off until the list is set again**, and any list does that. The
light from before is remembered as owed (`State::owed`), so the next thread gives it back or goes on from it,
unless the user has chosen since. Which apps were quiet is not remembered.

## Private

No title of a window is read. A process is opened with the right to read its name and nothing more
(`PROCESS_QUERY_LIMITED_INFORMATION`), and no code enters another program: the hooks are out of context.
What names an app is a `Private`, which prints as nothing, so a log line cannot name one by accident; people
attach the log to bug reports. An entry that cannot be read is counted in the log, never quoted.

## Gotchas

- **`IsWindowVisible` is true for windows nobody sees.** Windows keeps the frame of a closed Store app,
  cloaked. A window on another virtual desktop is cloaked the same way and is open, so a cloaked frame is
  asked for its virtual desktop.
- **A program that does not answer is still open.** Windows draws a window of its own over it after five
  seconds, as it does over a game that loads; the program's own stays visible underneath, and nothing asked
  of it here waits for the program.
- **Leave the hook on for LumaSync's own windows.** They are nobody in front, and the two seconds of an app
  behind them must not go on.
- **`LightingModeKind` reads an unknown kind as Off.** Here that would put the lights out for a newer build's
  entry, so `read_light` names the kinds itself.
- **A scene must be in the saved list.** The seeded scenes exist only in TypeScript until the first edit, so
  a window that offers them saves `scenes` in the same write as `appRules`.

## Tested, and not

The window tests open windows of their own in a second process and take the front for some seconds, so they
are ignored and run by hand: `cargo test --lib app_light::windows -- --ignored --test-threads=1`. A listener
without administrator rights heard and named a window of an elevated program.

Not tried: a real game or an anti-cheat, a Store app closing or on another virtual desktop. macOS and X11
were compiled for their targets and never run. On a Mac, look first at whether the window list gives owner and
bounds without the Screen Recording permission, and at apps that keep a closed window: they count as open
until they quit, which holds the light too long rather than ending it early. Wayland tells no program which
app is in front, so `OpenAppList.supported` is false there.

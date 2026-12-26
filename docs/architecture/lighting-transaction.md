# The lighting transaction

How a lighting choice reaches the hardware: the mode, the outputs it runs on, the Hue stream, and
the order they move in. Implementation in `src-tauri/src/commands/lighting_mode/` — `outputs/`
(`mod.rs` the state, readers and commands; `transaction.rs` the transaction itself; `away_tray.rs`
away edges, settings saves and the tray; `lease.rs` the Hue lease of tests and pictures; `boot.rs` the launch
restore's waits and a strip's later join; `bridge_wait.rs` an Off behind a slow bridge call;
`wled_off.rs` a WLED switch-off; `gone_output.rs` the end of a test or scene whose output went; `app_light.rs`
the light of an app over the user's own; `area_change.rs` Hue's pause while its area's lights change), `driven.rs` (the lights no target names), `snapshot.rs` (what runs), `tuning.rs` (retunes), `hue_driver.rs` (Hue start and
stop), `config_check.rs` (what a mode must pass before it starts) — and
`commands/hue/hue_config.rs` (the Hue start request from saved state). Contract in
`src/shared/contracts/lightingRuntime.ts`.

## The callers

Every surface that changes the mode or its outputs sends the same request, and every window renders
the same snapshot (`useLightingRuntime.ts`: seeded by `get_lighting_runtime`, kept by
`lighting://runtime-changed`, older revisions dropped).

| Surface | Sends |
|---|---|
| Main window mode buttons, shortcuts | `apply_outputs` `{ mode: { kind, payload if it has one }, origin: "user" }` |
| A light's switch on every page, a strip the user connected, a finished Hue setup | `apply_outputs` `{ lights: { id: on }, origin: "user" }` (below, "A light is switched by its id") |
| A strip unplugged | built in Rust (the port watcher → `drop_local_output`), never through a window (below, "`usb` that is only missing") |
| A strip or WLED device connected | built in Rust (`output_connected`): puts back a missing `usb`, then the launch's wait or the joins below |
| The saved port refused at launch | built in Rust (`local_reconnect.rs` → `drop_local_output`, `Gone::Refused`) |
| A light that was pressed and is ready only now | `apply_outputs` `{ mode, origin: "user" }` with `unlessAway`: refused (`USER_AWAY`) while the lights are dark for a user who is away, and nothing of it waits for the return |
| Launch | `apply_outputs` `{ origin: "boot" }` — Rust reads the saved mode and outputs itself |
| Tray: on/off, Ambilight, Solid, Effect | built in Rust (`tray_request`), never through a window; the kind alone, `origin: "tray"` |
| Tray: a scene | built in Rust (`play_from_tray`), as a window sends one: `retune_lighting` `{ payload, scene }` over the kind that runs, else `apply_outputs` `{ mode, scene, origin: "tray" }` |
| Tray: a brightness step | `retune_lighting` from Rust (`dim_from_tray`), the running payload at that brightness; over a test picture `apply_outputs` `{ mode, origin: "tray" }` with it |
| A program outside the app | `set_lights_from_outside` `{ mode, scene, brightness, lights }` (`outputs/outside.rs`; below, "A program outside the app") |
| Test patterns (LED Setup) | `apply_outputs` `{ targets, origin: "leaseHue" }` around each run |
| Test pictures (the preview's bar) | built in Rust (`start_preview_scene`): `borrow_hue_for_picture` and `return_hue_from_pictures` around the scene |
| Hue page: Stop, Stop retrying, Retry stop | `apply_outputs` `{ lights: { hue: false }, origin: "user" }`; while the lights are off, the Off once more |
| Hue page: Start again, Reconnect | `retry_light` for `hue` (below, "Start again joins the running mode"), or the switch where Hue is off |
| Devices → Hue Forget | built in Rust (`forget_hue_bridge`): `release_hue_with`, then a `user` choice of the saved targets without `hue` (`hue.md`, "Forgetting a bridge") |
| An area deleted while it is lit | built in Rust (`delete_hue_area`, and an undone creation): `release_hue_of_its_area` before the delete (`hue.md`, "Areas are changed from here") |
| A WLED device forgotten | built in Rust (`forget_light`): `drop_local_output` when that device was the last local output. A forget that leaves no strip on takes `usb` out of the session too (`follow_saved_strips`) |
| A drag within the running kind (both windows) | `retune_lighting`, through `retuneCoalescer.ts` |
| A saved setting the mode reads | nothing — Rust re-applies on the save (below) |
| The computer locks, sleeps or turns its display off, and back | built in Rust (`away.rs` → `away_with`), never through a window (below, "Away is Off with nobody there") |
| A listed app comes to the front, or closes | built in Rust (`app_light::watch` → `AppLighting`), never through a window (below, "The light of an app") |

The main window's orchestrator (`useLightingModeOrchestrator.ts`) is what is left of the frontend
one: the notices and their timers, and the screen-recording preflight. The bare mode commands it
replaced — `set_lighting_mode`, `stop_lighting`, `get_lighting_mode_status`, `start_hue_stream`,
`restart_hue_stream`, `stop_hue_stream`, `set_hue_solid_color` — are gone: a window calling one would
skip the ordering and the saving below. The Rust bodies of the starts and stops are what the
transaction calls, and the tests of the state machines under it call them directly. Solid reaches
Hue only through the transaction and `retune_lighting`, and `HueOutputLive` keeps its colour for the
next stream (`hue.md`).

## Why it moved to Rust

The ordering rules that make a mode change safe lived in a React hook: start Hue before the worker
so the worker is handed the stream; stop the worker before the Hue stream, because the sender exits
only once every handle is gone (`hue.md`); give back a stream no running mode feeds, because the
bridge admits one streamer. Each surface that changes lighting had to know them — the popup did not,
and never stopped Hue on Off, never started it for Solid or Ambilight, and never saved its choice.
A queued choice had to be replayed from a closure that still held the pre-transition state (see "A
newer choice supersedes" in `ui-and-shell.md`). And every rule was reachable only through a mock of the backend,
so the tests proved the hook called the mocks in order, not that the hardware saw that order.

In Rust the rules run once, in one place, against the real mode machine, and every surface sends
the same request.

## Decisions

**One command reconciles; the request says what the user wants, not what to do.**
`apply_outputs({ mode?, targets?, origin })` records the request as the *intent* (the mode kind
and the selected targets) the moment it arrives, then waits its turn on the same fair
`transitions` lock the mode commands use. The transaction that gets the turn reads the *current*
intent and the running state, and does what it takes to go from one to the other. It is
level-triggered: it never replays a list of requested edits, so a request that was overtaken
leaves nothing to undo.

**The newest request wins.** Each request takes a ticket on arrival. A transaction whose ticket is
no longer the newest returns `OUTPUTS_SUPERSEDED` — at its turn, or at the next phase boundary if
it was already running — and touches no hardware after that point (one exception, the next decision).
The newer one reconciles from
wherever the older one stopped: a queued Off behind a start stops the stream that start had just
opened; an unplug behind a queued start runs that start on what the cable left. A lease operation
(below) takes an id, never the newest ticket, so a test pattern never supersedes a mode change.

**An Off never waits on the bridge.** A start, a restart or a stop of the Hue stream holds the turn
for as long as the bridge takes, about 13 s for one that has gone silent, and an Off queued behind it
used to leave the strip playing until then; a sleep outlasted its two seconds and the strip kept its
last frame through it. Every such call goes through `wait_on_bridge` (`outputs/bridge_wait.rs`), which
also hears the next ticket. When that leaves an Off to run — the user's, a lock's, a sleep's — the
turn that is waiting stops the mode, paints the strips black and switches a WLED device off there and
then, and the Off's own turn, finding that done, ends Hue and saves. The strip is darkened inside the
turn on purpose: stopping it from outside would put two transactions on the outputs at once, and the
waiting one could publish or start over what the Off had just ended.

- An Off darkened this way is saved there too. Every window and the tray read Off from then on, seconds
  before its own turn, and a user who quits on that has turned the lights off: the turn is refused by
  then, and the next launch lit the room again. For the same reason the choice an Off waits behind does
  not save its mode after a slow Hue stop.
- The bridge work gives up as well: `HueDriver::start` and `restart` are handed a question
  (`hue_unwanted`) they ask between their steps, true once a newer request runs without Hue. One that
  still wants Hue lets the start finish and adopts its stream. What a cut-short start leaves on the
  lights is in `hue.md`.
- A picture of the preview that is over while its Hue stream is still being opened is the same case
  (`wait_on_bridge_for`): the mode it interrupted comes back inside the turn that waits, the start gives
  up at its next step, and what it held of the lights is the lease's to give back. The strip used to show
  the screen until the bridge had answered. The next picture is no end: it needs the same stream, and
  shows at once, since the lights follow the screen already. Nor does the start give up for a mode that
  ended the picture and runs on Hue: the mode takes that stream over (`hue_wanted_behind`).
- What should run is written back only by the newest request that said so (`settle_mode`,
  `LightingIntent::mode_ticket`). A refused choice settles on what still runs, and after a slow stop it
  settled over an Off that had arrived meanwhile: the Off then found nothing to do.

**Phases, in the order the hardware needs.**

1. Hue up — only if the intent names Hue and no stream is live. A start that answers
   `TRANSIENT_RETRY_SCHEDULED` is cancelled at once: nothing will use it, and left alone it keeps
   retrying unseen. A live stream on another area than the saved `lastHueAreaId` is *moved*: a
   start on a running stream is a no-op whatever its area, so the old session stops first (its
   lights go back) and the saved area starts after it (`hue_area_moved`, `move_hue`). A stream
   opened elsewhere names no area here and is left where it is. One that is being brought back counts
   as live (`stream_area_id`): it returns to the area it was started on, whatever is saved by then, so
   a mode chosen after the area played on the old area's lamps.
2. The mode, through the real `apply_mode_change`, on the targets that can run it. A Hue gate
   refusal beside USB runs the mode on USB alone (Hue *left out*, with its reason on the wire as
   `HueLeftOutReason`); a device-gate refusal beside Hue runs on Hue alone — the running mode when
   USB was being added, the new choice when it was a mode — and drops `usb` from the session's
   selection (`droppedTargets`) until a strip connects. A payload and target set the running mode
   already carries is not re-applied.
3. Hue down — after the worker has let go. A stream the running mode does not use is stopped if
   this module opened it, or if the mode that used it has gone. A stream the lease opened is
   the lease's to stop.

A refused start leaves what was running, unless it drives a target the user just deselected: that
one is stopped rather than left lit. A start that tore the old mode down and then failed is
`OUTPUTS_START_FAILED`; the Hue stream it leaves unfed is given back — except when the failure is
the local output's own (a start failure whose details are an `LED_OUTPUT_*` or `WLED_*` code: a dead
port after a replug, a WLED device that stopped answering) beside another output. Then the mode
starts again without USB and `usb` drops from the session's selection, as a device-gate refusal
does; a failure of anything else (capture) still ends the mode (`usb_output_failed`, `outputs/mod.rs`).
A settings refresh and a strip's join fall back the same way (`or_without_usb`): either can meet the
dead port in the three seconds before the watcher calls it lost, and used to end the mode there. The
unplug then only says why the strip is out.
An output that was not unplugged, a cable loose for a second or a WLED device the network lost for a
moment, never connects again, so nothing would take it back. The mode asks for it once more
(`ask_for_output_again`, `SinkJoin { asked_again }`) after `OUTPUT_RETRY_WAIT`, 4 s, by which time the
watcher has called an unplugged port lost. Once only, since each try restarts what runs on the other
lights; after that it is out until it connects or `usb` is chosen.
With another strip connected, the mode goes there first (`or_on_another_strip`), as it would have had the
watcher been in time: the same request is applied again without the output that failed. A mode on USB
alone used to end there, and the unplug that followed found nothing on the dead port to move. Its own
strip gets the same one more try (`StripJoin { asked_again }`), which does nothing once that strip is
called lost.
A start that met a dead port used to end the mode with Hue in it, so a replugged strip turned the user's Hue lights off.

**Start again joins the running mode.** The Hue page's Start again and Reconnect used to open a
stream beside the mode: on a USB-only mode or under Off the bridge showed Streaming with black
lamps, and the transaction did not know who held the stream. `retry_light` for Hue (`restart_hue_with`,
`TxKind::HueRestart`) puts `hue` in the intent and takes a ticket under one lock, so an Off arriving
beside it is either seen or overtakes it, then runs the usual phases with one difference: phase 1
always opens a fresh stream (`HueDriver::restart`), where a start leaves a live or reconnecting one
as it is. A mode already on Hue is not re-applied, since its worker follows the slot to the new
stream, and the strip is not touched.

- It is a press, so `hue` is saved among the outputs, as its switch does. What is saved is
  the *saved* set plus `hue`, never the session's selection: a strip that is only unplugged is
  missing from that one. A strip selected but not connected raises no "left out" notice; the press
  was about Hue.
- While Off there is no mode to join: it answers `OUTPUTS_NOTHING_RUNNING`, takes no ticket and
  touches no light; a Hue the session had lost is in it again for the next mode. The page disables the button and says so; the code covers a mode that ended just
  before the press, or before the restart's turn. That includes a launch resume that lapsed, whose
  way back is choosing a mode on Lights, which starts Hue too.
- Refused beside a strip, the mode goes on without Hue and carries the reason, as for a choice. The
  old stream's lights go back, which leaves the runtime reading "stopped"; the page keeps offering
  Start again from the held-out reason (`leftOut` in `hue.md`).
- Refused on Hue alone, the mode keeps running without a stream. Ending it would leave Off, where
  the button that tries again is disabled.
- A choice it overtook runs in its turn and is saved, as one an unplug overtook is.

**Hue pauses while its area's lights change** (`outputs/area_change.rs`, `TxKind::AreaChange`). A save that adds
or removes lights of the lit area (`hue.md`, "Areas are changed from here") hands its writes to
`change_area_with_hue_let_go`, which takes one turn: Hue is let go of (`HueDriver::let_go`), the writes run, and
Hue is brought back. Whatever happens in between, the lights end as if the change had been made with Hue off, or had
never been tried.

- *It takes no ticket and changes no intent.* It says nothing about what should run, so it supersedes no choice
  and is superseded by none. What is pressed meanwhile waits behind it. An Off darkens the strip at once, as behind
  any other call to the bridge, and a picture that ends gives the strip back. Where the press that ended it switched
  the strip off, the mode cannot come back there and is left to that press's own turn (`mode_did_not_come_back`).
- *Letting go is no stop.* What the lamps were stays owed and a Solid colour stays held, so the mode is not applied
  again and the strip never blinks. An Off behind the turn finds the lamps owed and switches them off, where a full stop
  would have put them back on by then.
- *Hue comes back only for somebody*: the mode that should run, a test, or a picture still on the screen, asked when
  the change is done. With an Off or a release waiting, the stream stays down and that request ends the rest.
- *With nothing waiting, the mode's own turn runs* as after Start again (`run_in_turn`). A start that is refused then
  leaves what a refused Start again leaves: beside a strip the mode goes on without Hue and says why; on Hue alone it
  keeps running without a stream. Under a test or a picture, or with a request waiting, only the stream is opened,
  since the mode is theirs to say.
- *Under the light of an app it is that light that goes on*, and the user's own is still there once the app has
  closed. On Hue alone, a Hue that is refused then ends an app's light, as its last output going does ("The light of
  an app"): a mode of the user's waits there for Start again, which nobody presses for an app. Deleting the lit area
  leaves of the user's own what it leaves of a light of theirs, so `hue` is out of the session's selection also where
  their lights were off.
- *An area somebody deleted meanwhile* leaves nothing to come back to. Hue leaves the mode, as when the area is
  deleted here (`release_hue_of_its_area`).
- *It holds two locks in one order*, the lighting's turn and then `hold_starts_off`. A start holds the turn while it
  waits for the other, so the other way round would lock both for good.

`hue/areas/lit_change_tests.rs` holds this as a table: everything Hue can be lit by, against everything the bridge
can do about the write and everything that can be pressed at each step of it. An app's light is looked at twice, while
it is on and after the app has closed.

**A refused choice says why.** Every refusal used to reach the main window as a status code it did
not read, so a press that changed nothing changed nothing on screen either:

- A choice that named Hue alone, where Hue did not start, carries `hueNotStarted` with the reason;
  the left-out reason has nothing to ride on, since nothing new runs. The reason is read from the
  start's code and the blocker tokens the start gate appends to its `details`
  (`"; readiness: <code>[, <sentinel>]"`, the wire contract on `CONFIG_NOT_READY_GATE_BLOCKED` in
  `hue.ts`), never from the prose around them (`hue_refusal_reason`): a re-pair (`auth`), no bridge
  or area on record (`config`), the active-streamer sentinel (`inUse` — another app holds the area),
  a readiness that found no usable area (`noLights`), anything else `unreachable`.
- The same reasons name a Hue left out beside USB. `inUse` is not `busy`: `busy` belongs to the
  launch's wait, which adds Hue back once the area frees; after a choice nothing waits, so saying
  "Hue joins once it lets go" would be false.
- A strip-only choice with no strip is refused as before, and the main window now says so (the
  output bucket of the start-failure notice). One that also named Hue runs there and raises
  `usbLeftOut` instead, since "lighting didn't start" would be false. Only a strip that was ever
  added is missing (`strip_ever_added`): `usb` is a fresh install's default, and someone with Hue
  alone was told on every start that a strip they never had is not connected. It leaves the session
  without a word then, and a finished Hue setup switches Hue on beside it (`useFinishedHueOn`).

**The outputs a request asks for are in the snapshot as it arrives** (`selectedTargets`), before its turn waits for
a bridge, so no window shows the session as it was before the last press. The launch does the same, and until it has
spoken a light reads "Checking".

**Every choice's answer rides the snapshot** (`lastOutcome`: request id, origin, status, outcome).
The tray has no window to read a reply; a tray Ambilight
without screen recording, or a tray Solid with no strip there, used to end as a log line and nothing
anyone could see. Each `user` and `tray` transaction that runs to an end publishes its
answer with its final snapshot; a superseded one publishes none, since the newer one answers. Of the
others two endings nobody waits for any more publish one, with origin `boot`: a launch that ran and
never saw the screen (below, "A launch without a picture"), and a return whose strip is there and never
started. A launch that carries on a choice made before the page answers for it, with that choice's origin
(below, "A choice made before the page is there"), and so does the last wait it was left to. Every later publish
carries it along unchanged.

- The main window reads its own choices from their replies and every other origin's from
  `lastOutcome`, through the same reader (`readAnswer` in `useLightingModeOrchestrator.ts`), so the
  notice is the one its own button would have raised. Two differences: a remote answer whose
  layout was refused never moves the window to LED Setup, and
  the first snapshot the window sees is a baseline, not news. Request ids only grow, so an answer is
  raised once however often later snapshots repeat it.
- A tray answer that fell short while the main window is hidden also raises an OS notification
  (`useTrayFailureNotification.ts`), in the notices' own copy (`choiceFailureMessage.ts`). The same
  sentence within a minute is not repeated, and a tray choice that ran clears that memory. A
  visible window's notice is enough; a choice that ran says nothing. Its title names the mode that was
  asked for (`LightingOutcome.kind`), which the snapshot's own mode is not once that one was refused.
- `popup` is still an origin on the wire, from when the preview had modes of its own; no window sends
  it.

**The tray sends what a window would** (`outputs/away_tray.rs`; how the menu is kept and drawn is in
`ui-and-shell.md`, "The tray menu is Rust's"). Its lines follow the snapshot, redrawn on every publish
(`tray::follow` from the snapshot's sink, newest revision wins).

- *The modes are a check group.* Clicking the running one sends nothing, as its button in the window does
  nothing, unless its worker is dead. The lit modes, the scenes and "turn on" are greyed while a transaction
  runs, and so is each one the main window's own mode button has disabled — no
  output, a choice in flight. "Turn off" never is: a Hue start or restart keeps a transaction going for as
  long as the bridge takes, and Off is what ends it, as the window's own Off button and shortcut do. It is sent whatever runs by then, since a start does not
  show yet as what runs. With no window loaded nothing is locked and the transaction's gates answer instead.
- *Solid sends no payload*, so it shows the last colour, or `DEFAULT_SOLID` before any was chosen.
- *A scene is a choice with its payload and its `ScenePlay`*, which the frontend works out and hands over
  (`TrayScene`): its level is the frontend's to say. Its smoothing is saved first, as `useScenePlayer` does,
  because the mode reads it from the settings. That write takes a moment, and whatever is chosen meanwhile, in
  the tray or in a window, is the newer choice: the scene is dropped (`TrayPress`). A launch restore is
  nobody's choice and drops nothing, not even one that carries an older choice on: what is compared is the
  ticket of the last choice somebody made (`LightingIntent::chosen_ticket`), which a launch leaves alone.
- *A scene of the kind that runs is a retune*, in a window and in the tray (`goes_on_in`). An apply is a new
  choice: it takes back a launch's wait for Hue, which then stays dark for the session, and starts a sunrise
  over from dark. The tray still applies one over a dead worker, which has to be started again, and over a
  test or a picture, on its way ones included, which a choice ends.
- *A brightness step is a drag's one retune.* It is the user's brightness, saved and shown in the windows as
  theirs is, and in a scene with a level of its own it dims that run alone. While Off there is nothing to dim.
- *During a test picture every line is a choice, as every press in a window is* (`picture_takes_lights`). The
  snapshot still names the interrupted mode, so its line and its scene would send nothing and a scene or a step
  of its kind would be a retune, which nothing takes: the picture has the lights, and the step was lost. The
  line of the interrupted mode brings it back, a scene of its kind plays, and a brightness step does what the
  window's slider does over a picture: it ends it, and the mode comes back at that brightness. That is a dim
  still, and no choice of a light. Asked of the
  session and of the lights, since a picture is on its way before it lights anything and off the screen before
  it has given the lights back.

**A program outside the app asks, and gives way** (`outputs/outside.rs`, `set_lights_from_outside`). What it asks for goes
the ways of a press: a mode by its kind, a scene as the tray plays it, a brightness as the tray dims, and what runs
already is retuned. So it saves what that press would save, and nothing else. A test compares the two over every start.
What differs is who comes first:

- *Somebody else has the lights: `OUTPUTS_HELD`, and nothing is touched.* That is a lock, a sleep or a dark display,
  the light of an app, and the user trying the lights out (a test, a picture, LED Setup, a scene being edited: what holds
  the rule for apps back too). A press ends most of these; a program may not. An app's light can be dimmed, for its run
  alone as by the slider, and a light can be switched beside it. Where the lights stay on behind a lock, only a mode that
  follows the screen is refused.
- *Whatever the user presses, switches or drags after it wins.* The newest ticket and the look are noted as the request
  comes in and asked again before it does anything, for a mode under the lock its ticket is taken with: it can have waited
  for a start, or for a scene's response to be saved.
- *It takes no turn that is still to come.* It waits five seconds for what is under way, then it is `starting`. An Off
  does not wait, as in the tray.
- *It is no choice by hand.* An app that comes to the front afterwards still gets its light, and a scene that was picked in
  the tray just before is still played.
- *A brightness is only lent until its mode runs* (`TuningCell::lend_brightness`). Refused, or overtaken by the user's own
  choice, it goes back to the user's, before the commit that would replay it on what still runs. One that was dragged
  meanwhile stays.
- *A mode with a brightness comes up at that brightness.* Turned on first and dimmed after, a dark room would be lit at the
  old one in between.
- Its origin is `user`, since what it leads to is the user's light from then on, and no notice is raised: who asked is
  told by the answer.

**A reconnect that finds another app on the area stops under its own code.** The reconnect monitor
re-reads readiness before each attempt and must not take over a foreign session; when the active
streamer is the only blocker it used to spend the whole retry budget on it and end
`TRANSIENT_RETRY_EXHAUSTED`, which reads as a network fault. It now ends `Failed` at once with
`HUE_AREA_TAKEN_OVER` (`restart_refused` in `reconnect.rs`, `register_area_taken_over` in
`retry.rs`), which the Hue card names. Only once our own dropped session has let go: while no
deactivate PUT for it has landed, the streamer may be that session, which the bridge holds for
about ten seconds, and the attempt is retried (`hue.md`).

**Off stops the worker first, whatever its targets, then Hue.** A user's Off also stops Hue when a
bridge is configured but no stream is known here, as the frontend's Off did — that is what cancels
a retry. A target change made while Off stops nothing.

**Off turns the lights off.** Pressing Off — a `user` or `tray` request carrying the Off
mode (`reconcile_off`, `user_off`) — ends each output it finds driven with its lights dark, rather
than letting go and leaving them as the last frame or the device's own state had them:

- **Every strip the run drove** gets one all-black frame once the mode has stopped
  (`blank_usb_after_off` in `transition.rs`), each encoded like any Solid frame for its own profile,
  chip, order and length from the record the run left on the owner (`StripRecords`, taken by the Off
  that blanks it, so a second Off paints nothing). Stopping
  a mode only stops writing, and a strip holds the last frame it was sent — a Solid colour
  indefinitely. `device-output.md` has the transport detail.
- **A WLED device**, wherever it stands in the run and also where a test kept it black beside its own
  lights (`ended_strips`), gets the black frame and then `POST /json/state {"on":false}`, beside the Hue
  stop rather than before it, so an unanswering device cannot hold the Hue switch-off back. A Solid
  colour on WLED is resent by a hold (`SolidHold`, `device-output.md`), and `stop_previous` drops
  that hold before anything else, so its thread is joined before the black frame: a resend landing
  after it would light the switched-off device again.
- **Hue** gets `HueLightsAfterStop::TurnOff`, unless `ShellState.hueOffBehavior` is `restore`. The
  setting is read from the saved state when the Off runs, never from the request or the mode's
  payload, so a change made in any window after the mode started counts. Absent is `turnOff`.
  What Hue does with it is in `hue.md` ("Off turns the lights off").

Every other way output ends puts the lights back or leaves them: Hue taken out of a running mode,
the Hue page's stop, a change of the area's lights, every light switched off, a strip unplugged, the
test lease giving back what it opened, a boot restore that is refused, and the quit — none of them
is pressing Off. One thing never stays: what a test or a picture of the preview showed. It was no mode of
the user's, so whatever ends it, an output that is switched, a mode on another output or the quit, the
strips it lit and nothing lights after it are painted black and a WLED device is switched off
(`end_lighting_blocking`, `switch_off_left_strips`). An output switched over Off used to leave the strip on
the picture's last frame while the app said Off, and so did a strip turned off in the turn that moved the
picture to Hue as well, or a next picture that could not start: a picture that starts over another one
darkens what only the first one lit. A launch whose saved mode is Off has nothing running and writes nothing; so does
an Off with nothing running (Hue still gets its stop, which finds no session and no snapshot).

**Away is Off with nobody there** (`away_with`, `TxKind::Away`, `src-tauri/src/away.rs`). When the
computer locks, goes to sleep or turns its display off, the lights go out the way Off puts them out —
the strip's black frame, WLED's switch-off, Hue per `hueOffBehavior` — and when the user comes back
the mode that ran comes back. It is Rust's alone: not a `LightingOrigin`, so the webview can never
ask for it, and no `lastOutcome` is raised, since nobody pressed anything. It saves nothing. The
mode that ran is kept in memory only, so a crash while away resumes the last real choice at launch
through the boot restore. A choice still waiting to run when the user leaves is saved first, since
the away Off takes its turn. The return puts back the mode only, never the targets: a strip
unplugged while away stays out. A mode chosen while away drops the return, so coming back never
overturns what the user did; a launch restore while away (a reload, a crashed webview) stays Off
and leaves the return in place, so it cannot light a locked screen. A launch restore that ended Off
and still waits for the bridge or a strip is taken over the same way: leaving cancels the wait and
keeps its mode, and the return runs it as a launch again (`PutOut::launching`), so it waits once more
for whatever is still missing. The wait used to run on behind the lock and light the room. One that is
still running when the user leaves (`LightingIntent::launching`) comes back the same way. So does one
whose strip already runs the mode while Hue waits to join it, with `hue` back in the session's selection:
that lock used to end the wait, and Hue stayed out until it was chosen again. An unplug on record takes
that wait back before its own turn asks the bridge, so it marks the mode as launching too, for a lock that
comes in between, and for an unplug before the bridge has answered the launch, or an unplug before it (`admit_drop`). Each edge is recorded on the
thread that heard it (`prepare_away`), in one step with the look at what runs (`admit_leave`), so a mode
chosen in that moment is either put out and brought back or lit after the Off, and only its turn at the lights is queued, so a quick lock and
unlock take their tickets in order and a return that happens to run first still wins. `ShellState.awayLights` `"keep"` turns the whole
thing off; it is read when the user leaves, so switching it off while away still brings the lights
back.

With the mode Off there is nothing to put out, but a test pattern or a preview scene can still light the
strip, and it kept it lit behind the lock and through a sleep. Going away ends it too
(`end_borrowed_while_away`): asked in the turn, since the snapshot never shows either, the strip is left
dark, a Hue stream the test or the scene had opened is handed back, and nothing is kept for the return. Over a mode
the leave's own Off ends the test, and hands that stream back too (`hand_back_the_test_stream`): an Off
leaves a leased stream to the window that asked for it, which is behind the lock, and the lamps stayed
with a stream nothing fed.

A test or a scene whose start was still on its way, behind a slow Hue start say, was not there for the
leave to end, and lit the strip behind the lock. Both starts ask in their own turn whether the user is
away (`dark_while_away`) and are refused with the codes of a start that failed; a stream opened for a test
that never came is handed back all the same. The leave asks the same question in its turn, so one that
runs late does not end what the user started after coming back.

Each way of being away is tracked on its own (lock, display off, sleep): the lights go out on the
first and come back only when none is left, so waking to a lock screen keeps them off until the
unlock. Going to sleep waits up to two seconds for the Off to finish, because the system suspends
soon after it says so and a strip holds its last frame through the whole sleep. A running capture is
told as well (`CaptureWatch::leave`, `come_back`): it opens nothing for a locked screen, and tries at
once on the return. macOS hears
`NSWorkspace`'s sleep and screen notifications and the `com.apple.screenIsLocked` pair; Windows a
hidden window's `WM_POWERBROADCAST`, the console display-state setting and `WM_WTSSESSION_CHANGE`.
Linux does not listen yet (logind's `PrepareForSleep` and session `Lock` are the way in).

**A return waits for its strip.** A USB strip is listed again seconds after a wake, sometimes a minute,
and a return that ran before it used to end Off for good: the user came back to dark lights with
nothing said. The return now waits for it as a launch does, for two minutes
(`RETURN_SINK_WAIT_WINDOW`): the first strip or WLED device that connects gets the mode back, or joins
the Hue it already runs on. A strip that is listed and does not start is asked once more a moment
later, for one that only answered too early. Nothing is said while it waits. Its end says that the strip
is unplugged, or, where it is still listed, why its start failed: another program can hold the port, and
plugging the strip in again is no advice for that. Someone who never added a strip (`strip_ever_added`)
is told of none, though `usb` is still selected as a fresh install leaves it. Anything the user chooses, and leaving again, ends
the wait.

**A choice made before the page is there is what the launch brings up.** The tray's menu works before the page
has loaded, and a Hue start takes seconds, so the restore the page sends can find a choice still on its way
(`LightingIntent::persist_mode`). It used to write the light of last time over it, and the user's scene
neither came up nor was saved. Now the restore takes the turn and keeps that intent, its payload and its
level (`Arrival::carries_choice`), whatever "Lights on launch" says. It asks every output the user has on, one
the choice's own turn has just gone on without included (`bring_all`, `OutputsState::miss`). The turn is the
launch's, so it waits for a bridge or a strip that is late. A page that reloads during a choice does the same.

A strip needs about two seconds to settle at a login, and the device gate answers at once. A choice that comes
before the page and is refused for a light that is only *late* is therefore kept as it was asked for
(`keep_for_the_launch`) and no answer is published: the restore carries it on. Late is a strip that the launch
brings back (`strips_on`: saved and switched on, with `usb` among the outputs) and laid out and not listed yet, a saved port that was refused where Hue stands in for it, a bridge that does
not answer, an area another app holds. Only the tray's is kept: a window that chooses has a page, reads the
refusal in its reply, and the list of lights says why from the answer that is published. A refused key, a missing layout, an area without lights or a capture
that fails will not pass: that choice is refused, the light of last time comes up, and the page is told. It
takes the first snapshot it reads for old news, so the session's first restore gives the tray's refusal its own
ticket. The restore's own reply takes no notice down, or it would take that one.
`tray_launch_tests.rs` walks every state of the two lights through this.

The preview and its pictures work before the page is there too. A picture is nobody's choice: it lights the
outputs that are saved (`chosen_targets`), since this session has read none yet, and stands in the way of
nothing. The launch takes the lights from it, a kept or carried choice comes up over it, and one that is
refused while it plays waits as it would in the dark, because what the turn reads is the mode under the picture
(`read_users_mode`). The preview itself stays on. `launch_picture_tests.rs` holds this.

A choice left to a wait is saved by the turn that sets the wait, because what the wait brings back saves
nothing. That turn goes by having set one (`Transaction::wait_set`), not by one still being there: a bridge or
a strip that came during the start answers its wait as it is set. A carried choice that nothing waits for is
answered with the origin of whoever made it (`Transaction::carries`), as its own turn would have.

**A tray choice left to a wait is answered where the wait ends without light.** Most ends of the launch's waits
say nothing, or raise a notice in a window that is still in the tray, and the lights stayed dark without a word.
`LightingIntent::chosen_from` names the choice until it is lit or answered, through a reload and a lock, which
set its waits anew. Whatever ends one takes it from there (`take_left_choice`), so it is told once:

- the turn that a wait's answer ran and that lit nothing: a bridge that answers and never streams, a strip that
  connects and does not start (`finish`);
- a wait on Hue that ran out, found the area no use for another reason than being held, or found no pairing left
  (`hue_brought_nothing`). It takes the lights' turn first: the launch's turn may still be about to set the wait
  for the strip. The launch's own "Hue wasn't available" (`gaveUp`) stays away then;
- the launch's wait for a strip after its 30 s (`lapse_strip_wait`), whatever kept the strip away, or a saved
  port that is refused meanwhile with no Hue to stand in for it.

With two waits the last one speaks, and none does once a light brought the choice up. The answer is the one a tray
choice gets that fails at once: the same status, details and reason, so the same sentence, as a notice or as an
OS notification while the window is hidden. A wait that somebody takes back, by choosing what should run or by
turning the light off, is not told: whoever did that is looking at the lights. A launch nobody pressed anything
for ends its waits as described below, and so does a window's choice that a reload cut off.

The choice stays saved after such an end, unlike one that is refused at once. Nothing was wrong with it but a light
that was not there, and it is the user's last word: "turn on" and the next launch bring it up once the light is
back. Taking it back would also make the file depend on whether the app was quit before or after the wait ran out.

**A restore writes the saved light only where the session has none.** While a mode runs, starts or waits
(`light_of_the_session`), a restore keeps that kind, "Lights on launch" does not turn it off, and the saved
payloads only fill in what the session has not said (`TuningCell::fill`): a dim is written 300 ms after it
rests, so the file can be older than the light. A mode chosen by its kind alone runs at the user's saved
brightness from its first press, and is saved with the default look it ran with, since the next launch reads the
brightness off the last lit mode's payload.

**A launch without a picture ends.** An autostarted app can be up before the monitor is, so a launch
keeps its mode while the capture is tried. Where it has shown nothing after a minute
(`LAUNCH_PICTURE_WAIT`, counted anew by every turn that carries it on, a lock and an unlock among them,
in the one task there is for it),
or is waiting for the user, the mode ends as a start that failed would have (`TxKind::NoPicture`), but
not while an LED test has the lights, which needs no screen: the mode it gives back is asked about a
minute later. Nor does it end while the chosen display alone is missing and others are connected
(`waits_for_the_chosen`): a TV that is off at login is waited for in the dark however long it takes, and
has a whole minute of its own once it is there. With no display connected at all the launch ends. Why the mode ended is said the way a choice's answer is: a screen that is not connected
too, which only the launch's own reply keeps quiet. The notice waits for a window that is still in the
tray, and a start that goes through takes it down.

**Effects** run through the transaction like any mode: `payload_for` takes the newest effect from
the retune store, then the saved one, and stamps the room geometry as for Ambilight, since an
effect places its lights by the room map; `persist_mode` saves `lightingMode.effect` beside the other
payloads, so the tray's Effect item, which sends the kind alone, brings back the last effect. A
retune carries `LightingTuning.effect` into the running effect's cell, normalised the way a start
is. How an effect is drawn is in `picture-quality.md` ("Effects are drawn at each light").

**The intent follows what ran.** A choice the backend did not run is not retried by the next
transaction: the intent's kind settles back to what runs. A target left out of the running mode
drops from the session's selection, never from what is saved.

**What is saved depends on who asked** (`LightingOrigin`):

| Origin | Targets | Mode |
|---|---|---|
| `user`, `tray`, `popup` | what the request changes, on arrival (`lastOutputTargets`; with `lights`, the strips' own switches in the same write) | saved once it runs, with the saved targets |
| `boot` | never | never |
| an unplug, a leave, a refused port (Rust only) | never — the selection changes for the session | never |
| `leaseHue` | never | never touched |
| away (Rust only) | never | never — what ran is held in memory |
| the light of an app (Rust only) | never | never — what the user had is held in memory |

**A choice of targets saves only what it changes.** The session's selection and the saved one differ
once a strip was unplugged or refused, or Hue stood in for one. A window sends the whole set it shows,
so saving it whole wrote those differences down: turning on Hue while the strip was unplugged dropped
`usb` for good, and connecting a refused strip saved the Hue that had only stood in for it. Rust takes
the request's difference from the session's selection and applies that to what is saved
(`SaveTargets::Changes`). Forgetting the Hue bridge is the one that writes its list outright. One
request changes nothing against the session and still says something: while the launch waits for a held
area, Hue is out of the session and on to the user, so the selection sent as it stands is its switch
turned off, saved as that.

**A light is switched by its id** (`lights` in the request, `outputs/switch.rs`). `targets` knows two outputs,
and a user with two strips has three lights. A choice names the lights it switches and no other, so two windows
that switch two lights at once both get their way. The order is what makes that hold:

1. *Written first.* The strips' switches and the outputs go into one write (`contracts-and-state.md`, "Switching a
   light"). When it fails nothing else happens and the request is refused with the store's own error. A light nobody
   has, `lights` beside `targets`, or `lights` from anything but a choice is `OUTPUTS_INVALID_REQUEST`, with
   nothing written.
2. *Recorded.* The request takes its ticket, and what it says of `usb` and `hue` is read back from the file under the
   intent's lock (`follow_lights`), never from the request: whichever of two is recorded last has both.
3. *Connected.* A strip that came on and is not there is opened, on a task of its own. The turn waits for it only
   while the mode has nothing else to run on, five seconds at most (`SWITCH_ON_WAIT`), and not past a newer request:
   an Off does not wait for a board that settles. Beside other lights it joins when it is there.
4. *Let go of.* A strip that went off is in no plan from the write on. After the turn it is painted black and its port
   closed; a WLED device is out of the registry at once, since that holds one, and switched off after. A choice that
   was overtaken leaves this to a task that runs behind the newer one's turn (`let_go_later`). A strip that is on
   again by then stays.

What it does to the mode, by what is there:

- *A mode runs:* it goes on with the lights that are on, and ends as Off does when none is. That end is saved
  (`save_lights_out`), as Off is: with only the switches saved, a strip switched off and on again stayed dark under "The
  lights are off", and the next start lit it by itself. Only the kind is written; a scene keeps its level for when
  it is turned on again. A launch that finds no light on saves nothing, nor does a mode that is refused for it, nor a
  Hue that is let go of with its area, which is still switched on. A strip that is forgotten is not: with no other
  light on, the lights are saved as off once it is out of the list (`follow_saved_strips`).
- *A Hue that is only missing is no light that is on.* Left out of a start and ready again, its switch stands off in
  every window, so the strip switched off beside it was the last light: the mode ends as an Off, saved, and Hue stays
  dark. Counted as a light, the end was not saved, and the next launch lit Hue by itself. The light of an app is told
  the same, "No light is switched on", or what keeps Hue where it is still at fault (`no_light_for`).
  Where nothing ran, because the light that is on had failed, a press on another one ends nothing and saves nothing:
  the next launch tries that light again (`is_every_light_off`).
- *Off:* it is saved, connected or let go of, and nothing lights.
- *A launch or a return is on its way, or waits for a light:* the choice's own turn carries it on
  (`Arrival::carries_on`), on what is on now, and sets the waits anew. With the waits left as they were, a launch that
  waited for the bridge and lost its strip would have ended dark although Hue is on.
- *A picture, a test, a user who is away:* as with every choice of outputs.
- *The light of an app:* the switch is changed for good and the app's light goes on, on the lights that are on. With the
  last one switched off it ends, by itself as with any last output, and what is saved as off is the user's own light: it
  comes back with its own look and level once it is turned on again (`rest_under_app_light`).

A Hue whose stop the bridge did not confirm stays listed as shown, and nobody owns its stream any more. The next
`{ hue: false }` asks the bridge again all the same (`owed` in `transaction.rs`): the window has no other way to stop it.

A mode that is chosen with no light on is `OUTPUTS_NO_LIGHTS`, in a request of either form. It used to answer
`OUTPUTS_APPLIED` and leave everything dark. An app's light answers the same (`NoOutput::NoneOn`), with the lights as
they were. Where the session went on without a light that is switched on, a mode that is chosen with no other one asks
that light (`went_without`): it runs there, or is refused with what keeps it. An app's light, which nobody pressed for,
does not.

`targets` still works, for the Hue lease and until the outputs leave the request. It saves what it always saved, and what it switches off is
let go of by the same steps: a strip used to keep its last frame and its port after its output was turned off.

`switch_life_tests.rs` switches one strip, two strips and Hue over everything that can run or be on its way, and holds
each end against the same lights on from the start: the mode, what is shown and saved, the stream, the frame on each
strip, whose port is open. Then an Off, which leaves all of them dark.

**`usb` that is only missing.** When the last local output goes — unplugged, let go of, or refused at
launch — `usb` leaves the session's selection and `LightingIntent::missing` remembers that the user
did not turn it off. The next output to connect puts it back (`usb_came_back`); an output the user
turned off is never put back. Only a request that turns `usb` on or off takes it from there, so choosing
a mode or Hue meanwhile loses nothing. A Hue left out of a start is kept there too, though nothing puts
it back but a press: the snapshot says both (`missingTargets`), so no window calls them switched off. A mode that also ran on Hue goes on there. One that ran on the
strip alone ends as Off does, keeps `usb` selected and stays Off after the replug: lights coming back
on by themselves after the user saw them stop would be the surprise. An unplug while Off changes
nothing and says nothing. The selection is given back light by light, and only what is still missing
(`keep_selected`): the end of a mode can take seconds behind a slow bridge or device, and written back whole it undid a
switch pressed meanwhile, so that the next mode lit a Hue that was off. A bridge that is forgotten leaves nothing
behind, and the outputs saved without it are read after its stream has stopped, for the same reason. The snapshot says
why `usb` is out (`usbHeldOutReason`): `unplugged` when
other lights carry on, `unpluggedLightsOff` when the mode ended, `portRefused`, and `deselected` when the
port of a strip is there, at launch or on a replug, with `usb` off. The port stays closed: the listing is enough
to tell. A WLED device that is off is not asked, so nothing is said of one. A choice clears the first three. `deselected`
holds until `usb` is chosen or the port is gone, since a mode picked for Hue says nothing about the
strip. A strip the user adds is never `deselected`: `add_light` switches it on.

The main window used to do all of this, from the registry's edges. It then raced its own launch
restore, needed a baseline of what had been connected before it looked, and did nothing while no
window was there.

**A saved port refused at launch leaves this session only.** `PORT_UNSUPPORTED` (off the allowlist, and no board the user
allowed) and
`CONNECT_IO_ERROR` (another app holds the port; `device-output.md`) will not pass by
themselves, and with `usb` still selected every mode start was refused `DEVICE_NOT_CONNECTED`. Once
every launch attempt has answered, with one refused and nothing connected, `refuse_local_output` takes
`usb` out, puts a paired Hue in its place, and runs the launch restore that was waiting on what is
left. A port that is not listed is no refusal: it is not tried, `usb` stays selected and the launch
keeps waiting for it. The refusal can come before the window asks for its restore, so it is remembered
(`usb_refused`) and applied to every `boot` request until something connects. Nothing is saved. The
window used to save the fallback, so one launch with the port busy turned USB off for good; an empty
saved selection, which such a build could leave behind, counts as `usb` here.

The mode obligation is level, not edge: a choice overtaken by an unplug is saved by the
transaction that runs it. So is the duty to switch the lights off (`LightingIntent::switch_off`): it
used to be read off the kind of the transaction that ran, so an Off overtaken by an unplug or by Stop
Hue put the Hue lights back on, and after Stop Hue left the strip on its last frame, under an app that
said Off. Writes go through `shell_state::patch_from_rust`, which announces them
on `shell://state-changed` with the writer id `rust`, so every window's cache follows.

**Retunes never wait for a transition.** A brightness or colour drag commits at up to 20 Hz and must
not queue behind a mode change. `retune_lighting` takes neither `transitions` nor the runtime lock:
it has its own first-come-first-served turn, stores the payload, and applies it to what the last
transaction left *accepting* — the running worker's atomics for Ambilight, a solid sink snapshot
for Solid. A transaction closes accepting (under the same turn, so no retune is mid-send) before
its first stop, and re-applies the stored payload when it commits if a retune arrived meanwhile:
a drag during a start lands, and no colour packet reaches the strip once Off has begun — only
Off's own black frame does. Answers:
`RETUNE_APPLIED`, `RETUNE_DEFERRED` (a transaction bringing that kind up will apply it),
`RETUNE_NOT_RUNNING` (stored for the next start). A settled drag is saved 300 ms after the last
retune. A test pattern's or preview scene's stop runs outside a transaction, so once the mode it
interrupted is back it commits accepting itself (`accept_retunes_after_restore`); without that,
every drag after a test or scene answered `RETUNE_NOT_RUNNING` until the next transaction. A retune
never writes the running mode's copy (`active_mode`), so whatever reads that copy for its payload
reads the store over it: the twin's still Solid frame, and the restore after a test or scene.

**The colour correction rides a retune, alone or beside a payload.** It is one value for every light,
so alone it reaches whatever mode runs, and `RETUNE_DEFERRED` then means whichever mode is coming up;
beside a payload it goes where the payload goes. Ambilight and effects read it from the runtime's cell
(`capture-and-pipeline.md`, the fast-path guard); Solid sends its colour again. It is a setting, so a
retune never saves it: the page that moves it does. Until that save, `StoredTuning` keeps the retuned
value and `payload_for` prefers it to the file, or a restart in between would show the old one. The
save takes over (`TuningCell::correction_saved`): from then on the file is what counts, so a
correction saved from anywhere else is not hidden by an older drag. A save covers what was retuned
before its write began (`corrections_retuned`); a drag that moves on while the file is written keeps
its value until its own save. A start in flight may have read
the file before that save and still owes its lights the drag; its commit replays the value once and
drops it. The settings refresh that follows a save finds the running value equal and changes nothing.

**One brightness for every mode.** `StoredTuning.brightness` is the only authority; each payload's
own field is what it was chosen with, and `stored()` stamps the shared value over it, as do
`payload_for` (a default Solid or Effect included, since it runs), the commit's replay and
`persist_mode`. What moves it: a choice whose mode carries a payload of its own kind (a stage commit;
never a scene, below), a retune once it Applies or is Deferred — one of a kind that is not running moves
nothing — and the boot seed, `PersistedShellState::lighting_brightness`, which reads a file from a
build that kept one per mode as the last lit mode's — `lastLitKind`, else the lit kind the file was
running, since no released build wrote `lastLitKind`. So a mode press sends the kind alone: a payload
there would be read as a new choice of brightness, and the copies the windows
held fell back to white at full brightness. `persist_mode` writes the value into every payload on
disk, those this session never touched too, so a build that keeps one per mode reads the same value
whichever it starts. The snapshot carries it as `brightness`, because Off has no payload to read it
from. A preview scene's brightness is its own and never touches it.

**A scene plays at a level without storing it.** Every scene used to overwrite the one brightness:
dimmed to 35 %, the night light gave 12 % and the next scene 80 %. So a scene's payload says that it is
one, in `scene` on `apply_outputs` and on `retune_lighting` (a scene of the running kind is a retune),
and the brightness in it is nobody's choice. `scene.level` is what it plays at, `null` for the user's
brightness; which scenes have one is the frontend's to say (`sceneLevel` in `sceneLibrary.ts`).

`StoredTuning.level` holds it beside `brightness`, and what runs is at `run_brightness()`, the level
where there is one. The level belongs to the run, not to the user and not to the scene:

- A brightness retuned while one holds moves the level and leaves `brightness` alone.
- `adjusts` beside it says that no scene was picked: a step of an edit, its first look and Cancel included, or
  the running kind alone to start one that died again. It runs and is saved as a scene's look is, and is no
  choice to the rule for apps (`app-light.md`).
- A choice of a mode ends it, a tray choice included, since it sends the kind alone. The running kind
  asked for again keeps it: that is how a dead capture is started again. Not while another choice is on
  its way, whose level it would take over (`Arrival::runs_already`).
- An Off is a break, not an end: the night light switched off and on again came back at the user's 70 %.
  `StoredTuning.rests_at` remembers the scene that was switched off by its mode and its level, and that
  mode asked for by its kind alone while the lights are off is that scene, from the power button, the mode's
  own button, the tray and after a restart. Another light that runs ends it, and so does another look of the
  same mode; a press that was refused does not. The last light switched off is an Off here as well. A scene that went
  out because its strip was unplugged is remembered the same way (`rest_what_went_with_its_strip`), also where a
  re-apply met the dead port before the watcher called it lost, and where the strip was gone at a return. Under an
  app's light it is the user's own that is remembered, for both (`rest_under_app_light`). A light the user let go of
  without its switch, a strip forgotten say or an area deleted, is not.
- A target change, a pause while away, a settings refresh, a strip that joins, and a test pattern's or a
  preview scene's restore all rebuild the payload from the store, so they come back at the level. A
  preview scene itself borrows Ambilight as a choice of it would run, so at the user's brightness.
- A choice the gates refuse has already ended it on arrival, while the scene it meant to replace runs
  on: `keep_running_level` puts it back, from the snapshot, where a dim since the start shows. Only where a
  mode of the user's runs on: a picture that lights on is none, and a scene refused over it that waits keeps
  its own level.
- A dim that comes while a turn is finishing, say the stop of a Hue switched off, is replayed by its
  commit. The snapshot follows in that same step (`LightingRuntimeSnapshot::follow`), or the windows show
  what the apply published and send that back with the next change.

On disk every payload keeps the user's brightness and `lightingMode.sceneLevel` holds the level apart, so
a crash mid-scene can lose the level and never the brightness. It is written with the mode, in one
write, stays through an Off and goes with the next light; the launch restore reads it back, and a choice made
before the page is there. A build without levels plays the
scene at the user's brightness and carries the key along unread, so the record holds the look it was
written beside and counts only while that is still what is saved. The first scene of a session
reads the user's brightness from the file first (`recall_brightness`), or the scene's would be all there
is to save. The snapshot says both: `brightness` is the user's, and `mode.level` with the running
payload is what plays.

**The snapshot counts the lights** (`lightsOn`, `lightsLit`): the list of lights in two numbers, for a
window without the list. They are counted from the same rows (`count_lights`), as a turn ends and when the list
changes by itself, a strip that connected say, under one lock from the count to the publish: an older count would
otherwise be able to land last. In the middle of a turn they are those of the last count.

**What runs is one snapshot, never the runtime lock.** `LightingRuntimeSnapshot` carries the
running mode, the shared brightness, the driven targets, the session's selection, the phase, the held-out reason, the
boot wait, the last choice's answer and the newest test pattern run that has ended (`endedTestRun`). Its revision is bumped under a small mutex and the event is emitted after that mutex is
released, so two publishers can deliver out of order; `listenLightingRuntime` keeps the higher
revision. A transaction publishes when it starts, at each phase, and when it ends; so does a test
pattern's stop, but never its start (below). Retunes are coalesced to 10 Hz with a trailing publish so the last value
always goes out. `get_lighting_runtime` reads this cell. It is a sync command, so it runs on the
main thread, and the retired mode-status read used to wait on the runtime lock a transition holds
for seconds; that froze the window.

**Quitting.** Step 1 of the quit sets `LightingRuntimeState::closing` before it stops anything.
`apply_mode_change` reads it under the runtime lock and refuses any start
(`LIGHTING_MODE_SHUTTING_DOWN`) before `stop_previous`, and the Hue start reads it once readiness
has answered, before bringing a stream up. The quit never takes `transitions`, so a transaction
blocked on a Hue start cannot hold it up; when that start returns, the transaction sees the flag
and ends `OUTPUTS_SHUTTING_DOWN` without starting a worker.

The lights with a thread of their own are let go of beside steps 1 and 2, from the first moment and on a thread of its
own (`CleanupSteps::quit_lights`): `Driven` is closed, then the host puts back what is lit and leaves dark what is dark
for a lock, as a restart behind it would light the room. Behind step 2 it is waited for until 3.3 s after the start. So
one that hangs keeps no strip and no bridge waiting, and what is not done by then is in the host's journal for the next
launch, whose first turn lights it or puts it back. Not every one: a lamp that cannot say whose picture it shows is
believed to be ours for an hour at most, and stays as it is after that; and one that was taken out of the list right
before the quit is on no list the next launch reads. Both show their last picture until somebody changes it.

**The one Hue retry without the user**, ported from the frontend's boot retry: a launch restore the bridge
refused with `CONFIG_NOT_READY_GATE_BLOCKED` probes readiness every 3 s for up to 25 s (a Tokio
task with a cancel token). Busy is decided by readiness, not by the start code. Once the area is
free it resumes a restore that ended Off, or adds Hue back to one running on USB alone — once. Any
mode choice, any target change without Hue, and any Hue release cancels it; a resume survives a
target change that keeps Hue. The wait shows as `bootHueRetry` (resume) or the held-out reason
`busy` (rejoin), and gives up as `gaveUp` / `busyGaveUp`. A choice made after the wait gave up
takes `gaveUp` down too: it used to outlive the choice whenever the wait ended first, which a paused
test clock reproduced by running the whole window out while a transaction awaited blocking work.

**The launch's wait for the bridge.** Autostart runs the restore before Wi-Fi is up. The start gate
refuses (`CONFIG_NOT_READY_GATE_BLOCKED`, readiness `HUE_STREAM_READINESS_FAILED`), the area wait
above probes once, and that probe answers that the bridge is silent. The wait read it as "not busy"
and gave up for good, so a Hue-only setup stayed Off and `[usb, hue]` ran on the strip alone until
the user chose again. A silent bridge is now its own verdict (`HueAreaVerdict::Unreachable`), and
it — or a start that failed outright for a bridge that did not answer — *parks* the same resume or
rejoin plan instead (`park_boot_hue`). The lighting module polls nothing itself: the Hue health
monitor is the one thing that asks the bridge, and its `hue://health` event is heard in Rust
(`listen_hue_health`). The first publish that says the bridge answers — a probe's answer, not a
publish while one is in flight, or a live stream — runs the parked plan once
(`note_hue_reachable`), through the same `resume_boot_hue` the area wait uses. When the monitor
*already* says the bridge answers as the plan parks (its launch probe won the race), no edge is
coming, so the plan runs at once.

The monitor probes hidden only once, at launch, and autostart before Wi-Fi is up is exactly the
case where that probe finds the bridge silent, so a park also tells the monitor a resume is
pending (`health::note_boot_resume_pending`). While it is, the bridge probe runs with no window
shown: at once, every 5 s for the first minute, then every 15 s, for three minutes at most — about
twenty calls, one at a time since 5 s is the HTTP timeout; the cadence and the reasoning are in
`hue.md` ("One probe at launch"). The pending flag drops the moment the plan runs, is cancelled or
its window ends, and hidden traffic is zero again. A window that ends with the bridge still silent
gives up the way the area wait does: `bootHueRetry: gaveUp` for a resume, the held-out reason
kept for a rejoin. A resume that carries a tray choice is answered instead ("A tray choice left to a wait",
above).

It fires at most once per launch. Anything that cancels the area wait cancels the
park (a choice, a newer launch, the Devices card's stop). Forgetting the bridge cancels both waits
first thing (`cancel_boot_hue_waits` in `forget_hue_bridge`), before any step that could fail; a
window save that leaves no Hue pairing behind does too, and a quit is checked before the resume
runs. The strip's own resume
(`BootSinkRetry`) leaves Hue to a parked plan as it does to the area wait, so with both outputs late
either one can land first and the other joins it.

A strip that goes while Hue is still to join (`UsbGone::hue_to_join`) leaves the mode to Hue: `hue` is
back in the selection, its turn asks the bridge, and a refusal waits as the launch's does, as a resume
now that nothing runs. The unplug used to read a selection with nothing left in it, and everything
ended with `hue` saved as on.

That question can take the bridge many seconds, and the cable can be back before the answer. A connect
puts `usb` back in the selection without a ticket, so the turn looks again once the bridge has spoken
(`strip_came_back`): the mode stays on the strip, and a Hue that was refused is left to rejoin, as at
launch. The turn used to go by the selection it had begun with. It took the strip for one the user had
turned off and stopped the mode without painting it black, and it kept its last frame under an app that
said Off. A choice that waits on the bridge looks again the same way.

**The launch's wait for a strip.** The boot restore runs while Rust is still opening and
settling the strip (~2 s after the port opens), so it sees no local output about a quarter of
the time. It keeps `usb` selected and runs without it — a `[usb]` restore ends Off, a `[usb, hue]`
one runs on Hue — and used to stay that way, since nothing acted on the strip's connect. A restore
that left `usb` out for that reason now waits for one (`wait_for_local_sink`): the first serial connect or WLED bind within 30 s
(`BOOT_SINK_WAIT_WINDOW`, `output_connected`, from every connect and bind) runs one `BootSinkRetry` transaction that resumes the mode on the strip, or adds
the strip beside the Hue it runs on. Like the boot restore it saves nothing. Any request that says
what should run — a choice, an unplug, a newer launch — ends the wait. One that arrives while the
restore is still applying ends it too: a request takes its ticket before it takes the waits back, and
the restore looks for a newer ticket after it has set one, so one of the two sees the other. An Off
used to look before the wait was there, and the strip's connect a second later lit the room again. Each
wait also carries the ticket of its launch, and resumes nothing once somebody has said what should run
since (`admit_resume`); the waits for the bridge follow the same two rules. A strip that connected
while the restore was still running is caught when the wait is set up. When the Hue wait is also pending,
the strip resume leaves Hue to it. A wait that runs out says nothing, unless a tray choice was left to it.

**A strip that connects later** joins a mode that is running without it. (A second strip beside one
the mode already writes is `StripJoin`, in `device-output.md`, "Which strips are driven".) Past the wait, a mode
running on Hue with `usb` still selected drove nothing on the strip that bound minutes later, while
its switch showed it on. Now any bind outside the wait (`join_local_sink`) checks the same
thing `sink_join_due` names — a mode runs, it is the one the intent asks for, the selection names
`usb`, and `usb` is not driven — and runs one `SinkJoin` transaction that re-plans onto the
selection. That is a worker restart, as a light's switch is: the targets change, so the old
worker stops and capture reopens while the Hue keep-alive carries the bridge. A Hue that is
reconnecting stays in: the join skips the Hue start, which would answer "already active", and waives
the Hue gate as the settings refresh does, since the gate would refuse the stream and the join would
then stop it. A mode that is Off stays Off, whether the user chose it or the launch restore ended
there for want of a strip: a light coming on by itself minutes after launch would be the surprise.
The join takes the newest ticket as it stands, as the settings refresh does, instead of issuing one:
it never supersedes a choice in flight, and a choice made after it supersedes it. Since a ticket it
shares does not stop it from running first, it asks `sink_join_due` again in its turn and does
nothing if what ran before it already answered the join, if a test pattern or preview scene owns the
lights, or if a choice that shares its ticket is still to be saved (that choice's own turn answers
it, with its own reply). A choice still on its way, whose kind differs from what runs, is left to run
on the strip itself. A test pattern or preview scene that ends restores the mode on what ran before
it, so its stop asks for the join too. Like the boot resume, the join saves nothing.

The main window no longer awaits the restore: it can wait seconds on a Hue start, and the tray
labels, onboarding and prompts waited with it. Only `useFinishedHueOn` still waits (`lightingRestored`), or a Hue that
was set up before the launch would read as one finished now. A strip connected on Devices is switched on by its id,
which writes that light alone, so it waits for nothing.

**The Hue lease** brings the stream up for something that borrows the lights, and hands it back. A test
asks through `origin: "leaseHue"` with targets naming Hue, and any other targets hand it back; a
picture of the preview asks in Rust (`borrow_hue_for_picture`). What is handed back is only what the
lease opened, and not if a mode started meanwhile adopted the stream. Each borrower is a holder of its
own (`Lease`), because the two end each other and the ends come late: a test's window asks for Hue
before its start ends the picture, and hands it back after a picture has ended the test. With one flag
for both, the one that had just ended took the stream from the one that was lighting with it. Pictures
hold by the number of their press, so a late end of one leaves the next one's alone, and one that lights
Hue holds from the turn that starts it, not from its own later turn to borrow: the end of the picture
before it can come in between, found Hue in what ran, took the picture for a mode that had adopted the
stream, and the lamps stayed on for good once that picture ended (`hold_hue_for_picture`). The stream is
stopped when the last holder lets go. A start that went on trying by itself, or came up with no light in
it, is stopped at once, as the transaction does: the borrower goes on without Hue and would never stop it. A bridge the health
monitor has already settled as unreachable is not tried: the start would sit out its HTTP timeouts
(~7 s), and the pattern and its Stop would wait on them. The test or picture runs without Hue at once.

**Hue start requests are built in Rust.** `hue_config.rs` reads the bridge, area and pairing
evidence through typed `shell_state.rs` accessors — paired is a legacy key on disk or the keychain
backend, as the frontend decides it — and leaves an empty key for the start path to resolve from
the keychain. The channel placements and the room geometry are projected there and nowhere else;
`commands/hue/fixtures/channel_placements.json` holds their cases. The frontend had both projections
too, for the starts it made itself. In a room with no TV the mode carries
it round a screen taken to stand at the front wall, never on the wire.

**Settings refresh.** A window's write to the shell state that names a key the running mode reads
(`selectedDisplayId`, `lightingIntensityPreset`, `colorCorrection`, `firmwareProfile`,
`selectedChipType`, `ledColorOrder`, `roomMap`, `lastHueAreaId`, `ledCalibration`) schedules a
re-apply of what runs, 300 ms after the last such save (`note_settings_saved`, hooked into
`patch_shell_state` and `replace_shell_state`). It replaces a re-dispatch every settings panel made
from the main window, which the popup and every other writer of those keys never did. The refresh
takes the newest ticket as it stands rather than a new one, so it never supersedes a choice in
flight; the save also marks the running payload stale, so a choice that arrives after it re-applies
even when its request names nothing new. It leaves a test pattern alone — the test's own stop
restores the mode from the saved settings — and does nothing while Off. Sharing a ticket, it can also
run ahead of the request that took it: with an Off, or an output on its way out of the mode, still to
run, the refresh and a strip's join leave the mode to that request. Applied first, the mode was refused
on the strip that had just gone and ended there, Hue with it.

- The captured display is chosen by a command, `choose_capture_display`, not by a window's write, and
  Rust's own writes re-apply nothing. So the command calls `note_settings_saved` itself, and also when
  the display is the one already saved: choosing it again is how a capture that died starts over. The
  refresh moves the capture's target; the display is no part of what tells one worker from another
  (`worker_identity`), so the worker goes on, and its source opens the new display under it.
- `update_light` and `forget_light` are Rust's writes too, and what they change is the user's, so they end
  as a window's write does (`shell_state::update_as_user`): the same names, the same debounce, and nothing
  applied for a name.
- `ledCalibration` joined the list because a layout saved while a mode ran never reached it: the
  mode kept the old layout until something else re-applied. LED Setup saves it while a test owns
  the strip, which the refresh already leaves alone, and on steps that change nothing, so a save
  naming only `ledCalibration` is skipped when the running mode already carries that layout or does
  not drive the strip (`calibration_is_current`).
- The strips are one key, `ledStrips`, so a save of it is named by what it changed on the primary
  strip — the layout as `ledCalibration`, the hardware as the three keys above, its speed, white
  tone and tape as `ledStrips:hardware` — and a layout-only
  save keeps this fast path. A change to any other strip's switch, layout, hardware or tape is named
  `OTHER_STRIPS_CHANGED`, and re-applies only when the running mode would drive a different set of
  strips or one of them differently (`drives_strips_of`), so a strip that is not connected can be
  edited without a restart. A transport change names nothing, as a saved port never did, and neither does a name or colour-correction change there.
- A saved `lastHueAreaId` that differs from the live stream's area moves the stream (phase 1 above).
  A move the new area refuses leaves Hue out with its reason and keeps the rest running; a Hue-only
  mode with nowhere left to run ends.
- A refresh keeps Hue in a mode that already runs on it while the stream reconnects
  (`waive_hue_gate` on that apply's `ApplyRequest`). The Hue gate used to refuse the
  whole re-apply, so the strip beside a reconnecting stream ignored colour correction, colour order
  and display changes; the worker follows the live slot, so Hue picks the change up when it is back.
  A choice of mode or outputs keeps it the same way: its start answers `HUE_START_NOOP_ALREADY_ACTIVE`
  while the runtime reconnects, and that answer waives the gate. It used to leave Hue out as
  unreachable and stop the stream, which cancelled the reconnect under way.

**The light of an app runs over the user's own, which is held** (`outputs/app_light.rs`; when it starts and
ends is in [`app-light.md`](app-light.md)). It is a mode like any other to the hardware and the windows, and
to nothing else: what the user had is kept in memory (`Before`: the mode, every look with the brightness, a
scene's level and what rests, and a launch that still waited), and the retune store and the intent hold the
app's in its place. Unlike a picture it is published, since the windows show what runs. It raises no
`lastOutcome`; the rule hears why it did not start in the words a choice would have (`NotStarted`), also where
nothing was asked of the lights (`NoOutput`). `forApp` in the snapshot says that what runs is an app's, by what was
applied last and not by the kind that is asked for (`shows_for_app`). A lock, a quit or a lost strip leaves the
run held and the lights off; a refused change leaves the app's light on, and an edit closes on a window that is
told it is another one.

- *Nothing of it is saved.* Not when it starts, not when it is dimmed: `persist_running_choice` returns while
  one runs, and a drag from just before it is written first. Brightness, look and response changed under it go
  with it, also where it ends without a turn, with its strip: the snapshot is given the user's brightness back
  then (`tell_whose_light`). A window saves the response as a setting, so that key is taken out of its write and given to the
  run (`keep_response_for_the_run`), and the windows are told the saved one again afterwards. The output delay
  and the colour correction are settings of the screen and the lights, no part of a look, and stay.
- *Over lights that were off they are handed back, not switched off.* LumaSync's Off is not always what was
  there: lamps can be on from the Hue app, a WLED panel can run its own preset. So a serial strip gets one
  black frame, since it holds the last one it was sent, a WLED device is only sent nothing more, and Hue is
  always `Restore`, whatever `hueOffBehavior` says. A lock under it does the same (`hands_back`), and so does
  the quit. "Lights off" for an app puts out what LumaSync lights, as a lock does.
- *A choice by hand ends it before that choice is written* (`choose_over_app_light`, in `record_arrival`), so
  a mode pressed alone has the user's own look and brightness, and an Off remembers the user's scene. Modes and
  scenes are choices; a dim and a light's switch are not. A scene of the kind that runs is a retune in a window and
  would dress up the app's light, so over one it is played over the user's own instead
  (`choose_scene_over_app`), as a retune where that is of its kind, which leaves a wait for Hue alone. A choice
  that is refused has ended the app's light all the same, and what was there before comes back in its turn
  (`end_left_showing`). Never in a turn that only shares the choice's ticket, a saved setting's or a strip's join: that
  one says nothing of what should run while the choice still waits (`settle_mode`). Another request that waits, a
  bridge that is forgotten say, names no mode, and one that such a turn ends is over.
- *A change of its look is no choice, also where no retune can carry it* (`change_the_run`): another mode in an
  edit of a scene (`ScenePlay.adjusts`), and a dim while a picture has the lights, from the tray or the window
  (`adjusts_what_runs`), which used to save the app's look as the user's own. It takes a ticket and a turn like
  any request, ends the picture, tells the rule nothing and saves nothing; one that does not start leaves the
  app's light as it was. The run then has another mode than the light in the list (`AppRun::kind`). The running
  kind named alone starts a capture or a worker that died again and keeps the look and the level
  (`TxKind::AppLight { named_again }`). A capture that still cannot start is waited for as before, since a light
  that ends by itself gives nothing back.
- *It never takes a turn from anybody.* A start or an end waits until no other request is out
  (`may_begin`: a ticket newer than the last turn that is over), and asks again in its turn whether the user
  has chosen since (`Turn::is_overtaken`), with the intent locked, which every choice takes too. A request that
  comes during a slow start overtakes it like any other and runs the app's light in its own turn; only a choice
  ends it. A start is refused while the user is away or a test or a picture has the lights, and an end waits
  for the test. An end that meets a lock leaves the return to the user's own light.
- *What the launch still waits for keeps waiting.* With a mode on, a late Hue or strip joins the app's light,
  and the user's after it. A launch that had nothing on yet is held with its mode, its waits are taken back
  while the app has the lights, and it is a launch again afterwards. An app's light that went with its strip
  after a return leaves its wait to the user's light (`wait_for`), as a launch's where that was one. A tray
  choice left to those waits is held with them (`Before::chosen_from`): the app's light is no answer to it, and
  it is still told once.
- *A start that failed after it stopped what ran puts that back*, where a choice leaves the lights off. An
  output the app's light had to leave out is selected again at its end (`left_out`).
- *One that ends by itself, with its last output, gives nothing back* (`note_end_of_app_light`), as after any
  mode that ended so. The rule hears it and leaves the app alone.
- *A panic in a start gives the lights back.* It runs as a task of its own, so the rule's thread goes on.

A scene is read from the tray's copy of the list (`trayMenu`), where the page has worked out its level. An
edit of it reaches the running light when that copy is saved (`follow_app_scene`).

**A test pattern is not the mode.** A test runs as an Ambilight worker over a synthetic source, but
starting one publishes nothing: every window keeps showing the mode it interrupted, and the test's
stop publishes the restored one. The main window used to render the test as Ambilight running.
The stop restores the interrupted mode as a choice of it would run now (`restore_payload_for`): its
payload and the shared brightness from the store, not the copy the start recorded, which predates
any retune and brought back the colour and brightness from before it. A strip that mode does not light, at Off or on Hue
alone, is painted black and a WLED panel switched off, as a scene's stop does (`switch_off_left_strips`):
the strip used to keep the pattern's last frame. A stop with no test running —
a user's choice superseded the test and dropped its prior, and LED Setup or a Blink in Devices still
sends its stop — answers `LED_TEST_PATTERN_STOPPED` and touches nothing; it used to apply Off around
the transaction while the saved mode said otherwise.
Because the snapshot never shows a test, nothing about the mode says that a strip which goes away is
lit by one: over Off, or beside a mode on Hue alone, `drop_local_output` has nothing to do. It, and the
refresh onto an output that is left, therefore ask the runtime whether a test or scene writes to an
output the registry no longer holds, and end it the way its own stop does
(`end_borrowed_on_gone_output`). It used to run on: an unplugged strip was opened again by the test the
moment it was back, so every reconnect met the app's own handle, and Disconnect and Forget were refused
for as long as the test lit the strip. Its end can wait for a turn a slow bridge holds, so an unplugged
port is not opened at all until it connects (`device-output.md`).

A test of a layout that is not saved yet can bring the strip's tape with it (`tape` in the request), so that its
frames go to the end of the strip the draft speaks of; without one the saved tape counts. It goes to the apply
as `ApplyRequest::test_tape` and not in the mode's `saved_hardware`, which is stamped from the file twice on the
way. A running test keeps its worker only on the same tape.

A test that names its lights (`device-output.md`, "A test can name the lights it borrows") writes to other
strips than the mode did, and to several of them. Whoever compares the running strips with the ones the
mode would have (`drives_strips_of`) then finds a difference, so a refresh and a strip that joins ask
first whether a test has the lights, and leave it alone.

**A test's window learns from a counter that Rust ended it.** A lock, an unplug, Disconnect or a mode
chosen in the tray ended the test, and LED Setup went on saying that it ran, with its overlay up and a
next press that was a stop; the colour-order question asked which colour a dark strip showed. Every
test run has a number (`PreviewRuntime::test_run`), raised where its worker starts, and a change to a
running test keeps it. The start answers it as `runId`, and `publish_running` puts the newest run that
is over in the snapshot as `endedTestRun`, so a window's test is over exactly when
`endedTestRun >= runId`. A "test running" flag was not enough: an end can come before the start's own
reply, a window can miss an event, and the end of one run can arrive during the next. The number only
grows, so all three compare right, and any later snapshot carries it. The test stops being marked where
its worker is stopped (`stop_previous`), not where the next mode comes up: a choice whose capture or
first write failed used to leave it marked with nothing running. A worker that panics is not covered; it
stays marked until a stop or the next mode.
A window's restart of its test (an edited layout, the next colour) can queue behind the choice that
ends it, and then lights a new test over that choice. Its answer names another run than the window
holds, so the window stops it, and the stop brings the chosen mode back. The strip can show the test
for that moment.
LED Setup goes back to Test without a word. The question says that the test ended, except once all
three colours are answered: saving them needs no lit strip.

**A preview scene borrows the lights the same way, and the user's choice ends it.** A scene runs
Ambilight on the user's saved settings (`lighting_mode/preview_scene.rs`), on the outputs they chose that
can be driven now. A strip starts at once and does not wait for the bridge: with Hue chosen and its
stream down the scene starts without it, borrows the stream (above), and moves to both outputs in place;
with Hue alone it starts once the stream is up. A choice or another press that comes meanwhile has the
lights: each of the two starts asks in its own turn whether its press and the choice it was made over are
still the newest (`ScenePress`), since the queue is fair and what was pressed while the start waited may
have had its turn before it or stand right behind it. A stop, and the end of a scene whose lights a mode
took, go by the press too (`scene_press`), so neither takes the next one's lights. Its marker and the
mode it interrupted (`preview.scene`, `preview.session_prior`) are set and cleared under the runtime
lock, like `test_prior`, and `apply_config_blocking` and `stop_lighting_blocking` take both in the
critical section of a user's change — before the apply, which reads the marker — so a late scene stop
cannot put the old mode back over the user's choice. While it plays nothing is published or saved: the
settings refresh leaves it alone, `accepting_for_running` offers retunes nothing, and
`persist_running_choice` returns. Its brightness has its own command, `set_preview_scene_brightness`,
which writes the running worker's live settings and nothing else; through `retune_lighting` it would land
in the stored tuning and become the user's next Ambilight brightness. Its black-bar switch is the same
kind of thing, `set_preview_scene_black_borders`: it starts as the Ambilight setting the scene was built
from, flips the worker's live crop only, carries to the next scene as the brightness does — but not out
of the latency scene, which keeps it off so a flip reaches the output uncropped — and a black-bar change
made on Lights while a scene plays waits, like any retune, until it stops. The stop restores with the
settings as saved now, falls to Off if that restore is gated, and back at Off paints the strip black and
switches a WLED panel off, as a user's Off does. A test and a scene end each other, where each used to
refuse the other with a code of its own: whichever starts brings back the mode the running one
interrupted and records that as its own to restore, in the same turn (`make_way_for_a_test`,
`light_scene`), and one that is refused for another reason leaves what runs alone, but for a scene still
on its way, which a test calls off when it is asked for.

- A choice of a mode or of the outputs, and Hue's stop and restart, end a scene as they arrive
  (`choice_pressed`): its window goes at once, its lights in the choice's turn. One that is refused, or
  overtaken, ends it all the same, and the interrupted mode comes back behind it (`choice_answered`). What
  is shown, and what should run after a refusal, is the interrupted mode and never the scene's Ambilight
  (`LightingRuntimeOwner::users_mode`).
- The restore keeps a mode on Hue through a reconnect, as a settings refresh does: the gate refused the
  whole of it, and a stream that dropped during a scene took the strip's mode with it. A mode that cannot
  come back is no longer what should run either (`settle_after_restore`).
- A stream that is being brought back counts as driven in the snapshot (`hue_is_carried`), until a stop.
- A scene whose worker ended on a panic starts anew when it is pressed again or its light is tried again
  (`revive_borrowed_queued`); a test ends there, and its window hears of it.

Entering or leaving a scene rebuilds the worker
rather than retuning it, so the history skip it was started with (`WorkerPacing::preview_scene`) matches
what it captures.

**Targets are a set, and an unknown one is an error.** The request carries target names; they parse
into a `BTreeSet<OutputTarget>` (ordered `usb, hue`, deduped by construction), and a name this build
does not know answers `OUTPUTS_INVALID_REQUEST` with nothing recorded, saved or touched. It used to
be dropped, and a selection that lost its only real output started a capture worker driving
nothing. `apply_mode_change` refuses the same way for a mode that reaches it by another road.

**A mode can run with no output named.** `usb` and `hue` stay the only two targets. A light with a thread of
its own ([`light-host.md`](light-host.md)) is none of them: no turn ever waits for it and it can fail no mode,
so it needs no place in the order this file is about. What the transaction asks of it is one question,
`Driven::any_on()`: is one of them switched on. No brand is lit yet, so the answer is always no, and with that
answer every place below does what it did before there was a question.

- *A mode that names nothing meant USB*, since one saved before targets existed says so. It still does, unless
  such a light takes part (`with_lights`, never on the wire and never saved). One helper reads it,
  `LightingModeConfig::drives_usb`; the snapshot, the retunes, the black frame and the apply all ask that one.
- *`with_lights` is said by the apply*, from `ApplyRequest::lights_on`. A test, a scene and a blink build the mode
  they interrupted anew for its return, and a mark set only where a mode is first built would be lost at the end of
  the first of them. `payload_for` says it as well, of a plan with no output in it: a light can go off between the
  plan and the apply, and until its own turn the mode is then for nothing, rather than for a strip that is off.
- *It is no part of what tells one worker from another* (`worker_identity`), so the first of these lights that is
  switched on and the last that goes off restart nothing.
- *Whether the session has a light* is asked of `OutputsState` (`has_no_light`, `is_every_light_off`), not of the
  intent, which a launch writes from nothing.
- *What is missing leaves the mode on them*, as it leaves it on the other output: a strip that is not there or will
  not start, a bridge that refuses, an area that moved, the last unplug. The strip is then `missing` and joins when
  it connects, and Hue is left out with its reason. A refused port brings no Hue in for the strip beside them.
- *A test that names one* is no test on the screen alone, and a lock ends it. With no strip to size its picture it is
  drawn for 60 LEDs round the screen. The scene that measures the delay does not count them: nothing measures it there.

A request that is refused leaves what runs alone, but not a mode that ran on such lights and has none left on
(`runs_on_nothing`): nothing names them among its targets, so the check of deselected targets cannot see it, and the app
would say that the mode is on and go on capturing for nobody. The same is asked by a settings refresh, which leaves the mode to a request that is still
waiting: the last light may have been switched off for another one. Under a test or a scene the mode it interrupted is
not judged; it is asked for again when they end.

`driven_tests.rs` runs each of these with such a light and without one.

**What a light with a thread of its own is told** (`driven.rs`) is settled from two things: what runs, and what was
said when it stopped. A list of the places that end a mode would have to be right at every one of them, and the one
that is forgotten lights a bedroom at night. A light that is on and that the run shows is told `Lit`, with the number
of the run (`LightingRuntimeOwner::source`: another with each start, the same through a retune). Any other is told by
its last word and by what was said:

| Its last word | Nothing said | The user's Off, or its own switch | A pause, or a test that leaves it out | An app's light over Off is over |
|---|---|---|---|---|
| `Lit` | put back; `Paused` while a pause holds | dark; put back where the user set `restore` | `Paused` | put back |
| `Lit` by a test or a scene, over a pause | `Paused` again, while the pause holds | as above | `Paused` | `Paused` again |
| `Paused` | stays | as above | stays | put back |
| left, dark or put back | **stays** | **stays** | **stays** | **stays** |
| none yet | put back at the end of a turn; `Paused` while a pause holds | as above | `Paused` | put back; `Paused` while a pause holds |

- *Only what is lit or paused can be told how it ends.* An Off that a lamp has not answered yet is never made "put
  back" by the turn behind it, a lock, an unplug or the quit. The lamp would come on in an empty room.
- *A light that is new here has no word, and its thread does nothing without one.* What an earlier run of the app left
  on it, after a crash or a quit behind a lock, is the first turn's to say: that turn may light it, and put back before
  it, a lamp would blink, or come on over a lock screen. `Paused` keeps what is still dark from the last lock dark, and is
  no word to a light that owes nothing.
- *An Off it has not heard outlives what is shown over it.* A light out of its plug rests, since it is as dark as can
  be, and has not heard it either (`Report::owes`). What was saved of a lamp is from before that Off, so a
  test, a scene or an app's light that lit it since goes back to that Off and not to what was saved (`back_to`). A mode
  the user chooses is a newer wish and ends that.
- *Who says what:* an Off the user owes says `Off`, one that saves nothing (a lock, a sleep, "lights off" for an app)
  says `Paused`, and where an app's light ran over lights that were off either one says `Ended` (`end_of`). A
  start that failed, a refusal, a last output that went say nothing.
- *What was said stays until the lights were told.* An `Off` is taken back by the next run alone.
- *A pause ends with what paused the lights.* A lamp that is still paused once the user is back and no app has the
  lights off is put back at the end of the turn, whatever became of the mode that was to come back.

They are told at three points. When something is lit, inside `note_applied_mode`, through which every apply goes:
before the turn waits for a bridge, or a lamp would hold the old picture for as long as a dead one is asked. When an
Off has stopped the run, before the bridge is waited for, also inside a turn the Off only waits behind (`go_dark`). And
when a turn is over: `take_turn` hands out a guard whose drop settles whatever is left, after an error too. A turn that
was overtaken, with nothing running and nothing said, leaves the lights alone there: the request behind it runs a mode
or says how they end, and put back in between a lamp would come on and go out again.

A change of the lights' rows is saved under a name of its own (`LIGHT_ROWS_CHANGED`) and applies the running mode as any
setting does. With the lights off nothing is applied, so an empty turn is taken for its end.

*A press takes a lamp back* that another app or a person has. A choice that names a mode is one for every light, and a
choice that switches a light on for that one; "Start again" on the page of the bridge is about the bridge. It is kept
until it was sent, and gone with an Off or with a choice that lit nothing. Each has the number of its request: an Off
whose run is still being stopped forgets no choice that came after it.

**What such a light is shown.** Ambilight, an effect, a test and a scene have a worker, and it is started for **every**
one of these lights, on or off: one that is off is not open and reads nothing. So a switch opens no second capture and
restarts nothing, and only a light that is added, placed anew or has another thread does (`draws_for`). Its pictures
carry the number of the run, and a light takes them once it was told that number. Solid has no worker. `Driven` keeps
the whole choice (`Still`), asks it for each light and gives the colour with the word that lights it, so one that comes
later has it at once; a retune changes it in place (`Driven::fill`). The start's own colour is not taken again
for the same run: a refused choice says once more what runs, and a drag may have changed it. A test that names such a
light alone is drawn for as many LEDs as that light has along the screen; with another light or Hue beside it, it is
drawn round the screen, or what is not at that side would be black. A light that is added or placed anew under a test
or a scene has that started again (`draw_borrowed_anew`), as whoever places one looks at the test to see where it is.

*A blink of such a light is beside the run* (`Driven::blink`). It takes no turn, stops nothing and restarts nothing: the
light follows a source of its own for three beats and is then given its own word again, or what the run shows now. A
run that starts anew under it, for a setting, waits for its end; any other word ends it at once, an Off first of all.
A lock, a sleep or an Off ends it over a light that is dark already too, whose word does not change (`wants_dark`).
After it the worker is asked for the picture on hand once more (`is_shown_anew`): one whose screen stands still has given
the light all there is.
An Off the light had not heard is still that Off afterwards. One it had heard is "put back", since the dark it was in is
what the blink read as it began. Under a test, a scene or a lock none starts.

*Before the computer sleeps* a lamp has to be dark, as it keeps its last picture through the whole sleep. The turn only
tells it, so `away.rs` waits with what is left of its 2 s for every such light that is wanted dark (`is_dark_by`). A
sleep behind a lock crosses no edge and puts out nothing, and waits for them all the same, behind the turn of the lock.

*From the first moment of the quit nobody is told anything.* The host puts the lights back then, and a start still under
way must not light one again. One that a blink, a test or an app lit over an Off or a pause is given that word first: the host
puts back what is lit, and that is from before the Off.

`driven_said_tests.rs` holds the table, `driven_turn_tests.rs` the turns, and `driven_random_tests.rs` does whatever can
be done in any order and asks after each step whether the rules still hold; `LUMASYNC_DRIVEN_SEEDS` runs more of it.

**A light along the sides of the screen** is placed by the sides it lies along, each perhaps turned round
(`Area::Sides`, `worker/hosted/sides.rs`). The run goes clockwise as seen from the front and begins behind the widest
gap, so one along the left and the top starts at the foot of the left. The zones are shared by the length of the
sides on a 16 to 9 screen, one each at least.

- *The area holds the sides and never the zones.* Only the light knows how many it has, and it can say another number
  the next time it is opened. `stage_of` cuts them each time it is asked, under the running worker, without a turn.
- *A layout from LED Setup of another length than the light has is laid out anew* by its counts as shares, with its
  first corner and its way round. A picture of the wrong length is never sent, so the light would wait in the dark.

**A config that cannot be trusted is refused before anything is torn down**
(`LIGHTING_MODE_INVALID_CONFIG`, `config_check.rs`): a LED calibration whose edge counts do not add
up to its total, holds more than `MAX_TOTAL_LEDS` (4096 — four `u16` edge counts reach 262 140,
and every frame allocates per LED), or carries an enum string this build does not know; or a colour
correction outside the panel's ranges. A bottom gap wider than the bottom edge passes: a wide stand
under a narrow monitor is a real layout. The check is a gate like the device and Hue gates, so the
transaction answers `OUTPUTS_REFUSED` and what ran keeps running. A refused layout (`details` starting `ledCalibration`) opens LED Setup
in the main window (`needsCalibration` in `modeApplyOutcome.ts`). It can only come with a request: a saved one that is
wrong counts as none, and the strip takes one colour (`device-output.md`). The saved colour correction is clamped as the frontend's normaliser clamps it, so a value
an older build let through does not start refusing every mode after an update.

**What stays in the frontend.** The notice copy and its timers, the screen-recording preflight
(it only chooses a notice; the start is what asks), the Hue status read for
the light's word (read-only: it no longer forces a re-apply when a stream comes back, since the worker
follows the live slot), and the retune coalescer.

## Testing

`lighting_mode/outputs_tests.rs` drives the real transaction, the real `apply_mode_change` and
the real worker over a still frame, a recording serial sender, a fake Hue driver publishing into a
real `HueOutputLive`, and an in-memory shell state (`test_support.rs`). Each scenario reads one
ordered log of what the hardware saw — strip packets, Hue starts and stops, mode changes — plus
what was published and what was saved. Most scenarios port a case of the orchestrator's vitest
suite and name it. The boot retry runs on a paused Tokio clock. The production Hue driver is out of
reach of a test binary: resolving it panics under `cfg(test)`, and `KeychainStore` refuses every
call there. So does the production WLED switch-off: the rig manages a `WledPowerOffHandle` that
records `wled:off:<ip>` in the log instead.

`picture_life_tests.rs` runs each case twice, with a picture of the preview and without: over every kind of
mode, with every way the bridge can take it, ended in every way there is. What runs, what is shown and
saved, whose the Hue stream is and what the strip holds have to come out the same. It looks once nothing can
change any more, not after a time: whatever goes on after a press has its answer goes through `later`, and
every turn at the lights through `take_turn`, and both count what is still to come in a test. Work on the
lights that is started any other way is not waited for.

`app_light_life_tests.rs` does so with the light of an app: over everything it can start over, a launch that
still waits included, with everything that can happen while it runs, and every way it ends. What only the app's
light goes through, a dim say, is left out of the run without it. Where the two may differ is written there,
each with its reason.

`switch_life_tests.rs` does it with lights that are switched ("A light is switched by its id"), over ports that act as
a system's do: a port the lighting holds cannot be opened a second time, an open restarts the board, and a strip keeps
its last frame when its port is closed.

The screen is scripted below the production capture path, not in place of it: `ScriptedCapture`
(`ambilight_capture/scripted.rs`) is the platform the rig opens. It records the target and the interval
of every open, refuses or holds one, unplugs a display by its handle, and hands the test the writer of a
pushed capture. So an effect or a test pattern in the rig opens no capture, as in the app.

## Gotchas

- **`get_lighting_runtime` answers from the last publish.** During a transition it reports the
  mode from before it; it never blocks until the transition finishes. A caller that must see the
  outcome reads the transaction's own reply.
- **The driven targets are the truth, not the UI's hopes.** A Hue stream whose stop did not confirm
  stays in `activeTargets`, because the bridge may still count it as its streamer; the test
  lease's stream beside a USB-only mode is not in them, because no mode drives it.
- **Adding a field to the snapshot or the outcome is a wire change**: the contract verifier pairs
  each Rust struct with its interface and pins the count.

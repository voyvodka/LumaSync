# Capture source

Which display is captured, how a capture starts, what it sees of our own windows, and what happens
when it ends. What is made of a frame is in [`picture-quality.md`](picture-quality.md), when it leaves
in [`output-timing.md`](output-timing.md); [`capture-and-pipeline.md`](capture-and-pipeline.md) is the
way in.

Implementation in `src-tauri/src/commands/ambilight_capture.rs` (its header lists the files beside it),
`displays.rs` and `screen_capture_permission.rs`.

## Decisions

**Capture is per-platform and native.** ScreenCaptureKit on macOS, Windows Graphics Capture on
Windows, X11 on Linux. Wayland is not supported and needs `xdg-desktop-portal` before it can be.
**No release is named for it in committed source**, deliberately: the code comment and this file
used to promise different versions, so neither promises one now. `xcap` already falls through to
PipeWire on a Wayland session, which is why it sometimes appears to work — that path is untested and
unsupported, not a soft launch.

**Frames are downscaled before analysis on all three platforms.** `MAX_CAPTURE_DIM` in
`ambilight_capture/reduce.rs` caps the working dimension at 640. Full-resolution analysis buys nothing for
an output that is at most a few hundred LEDs, and it is the difference between comfortable and
impossible inside the frame budget.

ScreenCaptureKit is asked for the smaller frame, so on macOS the reduction happens before the buffer is
handed over. Windows hands over a whole native texture, which is made small on the graphics card before
it is copied to memory; X11 hands over a whole picture, which the processor reduces, each small pixel the
light of four. A graphics card that cannot falls back to the processor's way once, for good. How both work
and what they cost is in [`output-timing.md`](output-timing.md).

On macOS and in the processor's way the stride is `longest_edge / 640` clamped to 1, so the cap is
approximate rather than exact: a 1280-wide display strides by 2 down to 640, but a 1279-wide one strides
by 1 and passes through whole. Displays under 640 are a true no-op.

**`macos-private-api` is enabled**, for fullscreen calibration overlays across all displays. It is
two private KVC keys (`drawsBackground`, `fullScreenEnabled`), not linked private symbols.

**The preview keeps the app's windows out of the capture.** The twin is drawn over the very display
Ambilight samples, so without this the strip would light from its own picture; and the main window,
which stays open beside it, would colour the LEDs the user is looking at.
`preview/exclusion.rs` holds the per-platform rule:
- **macOS.** While a session is open, the capture filter leaves out every window of this app
  (`set_own_windows_excluded` in `ambilight_capture.rs`). Outside a session the app is captured as
  before. The filter goes by application, not window, so a window built after the update is
  covered from its first frame; a per-window filter can only name windows already on screen. The
  update blocks until ScreenCaptureKit confirms and runs before any preview window is built. It is
  skipped when no stream runs, because listing the shareable content raises the Screen Recording
  prompt, which only a capture start may do. A stream that starts later builds its filter from the
  same flag, under the lock that registers it.
- **Windows 10 2004 and later.** Each preview window is content-protected
  (`WDA_EXCLUDEFROMCAPTURE`), and the main window too, only while a session is open: for that time
  it is also missing from screenshots and screen sharing. Earlier builds treat that flag as `WDA_MONITOR` and show the window
  black in the capture, so it is never set there (`RtlGetVersion`; `GetVersionEx` reports what the
  manifest claims).
- **Linux, and Windows before 2004.** Nothing can exclude a window, so the twin hides while a live
  capture source exists (`capture_active`, `on_capture_active_changed`). The bar stays in the
  capture: hiding the only control left would strand the preview. It opens below the band the strip
  reads and cannot be dragged into it; Hue can still pick it up, and the app's own windows still
  colour the lights. Which of the two is on screen — this hold, LED Setup, a display that is gone —
  is decided in one place, `sync_visibility`, on the main
  thread from the state as it is when it runs: LED Setup and a capture start on two threads can
  ask in either order, and the last to run must leave the current state. The bar is told
  (`ledsHeldForCapture`), so it says why there are no LEDs.

Unverified on hardware: app-level exclusion covering later windows, WDA put on and taken off the main
window while it is up, and WDA on a transparent
WebView2 window and its child windows.

**The macOS screen-recording permission is probed, never inferred.**
`src-tauri/src/commands/screen_capture_permission.rs` owns two CoreGraphics calls with very
different side effects, and the split between them is the whole design:

- `CGPreflightScreenCaptureAccess` is a pure query. It never prompts, is safe to call repeatedly,
  and cannot distinguish "denied" from "never asked" — which is why the copy says *check this
  permission*, never *you denied it*.
- `CGRequestScreenCaptureAccess` prompts when the decision is undetermined, and the system shows
  that prompt **once per binary, for the life of the install**. Denied thereafter, it returns
  false without prompting.

So `get_screen_capture_permission` (the command the UI calls before enabling Ambilight) preflights
only, and `select_display` on the capture start path is the *single* caller allowed to request. A
UI that gated the start on the preflight answer would short-circuit before the request ever ran,
and a first-run user would never be asked at all. That ordering is load-bearing, not stylistic.

**The display list is Tauri's, joined with what the system knows of each monitor.** Tauri says where
a display is and calls it `\\.\DISPLAY1` or `Monitor #41057`; the name on its bezel, whether it is a
laptop's own panel and which monitor it is come from the system (`displays/list_{windows,macos,linux}.rs`,
joined in `listing.rs` by GDI name, origin and output name). A display the system says nothing of stays
in the list, without a name. Three things the join has to know:
- Windows refuses `QueryDisplayConfig` in a remote session, so the names and identities are gone there
  and the displays are not.
- One display can be several monitors: a duplicated desktop on Windows, a mirrored one on macOS, whose
  mirror Tauri leaves out of its list.
- AppKit names screens on the main thread only, so a look has that thread note them first
  (`note_names`).

**The chosen display is a monitor, not a name.** Windows numbers its displays anew on a start or a
wake, macOS shuffles their places, and a dock moves them to other ports. An id made of either then
names another monitor, which was captured as if it were the chosen one with nothing saying so. A choice
is therefore saved as a record (`ShellState.captureDisplay`) of what does not move:
- `key`, the system's stable name for the monitor on its connection: the device path without its class
  on Windows, the display UUID on macOS, the connector on X11. It is also `DisplayInfo.id`.
- `model` and `unit`, from the EDID: maker and product, and a hash of its serial numbers and date. Not
  a hash of the whole block, which a monitor may word differently on HDMI and DisplayPort, and `None`
  for the serials that makers leave in every unit. The log never names a unit.

`resolve` (`displays/choice.rs`) finds it again, and its table of cases is the test. The unit decides,
wherever the monitor is plugged in. Another unit or model under the saved key contradicts it: that is
not the chosen monitor. A monitor with no serial is found by its key, or as the only one of its model
where its port is empty. `twin` is noted once another monitor that cannot be told from it was connected
beside it, on every whole list and not only at the choice; from then on only the key is trusted, or
unplugging the chosen one would hand its place to the other for good. `twinKeys` says where the others
stood then, those only unplugged since among them: left there, they are the others and the chosen one is
gone; one on another port may be either.
Where nothing decides, the answer is `unsure`, never a guess.

What a list cannot say changes nothing. With no identities in it (a remote session) the choice goes by
the old name, and where that is not there either, the last list and the last answer stand; so they do
when the displays cannot be listed at all. With no list before it, a choice that was told apart once
waits in the dark (`by_old_name`): sent by its old name alone, a capture would open the main display.
That ends with the looks at such a list, eight seconds after the last report, since a remote session may
never name a monitor; from then on the old name decides, until a list names one. Only a list with
identities writes the record.

`selectedDisplayId` keeps its old form, `<name>:<x>:<y>`, and is written with every record, because an
older build reads nothing else. A choice of such a build is taken over at the first list that has it
(`displays/moved_id.rs`): the very same id, else on Windows and X11 the only display of that name. macOS
cannot go by the name, which is the model: with one of two equal monitors unplugged, its twin would be
saved in its place and stay captured after the other came back. There it is the display standing at the
saved physical position, because 1.5.4 stored physical pixels and its id for a second display on a scaled
screen matches none. The position can mislead the same way, since beside a 1920-point screen the first of
two 4K monitors at 2x has the physical `x` the second has in points. So it counts only where a twin at the
saved position would overlap the display. On macOS a choice of an older build has therefore to be made again
(`earlierMissing`) where the display was moved since, where 1.5.4 saved it left of the main screen, or where
it stands right of a screen as wide as itself or wider: a 2560-pixel monitor at 2x is 1280 points, beside a
1512-point laptop. A 4K one there is 1920 points and is found.
Where the id and the record's `legacyId` differ, an
older build has chosen since, and its choice is taken over again. The match also keeps both fresh when
the monitor has moved (`heal`), unless another choice was made meanwhile. If that write fails, the lights
follow the monitor all the same; the answer carries `saveFailed`, which raises the "settings can't be
saved" notice, and every later look tries the write again.

**A missing display is said, and waited for in the dark.** `judge` (`displays.rs`) makes one answer of
the list and the choice: what the windows are told (`DisplaySnapshot.capture`) and what the capture is
told to open (`CaptureTarget`), so no window makes up a fallback of its own. The preview, the twin and
a test pattern's shape go by it too (`light_display`). The state says which display was matched, never
that its capture opened; that is `RuntimeHealth`'s. A choice that was made and is gone is `waiting` for
ten seconds (`MISSING_AFTER`), as long as the lights hold the last picture: a monitor that wakes, a dock
or a changed input is back by then. Then it is `missing`, and the lights go dark and stay so until it is
back, however long that takes: somebody who chose the TV did not ask for the light of the monitor beside
it. No other display is opened, neither while a mode runs nor by a start or a launch
(`CaptureTarget::Waiting`). The mode stays on, Hue keeps its area with the lamps dark, and the return is
one open and nothing else. While it is not there the displays are looked at again after 1, 2, 4, 8, 15
and 30 seconds, a minute in all, in case the system reports a late monitor in none of its messages. While
a mode is dark for it and somebody is there, the looks go on once a minute (`Seen::Awaited`), since not
every return is reported and nothing else would end the dark. Every start looks afresh too, so Off and on
again finds a display that is there. A list that says nothing in between ends none of this.

The main display stands in (`CaptureTarget::StandIn`) only where the chosen one is not known to be gone,
since dark for want of telling would look like a broken app:

- `earlierMissing`: a choice that no list with identities has ever matched, of an older version or picked
  in a remote session.
- `unsure`: a monitor that cannot be told from the chosen one is on a port where neither it nor its like
  stood. For one that says nothing of itself, any other that says as little and is called the same. Where
  only its like are left, each on its old port, it is `missing`.

The notices say each state but `waiting`. For a `missing` display they name it and offer the main one in
its place with one press, which is a new choice (not by name where the two are called the same); where several are connected they lead to LED Setup too,
as the other two states do. LED Setup keeps the missing display as its title and lays the strip out at
its last seen shape; its test runs on the strip without the overlay, which is refused for a display that is not
connected (`OVERLAY_DISPLAY_NOT_FOUND`) rather than drawn on another. An open overlay and the preview's
twin and bar go along with their display (`follow_displays`): placed again when it changes, off the screen while
it is gone, which ends a test scene. A preview opened meanwhile is on the main display, for want of the
other. The log says where the light comes from whenever that changes. Whoever finds an answer that differs from the
last one, a window that asks included, tells the main window (`displays://changed`), so a page that is
open beside the one that asked hears of it.

A look at the displays can wait for the main thread, so it holds no lock, runs off that thread and has
a number: one that took longer cannot undo a newer one. Every start of a capture settles its target
first (`aim_capture`), from the last list and the choice as saved then, before it takes the runtime
lock; it looks again when a change was heard of since that list.

**Displays are looked at when the system says they changed.** `displays/watch.rs` looks at the start and
half a second after the last report of a burst, since one plug is told in several steps. A list that
could not be read or named no monitor is read again after 1, 2 and 5 seconds, then with the next
report; nothing polls but a mode that is dark for its display. `away.rs` hears the reports, as it already listens to the system there:
`WM_DISPLAYCHANGE` in its hidden window on Windows, `NSApplicationDidChangeScreenParametersNotification`
on macOS. X11 has a connection and thread of its own for RandR's. Coming back from away counts as a
report too: a display that was asleep may be listed anew. LED Setup follows `displays://changed` while
it is open: the list, the display it shows, an untouched automatic split and a running test's overlay.
Whether every system reports a display that joins late after a wake is unverified on hardware.

**One source per worker, whatever captures come and go behind it.** A worker is given one
`SupervisedSource` (`ambilight_capture/supervised.rs`) and one frame slot (`LatestFrame`, `slot.rs`)
for its whole life, so a capture can be opened again under it without closing an output, taking a
transaction's turn or starting the smoothing afresh. What the pieces promise:

- **A capture is opened through `OpenCapture`,** the platform's or a test's script. It is told which
  display (`CaptureTarget`) and the shortest gap between frames, and brings frames through its own
  `SessionWriter`, or is fetched from on every read (X11).
- **A slot serves many sessions.** `begin_session` hands out the next writer, and what an older one
  still publishes or fails is ignored; so is a frame that was in flight when its own session failed.
  A failure stands until the next session delivers its first frame.
- **The failure and the picture are two facts.** A frame put in with `hold` is handed out while the
  failure stays set, so the lights can fade while the capture still reads as lost: while one is shown
  the worker goes on reporting the failure behind it, or the notice would be gone after three seconds
  (`report_failure_behind_held_frame`), but for a display that is waited for. It never covers a
  live picture, which on a still screen it would do for good, and it counts as no capture in the
  frame rate or the history.
- **The target sits in a cell with a revision** (`TargetCell`), which changes only for another target.
  A capture compares it with what it opened, so a display that joins while an open is in flight is
  still found. The display list writes it and names the display by the handle its capture opens
  (`NativeDisplay`), so nothing is looked up again. `Saved` is left for a display the system does not
  know, and for lists that say nothing: at once for a choice no list has told apart, and for any other
  once the looks are over. The platform finds it by the old id's name (macOS by its place) and takes the
  main one when nothing matches.
- **The worker looks at its source once a second** (`worker/source_watch.rs`): `tick` for what the
  source does for itself, `state` for how it is doing. A failed read alone says neither.
- **A wait for a display is no failure** (`SourceState::WaitsForDisplay`). It can last the night, so the
  worker tells and logs nothing of it, the recovery says when it begins and when the picture is back, and
  a source that is fetched from is asked twice a second once the lights are dark, not at the capture's
  rate. What goes wrong afterwards is told two seconds after the display's return, not after its going.

**A capture comes back by itself.** A locked screen, a graphics driver that restarts, a monitor that
is switched off or changes its resolution each end a capture, and each used to leave the lights on the
last picture until the user pressed the mode again. The source now closes what is left and opens
another, for a moved target too. `supervised/policy.rs` is the rule alone, with no clock or thread;
`supervised.rs` carries it out.

- **What the lights do.** They keep the last picture for ten seconds, then go dark over two
  (`HOLD`, `FADE`), and come back with the first new frame.
- **When it tries.** After 0.5, 1, 2, 4, 8, 15, 30 and then every 60 seconds, without an end: installing
  a graphics driver takes minutes. A change of the displays, a return from away and a press try at once
  and start the pauses over; so does a change the system reported that ended in the same list, as after
  a driver was installed or when the only monitor is back. The look at the displays that follows a return is
  no such report (`Heard`): with the same list it would be a second try for one reason. A capture that opened but shows nothing within three seconds failed too
  (`FIRST_FRAME`). Five captures in ten minutes that each showed something and stopped are asked for
  once a minute, so the lights cannot blink.
- **When it does not.** A refusal by Windows is asked about once more. A start Windows refuses without a
  reason (`…SESSION_START_FAILED`) is tried five times more over some three minutes and then left to a
  press, a change of the displays or a return, because each one leaves graphics memory behind (see
  "A setting this Windows refuses" below). A missing macOS permission is
  looked at every ten seconds without asking for it. Where an open could raise the system's own
  question (macOS), nobody's absence may fill the screen with it: two opens in an outage, at 2 and 30
  seconds, and then the user's press. A change of the displays, a return and a press try at once here too,
  and the same two follow, counted from that moment and not from a loss that can be an hour old. A stop the user made from the macOS menu bar is theirs: only a
  press starts it again, whatever another display, a dock or a lock changes meanwhile (`barred`). `StartedBy` says whether a person is there: a press, the launch, or nobody (a
  settings refresh, a strip that joins, a return).
- **Who opens.** One thread, there only while something is wrong, decides; each open has a thread of its
  own, because a system call that never returns would otherwise hold the next try, and with it an Off.
  A start holds the runtime's lock, so it waits for its first open for a second (`START_WAITS`), whoever
  asked. One that fails in that time answers a press with its reason; one that has not answered yet
  leaves the mode on and dark, is told as a capture being tried, and lights the lights when it is done.
  What an open brings back after its turn is over is closed unseen: the slot's session and the target's
  revision say whether it still is what is wanted. Dropping the source waits for neither thread.
- **What is told.** `CaptureWatch` lasts as long as the runtime and is what a start, `away.rs`, the
  display list and the telemetry share. A stop is told after two seconds, since most are over by then;
  `captureRecovery` says whether it is being tried, keeps stopping, or needs the user.

A fetched source (X11) has nothing that dies in the background: a failed read is its only sign, so it
is opened again by the same rule (`is_pulled`).

**A display in HDR is captured in floating point.** Windows only. A desktop in HDR is composed as light
in 16-bit floats, where 1.0 is 80 nits, and ordinary white is as bright as the user's slider "SDR
content brightness" says. An 8-bit capture of it is cut off where its range ends, which Microsoft calls
washed out, so the lights lose brightness and colour. Such a display is therefore opened as `Rgba16F`; what becomes of
the picture is in [`picture-quality.md`](picture-quality.md), "A display in HDR reads as the same
desktop without it". Any other is opened in
8 bits as before.

- **Whether it is in HDR is asked of DXGI** (`hdr_windows.rs`: `DXGI_OUTPUT_DESC1.ColorSpace`, as OBS
  does), when a capture opens. The display configuration has an "advanced color" flag too, but that is
  also for SDR displays whose colours Windows manages. There 1.0 is the display's own white, 8 bits lose
  nothing, and dividing by a white in nits would be wrong.
- **A change is found once a second** (`CaptureSession::is_outdated`). A DXGI factory says itself that it
  is out of date (`IsCurrent`), in some nanoseconds, so without HDR the look costs nothing. Only then is
  the system asked again, on a thread of its own (`hdr-look`): in the middle of a change of the displays
  it can take its time, and the look runs on the worker. An answer that does not name the display
  changes nothing.
- **HDR switched on or off opens the capture again** the way another display does: the last picture is
  held, no failure is told, and it does not count as a capture that keeps stopping. The state compared
  is the display's and not the capture's format, or a display that fell back to 8 bits would be opened
  again for ever.
- **The slider opens nothing.** Its value is read once a second while the display is in HDR. A new one
  goes to the capture, which reads its last frame again, because a still screen may bring no other.
- **Whatever refuses floating point leaves the display in 8 bits**, as every version before this one
  captured it. It is asked for once, with the best settings, ahead of the order below
  (`start_in_order`). The graphics card is tried before Windows makes anything for the capture
  (`FrameReducer::prepare`), so a card that cannot make such a picture small costs no leaked frame pool.
  A card that fails later ends the capture, which comes back by itself in 8 bits; one that is closed
  because it brought no picture in its time is the last of its kind too (`gave_nothing`), and only that:
  a silent one closed for another display, a lost device or an Off proves nothing, as the monitor may still
  be waking. It is remembered like the refused settings, until the app ends, the user comes back or HDR is
  switched. A press does not lift it: the user pressing a dark mode again would get the same darkness. A display whose white is not told counts as one without HDR.

No display in HDR has been captured yet: the parts are tested with made-up frames on Windows' software
device and one real card. What rests on Microsoft's pages and on OBS alone: that a capture in floating
point is that desktop unchanged, that HDR switched on or off makes the factory out of date, and that a
running 8-bit capture survives the switch long enough to be replaced. The log says at every open that a
display is in HDR, how bright its white is and which way it was captured.

**A black picture is said, once.** Protected video is handed to a capture as black, so the lights go out
during a film and look broken. `picture_black.rs` tells it from pixels and from one fact beside them.
The middle of the picture (15 to 70 % of its height) has no sample above 2, and the strips above and
below are at least 92 % black, which leaves room for a subtitle and a player's buttons but not for a
taskbar: a video in a window has a desktop around it. A black wallpaper would pass that, so some program
must also be keeping the display on, as every player does (`SystemExecutionState` on Windows, the power
assertions on macOS; X11 has no such list and says nothing). The system is asked only while the picture
is black. After twenty seconds of both it is `RuntimeHealth.pictureBlack`. A held or faded picture, a
capture that is not running, an effect and a test scene are black of our own and never count, and the
time is counted in seconds rather than frames, as a protected video may send none. The window says it
once each time the app runs, and keeps it until it has been on screen for twelve seconds, since the user
is watching the film. What each player hands over, and whether it holds the display on, is unverified on
hardware.

## Gotchas

- **A push source that dies says so through its slot.** No frame wakes the worker any more, and a
  still screen sends none either, so silence proves nothing after the first frame. The callbacks that hear of it call
  `SessionWriter::fail`, which is final for that session: Windows' `on_closed` (`AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND`)
  and an error from its frame handler (its own code), which ends the `windows-capture` thread; on
  macOS the stream delegate's stop (`stop_reason`: `AMBILIGHT_CAPTURE_STOPPED_BY_USER` from the menu bar,
  `…PERMISSION_DENIED` where the permission was taken away, else `…STREAM_STOPPED`, with
  ScreenCaptureKit's own words in the log). `…FRAME_UNAVAILABLE` is no stop: a capture opened, or is
  still opening, and no first frame came. `latest` then returns the error, and `wait_beyond` reports no frame but still
  waits its time out, so the loop keeps its pace; the worker reads the failed source twice a second
  (`FAILED_CAPTURE_INTERVAL`). Two more ends reach no callback: a graphics device Windows removed and a
  capture thread that finished without a word, which `CaptureSession::ended` is asked about on every
  tick. The source opens the capture again ("A capture comes back by itself"); a settings refresh, a
  retune and an output choice leave that alone. The user's own repeat restarts at once — the running mode chosen again on any surface, the
  captured display picked again, or Hue's Start again and Reconnect — as it does for a worker that stopped on a panic
  (`ApplyRequest::restart_dead_worker`, `LightingWorkerRuntime::dead`). The main window sends that
  press only while the pushed health says the lights stalled; a press on a mode that runs is no
  choice. A healthy capture pays an uncontended lock per wake: no allocation or log.
  Whether Windows raises `Closed` for an unplugged monitor is unverified on hardware, and so is the
  macOS stop.
- **`AMBILIGHT_CAPTURE_PERMISSION_DENIED` means the macOS Screen Recording permission is missing**, not that capture is broken. It needs a user trip to System Settings, and the app cannot grant it. It is now only produced after a real preflight; a ScreenCaptureKit failure *with* permission granted is `AMBILIGHT_CAPTURE_SHAREABLE_CONTENT_FAILED` instead, usually a wedged `replayd`.
- **`get_displays` needs no permission, so a denied user still sees a full display picker.** It reads Tauri's `available_monitors()` and CoreGraphics, not ScreenCaptureKit. The picker being populated proves nothing about whether capture will produce frames.
- **Windows' capture-control `Drop` detaches its stop onto its own thread.** `CaptureControl::stop()` both signals and joins the WGC message-loop thread, an indeterminate wait. That `Drop` runs on the thread executing the mode command during a mode switch, so calling `stop()` inline would freeze the caller — and with it every mode command queued behind it — falsifying the non-blocking contract the macOS sibling (`MacOSCaptureSession`) already honours. No grace-period sleep is needed the way macOS needs 150 ms: that sleep guards a DispatchQueue ref-count race specific to `SCStream`, which `windows-capture` has no equivalent of.
- **Windows asks to capture without its yellow frame; whether it gets that is the OS's call.** WGC's default draws a frame round the captured display for the whole session, so with Ambilight on the screen sat inside a yellow-orange line. The session asks for `DrawBorderSettings::WithoutBorder`, gated on `is_border_settings_supported()` the same way as the pointer setting below; where it is absent or refused, the capture starts with the frame (next entry; `[ambilight-capture/windows] this build cannot drop the capture frame` or `Windows refused to drop the capture frame` in the log). Where the property exists, Microsoft documents that setting it to `false` takes `GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless)` first, and `windows-capture` 2.0.1 never requests it. Without that access the set succeeds and is ignored, so no error surfaces and the frame stays: whether it is gone on a given build is checked by eye, not read from the log. Requesting the access ourselves is the next step if a build keeps the frame.
- **A setting this Windows refuses is left out; it does not end the start.** `GraphicsCaptureSession.MinUpdateInterval`, which paces the capture, arrived with Windows 11 24H2 (build 26100), and `windows-capture` answers a paced start on anything older with `MinimumUpdateIntervalUnsupported` instead of leaving the pace out, so asking for it unconditionally stopped Ambilight from starting there at all. `start_in_order` (`ambilight_capture/start_order.rs`) tries, in this order and leaving out what the system says it lacks: no frame and paced, framed and paced, no frame and unpaced, framed and unpaced, all without the pointer, then the last of them with it. A display in HDR is asked for in floating point before all of these (above), and once that is refused the order is the same for it. A refusal that names its setting drops that setting; one that does not (`WindowsError`, which the border, the pace, the session and the frame pool all share) moves on to the next line. A refused display and a lost graphics device (`DXGI_ERROR_DEVICE_*`) end the start at once, because no setting changes them. A refusal that names nothing is remembered once other settings have worked (`Settled`), and the next start goes straight to those: `windows-capture` 2.0.1 returns from such a refusal without closing the frame pool its own handler keeps alive, and with the refusal forced in a copy of the crate each one left about 18 MB of graphics memory, 13 MB of process memory and 87 handles behind at 1080p. A start that never worked, a lost device among them, says nothing about the settings, so none is remembered; but once every line was refused, an open nobody asked for tries the first line alone (`none_worked`) until one works, a press tries them all, or the user comes back. The memory ends with the app or when the user comes back from sleep, a lock or a dark display (`away.rs`), so one hiccup does not keep the frame on for days. Every refusal is logged with its settings and Windows' own error, and the line that says what the capture does without tells a setting this build lacks ("cannot") from one Windows refused ("refused to"). Unpaced, Windows delivers at the screen's rate; the reducer copies one frame in each gap and keeps the last of a burst on the card until its turn, since that one may be the last before a still screen ([`output-timing.md`](output-timing.md)). The order is tested, the start itself is not: Windows 10 22H2 and Windows 11 23H2 are unverified.
- **The pointer is left out of the picture.** Parked at a screen edge it would land in an edge LED's sample. ScreenCaptureKit is configured with `with_shows_cursor(false)`. WGC gets `CursorCaptureSettings::WithoutCursor` where `is_cursor_settings_supported()` says the setting exists; on a Windows 10 build without it, `windows-capture` would refuse the whole start with `CursorConfigUnsupported`, so there the pointer stays in the picture and the log says so. A refusal that does not name its setting costs the pointer last (`start_in_order`), after the frame and the pace, because only one more try is spent on it: no Windows is known to refuse it.
- **A failed start on Windows is told by the system's own number.** `windows-capture` drops the error of a refused display (`ItemConvertFailed`), so the display is handed to it in a wrapper that keeps the number (`AskedMonitor`). `E_ACCESSDENIED` there is `AMBILIGHT_CAPTURE_ACCESS_REFUSED`: Windows refuses this app a capture, seen by others on builds where every privacy switch was on, so the notice offers the settings page (`ms-settings:privacy-graphicscaptureprogrammatic`) and does not claim a switch is off. A handle that names no display any more is `…MONITOR_NOT_FOUND`, a graphics device that went at any step `…DEVICE_LOST`, and only what none of these explains keeps an internal code. The log has the number, the settings tried and the Windows build. No refusal could be tried on hardware; the numbers are tested as a table, and a display that is gone against Windows itself.
- **A capture failure *after* a successful start can only travel through telemetry.** The command already returned `AMBILIGHT_MODE_STARTED`, so no status code is left to carry it. `RuntimeTelemetrySnapshot.last_capture_error_code` holds the reason, sticky for the worker's lifetime, and `last_capture_error_at_secs` is what separates "failing now" from "failed once and recovered" — read them together or a display unplugged an hour ago looks identical to one unplugged a second ago. A push source reaches that branch only through its failed slot (above); a pull source by returning the error. The failure branch of the worker loop carries its own `flush_if_due` for exactly this reason: the success branch owns the only other flush, so without it a sustained outage would freeze telemetry at the last good frame.
- **The UI learns about a stall by push, not by polling telemetry.** `get_runtime_telemetry` is only polled while Settings → Appearance "Show stats for nerds" is on, and it is off by default, so the stall notice (and the Lights page's serial link-budget note) cannot ride that poll. Each flush instead derives a `RuntimeHealth` — what `CaptureWatch` says of the capture (where none watches, the failure reason while it is younger than `CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`), plus the link budget — and `RuntimeTelemetryWindow` emits `telemetry://health-changed` to the main window only when it differs from what that worker last sent: once at the worker's first flush (which also overwrites whatever the previous worker left), once when a stall starts, once when it clears. A worker that ends having reported something sends the empty value from its `Drop`. The emitter is a process-wide sink registered in `lib.rs` setup, because the worker is handed only the snapshot `Arc`; a worker started before registration publishes nothing. The frontend attaches one listener per window for the app's lifetime and seeds it with a single `get_runtime_telemetry` read, which covers a WebView reload in the middle of a stall — the worker will not repeat itself until something changes. That read's `health` is the value last published, kept in `TelemetryStore` at every place that pushes one and also where no sink is registered; working it out again from the numbers beside it brought back the stall and the link budget of a worker that was gone. The link is one strip's: `linkBaud` is the speed of the strip `linkMaxFps` is about, sent with it so no window has to guess which. Cost: nothing per frame; one comparison per one-second flush, and an event only on a change.
- **Collection stays on with the setting off, because it costs nothing worth gating.** Per frame the worker adds two or three `u32` increments, one `f32` store into a struct it owns and one `Instant::now()` for the flush check — no lock, no allocation; once a second it locks an uncontended mutex to publish, cloning a string only while capture is failing, and appends one 16-byte sample to the capture-rate history — a `VecDeque` allocated once at 300 entries, so the push never allocates. A standalone `rustc -O` replica of that bookkeeping measured about 20 ns per frame on an Apple-silicon Mac, 15 ns of it the clock read: roughly 1 µs per second at 60 fps, against a 50 ms frame interval. Hue adds one relaxed atomic increment per packet. None of it is worth a flag, and the stall push above depends on the same window. What the setting removes is the reading side: the 1 Hz `get_runtime_telemetry` IPC, its JSON round trip, and the Hue runtime lock plus `format!` it takes per call, and the readout's `get_runtime_telemetry_history`. The readout reads both every 2 s while it is open even with the lights off, because the history outlives the worker and the gap up to now is part of what it shows.
- **The capture-rate history is kept in Rust so it is there when the readout opens.** Five minutes of one-per-flush samples (`epochMs`, `fps`, `targetFps`) live in the app-lifetime telemetry store, not the worker, so they span mode changes; a stopped worker adds nothing and the readout draws that as a gap, never as zero. A synthetic test pattern records none — it captures nothing. `targetFps` is the rate capture was *asked* for (`capture_interval_for`: 20 for Hue alone, about 30 with a strip), a ceiling rather than a goal: capture counts distinct frames, so a still screen reads well under it with nothing wrong. Judging the rate against it — the status bar's fixed 45/25 thresholds do not, and a Hue-only session can never read above "low" — still has to allow for that. The timestamps are wall clock, for display; `Instant` does not advance while a Mac sleeps, so an age-based scheme would join samples from either side of a sleep into one line.

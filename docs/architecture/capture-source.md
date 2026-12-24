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

Only macOS gets it for free: ScreenCaptureKit is asked for the smaller frame, so the reduction
happens on the GPU before the buffer is handed over. Windows and Linux both receive a whole native
frame — `windows-capture` 2.0 and, on Linux, `xcap` 0.11 expose no equivalent of the `output_size`
hint — and reduce it CPU-side through the shared `frame_from_rgba`. That is a nearest-neighbour
scaffold, not the design, and keeping one implementation for both is what stops the two paths
drifting apart. Both hand it RGBA (Windows is asked for `Rgba8`); only macOS delivers BGRA, and it
does its own conversion.

The stride is `longest_edge / 640` clamped to 1, so the cap is approximate rather than exact: a
1280-wide display strides by 2 down to 640, but a 1279-wide one strides by 1 and passes through
whole. Displays under 640 are a true no-op.

**`macos-private-api` is enabled**, for fullscreen calibration overlays across all displays. It is
two private KVC keys (`drawsBackground`, `fullScreenEnabled`), not linked private symbols.

**The preview keeps its own windows out of the capture.** The twin is drawn over the very display
Ambilight samples, so without this the strip would light from its own picture.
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
  (`WDA_EXCLUDEFROMCAPTURE`). Earlier builds treat that flag as `WDA_MONITOR` and show the window
  black in the capture, so it is never set there (`RtlGetVersion`; `GetVersionEx` reports what the
  manifest claims).
- **Linux, and Windows before 2004.** Nothing can exclude a window, so the twin hides while a live
  capture source exists (`capture_active`, `on_capture_active_changed`). The popup stays in the
  capture: hiding the only control left would strand the preview. Whether the twin is on screen —
  the popup's switch and this hold — is decided in one place, `sync_twin_visibility`, on the main
  thread from the state as it is when it runs: a switch and a capture start on two threads can
  ask in either order, and the last to run must leave the current state. The popup is told
  (`twinHeldForCapture`), so a twin switched on but off screen says why.

Unverified on hardware: app-level exclusion covering later windows, and WDA on a transparent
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

**A saved display that no longer resolves falls back to the primary, and says nothing.**
`read_displays` builds each id as `<name>:<x>:<y>` from Tauri's monitor API, which no capture API
can match whole, so each platform keys on the part it can see. Windows keys on the
`\\.\DISPLAY<N>` device name and Linux on the xrandr output name, dropping the `:x:y` tail
(`select_named_monitor`), so moving a display keeps the match. macOS keys on the `x:y` origin alone, because `SCDisplay` exposes
no name, so rearranging displays in System Settings breaks it. That origin is in points on both
sides: `tao` multiplies `CGDisplayBounds().origin` by the display's backing scale while
`SCDisplay.frame()` reports points, so `read_displays` divides it back (`logical_origin`,
`displays.rs`) — without that, a HiDPI display at a non-zero origin never matched and the user
silently got the primary. Keying on `CGDirectDisplayID` instead would survive a rearrangement, but
changes the contract shape. 1.5.4 stored physical pixels, so its id for a second display on a scaled
screen matches none. The new id is saved when the displays are next read for the Lights page,
LED Setup or a strip's page (`get_displays`; `displays/moved_id.rs`): on Windows and Linux that of the
only display with the saved name, since capture goes by the name there too; on macOS that of the display standing at the
saved physical position. macOS cannot go by the name, which is the model: with one of two equal
monitors unplugged, its twin would be saved in its place and stay captured after the other came back.
The position can mislead the same way, since beside a 1920-point screen the first of two 4K monitors
at 2x has the physical `x` the second has in points. So it counts only where a twin at the saved
position would overlap the display; a 1.5.4 choice left of the main screen, or one of the layout just
named, has to be made again. All three then go through
`select_display_index`: the exact id, else the primary, else the first display. The fallback is
what stops a replug failing the start. It is also silent, with no log line and no status code, so
a user can end up capturing the wrong monitor with nothing saying so. Keep the fallback, and
surface it rather than remove it.

`get_displays` answers the list together with where the light comes from (`DisplaySnapshot.capture`),
so no window makes up a fallback of its own: a saved id that matches nothing is `earlierMissing`, with
the main display standing in. The state says which display was matched, never that its capture opened;
that is `RuntimeHealth`'s. No window shows it yet. Whoever finds an answer that differs from the last
one, a window that asks included, tells the main window (`displays://changed`), so a page that is
open beside the one that asked hears of it. A display that was moved is saved, and answered, under its
new id. If that write fails, the answer still says what is captured: the moved display where the
capture goes by name, the main one on macOS. It also carries `saveFailed`, which raises the "settings
can't be saved" notice, and every later look tries the write again.

**One source per worker, whatever captures come and go behind it.** A worker is given one
`SupervisedSource` (`ambilight_capture/supervised.rs`) and one frame slot (`LatestFrame`, `slot.rs`)
for its whole life, so a capture can be opened again under it without closing an output, taking a
transaction's turn or starting the smoothing afresh. For now the source opens one capture and passes
it through. What the pieces promise:

- **A capture is opened through `OpenCapture`,** the platform's or a test's script. It is told which
  display (`CaptureTarget`) and the shortest gap between frames, and brings frames through its own
  `SessionWriter`, or is fetched from on every read (X11).
- **A slot serves many sessions.** `begin_session` hands out the next writer, and what an older one
  still publishes or fails is ignored; so is a frame that was in flight when its own session failed.
  A failure stands until the next session delivers its first frame.
- **The failure and the picture are two facts.** A frame put in with `hold` is handed out while the
  failure stays set, so the lights can fade while the capture still reads as lost: while one is shown
  the worker goes on reporting the failure behind it, or the notice would be gone after three seconds
  (`report_failure_behind_held_frame`). It never covers a
  live picture, which on a still screen it would do for good, and it counts as no capture in the
  frame rate or the history.
- **The target sits in a cell with a revision** (`TargetCell`), which changes only for another target.
  A capture compares it with what it opened, so a display that joins while an open is in flight is
  still found. Until the display list carries handles, every target is `Saved`: the platform's own
  match by id, as described above.
- **The worker looks at its source once a second** (`worker/source_watch.rs`): `tick` for what the
  source does for itself, `state` for how it is doing. A failed read alone says neither.

## Gotchas

- **A push source that dies says so through its slot.** No frame wakes the worker any more, and a
  still screen sends none either, so silence proves nothing. The callbacks that hear of it call
  `SessionWriter::fail`, which is final for that session: Windows' `on_closed` (`AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND`)
  and an error from its frame handler (its own code), which ends the `windows-capture` thread; on
  macOS the stream delegate's stop (`AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE`, ScreenCaptureKit's own
  words in the log). `latest` then returns the error, and `wait_beyond` reports no frame but still
  waits its time out, so the loop keeps its pace; the worker reads the failed source twice a second
  (`FAILED_CAPTURE_INTERVAL`) to keep the error recent, and the outputs go on with the last frame.
  Nothing restarts the capture by itself: a settings refresh, a retune and an output choice all keep
  the dead worker. The user's own repeat does — the running mode chosen again on any surface, the
  captured display picked again, or Hue's Start again and Reconnect — as it does for a worker that stopped on a panic
  (`ApplyRequest::restart_dead_worker`, `LightingWorkerRuntime::dead`). The main window sends that
  press only while the pushed health says the lights stalled; a press on a mode that runs is no
  choice. A healthy capture pays an uncontended lock per wake: no allocation or log.
  Whether Windows raises `Closed` for an unplugged monitor is unverified on hardware, and so is the
  macOS stop.
- **`AMBILIGHT_CAPTURE_PERMISSION_DENIED` means the macOS Screen Recording permission is missing**, not that capture is broken. It needs a user trip to System Settings, and the app cannot grant it. It is now only produced after a real preflight; a ScreenCaptureKit failure *with* permission granted is `AMBILIGHT_CAPTURE_SHAREABLE_CONTENT_FAILED` instead, usually a wedged `replayd`.
- **`get_displays` needs no permission, so a denied user still sees a full display picker.** It reads Tauri's `available_monitors()`, not ScreenCaptureKit. The picker being populated proves nothing about whether capture will produce frames.
- **Windows' capture-control `Drop` detaches its stop onto its own thread.** `CaptureControl::stop()` both signals and joins the WGC message-loop thread, an indeterminate wait. That `Drop` runs on the thread executing the mode command during a mode switch, so calling `stop()` inline would freeze the caller — and with it every mode command queued behind it — falsifying the non-blocking contract the macOS sibling (`MacOSCaptureSession`) already honours. No grace-period sleep is needed the way macOS needs 150 ms: that sleep guards a DispatchQueue ref-count race specific to `SCStream`, which `windows-capture` has no equivalent of.
- **Windows asks to capture without its yellow frame; whether it gets that is the OS's call.** WGC's default draws a frame round the captured display for the whole session, so with Ambilight on the screen sat inside a yellow-orange line. The session asks for `DrawBorderSettings::WithoutBorder`, gated on `is_border_settings_supported()` the same way as the cursor setting below; where it is absent or refused, the capture starts with the frame (next entry; `[ambilight-capture/windows] this build cannot drop the capture frame` or `Windows refused to drop the capture frame` in the log). Where the property exists, Microsoft documents that setting it to `false` takes `GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless)` first, and `windows-capture` 2.0.1 never requests it. Without that access the set succeeds and is ignored, so no error surfaces and the frame stays: whether it is gone on a given build is checked by eye, not read from the log. Requesting the access ourselves is the next step if a build keeps the frame.
- **A setting this Windows refuses is left out; it does not end the start.** `GraphicsCaptureSession.MinUpdateInterval`, which paces the capture, arrived with Windows 11 24H2 (build 26100), and `windows-capture` answers a paced start on anything older with `MinimumUpdateIntervalUnsupported` instead of leaving the pace out, so asking for it unconditionally stopped Ambilight from starting there at all. `start_in_order` (`ambilight_capture/start_order.rs`) tries, in this order and leaving out what the system says it lacks: no frame and paced, framed and paced, no frame and unpaced, framed and unpaced. A refusal that names its setting drops that setting; one that does not (`WindowsError`, which the border, the pace, the session and the frame pool all share) moves on to the next line. A refused display and a lost graphics device (`DXGI_ERROR_DEVICE_*`) end the start at once, because no setting changes them. A refusal that names nothing is remembered once other settings have worked (`Settled`), and the next start goes straight to those: `windows-capture` 2.0.1 returns from such a refusal without closing the frame pool its own handler keeps alive, and with the refusal forced in a copy of the crate each one left about 18 MB of graphics memory, 13 MB of process memory and 87 handles behind at 1080p. A start that never worked, a lost device among them, is not remembered. The memory ends with the app or when the user comes back from sleep, a lock or a dark display (`away.rs`), so one hiccup does not keep the frame on for days. Every refusal is logged with its settings and Windows' own error, and the line that says what the capture does without tells a setting this build lacks ("cannot") from one Windows refused ("refused to"). Unpaced, Windows delivers at the screen's rate and each frame is a full readback; dropping frames in the handler is no way out, because the last one before a still screen could be the one dropped. The order is tested, the start itself is not: Windows 10 22H2 and Windows 11 23H2 are unverified.
- **The Windows frame includes the cursor; the macOS frame does not.** ScreenCaptureKit is configured with `with_shows_cursor(false)`. WGC gets `CursorCaptureSettings::Default`, which leaves the session's cursor capture at the system default, and that default is on, so a pointer parked at a screen edge can land in an edge LED's sample. `WithoutCursor` is not a drop-in fix: where `GraphicsCaptureSession.IsCursorCaptureEnabled` is absent (older Windows 10 builds), `windows-capture` refuses to start the session with `CursorConfigUnsupported`, so the setting has to be gated on `is_cursor_settings_supported()`.
- **A capture failure *after* a successful start can only travel through telemetry.** The command already returned `AMBILIGHT_MODE_STARTED`, so no status code is left to carry it. `RuntimeTelemetrySnapshot.last_capture_error_code` holds the reason, sticky for the worker's lifetime, and `last_capture_error_at_secs` is what separates "failing now" from "failed once and recovered" — read them together or a display unplugged an hour ago looks identical to one unplugged a second ago. A push source reaches that branch only through its failed slot (above); a pull source by returning the error. The failure branch of the worker loop carries its own `flush_if_due` for exactly this reason: the success branch owns the only other flush, so without it a sustained outage would freeze telemetry at the last good frame.
- **The UI learns about a stall by push, not by polling telemetry.** `get_runtime_telemetry` is only polled while Settings → Appearance "Show stats for nerds" is on, and it is off by default, so the stall notice (and the Lights page's serial link-budget note) cannot ride that poll. Each flush instead derives a `RuntimeHealth` — the failure reason while it is younger than `CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`, plus the link budget — and `RuntimeTelemetryWindow` emits `telemetry://health-changed` to the main window only when it differs from what that worker last sent: once at the worker's first flush (which also overwrites whatever the previous worker left), once when a stall starts, once when it clears. A worker that ends having reported something sends the empty value from its `Drop`. The emitter is a process-wide sink registered in `lib.rs` setup, because the worker is handed only the snapshot `Arc`; a worker started before registration publishes nothing. The frontend attaches one listener per window for the app's lifetime and seeds it with a single `get_runtime_telemetry` read, which covers a WebView reload in the middle of a stall — the worker will not repeat itself until something changes. That read's `health` is the value last published, kept in `TelemetryStore` at every place that pushes one and also where no sink is registered; working it out again from the numbers beside it brought back the stall and the link budget of a worker that was gone. The link is one strip's: `linkBaud` is the speed of the strip `linkMaxFps` is about, sent with it so no window has to guess which. Cost: nothing per frame; one comparison per one-second flush, and an event only on a change.
- **Collection stays on with the setting off, because it costs nothing worth gating.** Per frame the worker adds two or three `u32` increments, one `f32` store into a struct it owns and one `Instant::now()` for the flush check — no lock, no allocation; once a second it locks an uncontended mutex to publish, cloning a string only while capture is failing, and appends one 16-byte sample to the capture-rate history — a `VecDeque` allocated once at 300 entries, so the push never allocates. A standalone `rustc -O` replica of that bookkeeping measured about 20 ns per frame on an Apple-silicon Mac, 15 ns of it the clock read: roughly 1 µs per second at 60 fps, against a 50 ms frame interval. Hue adds one relaxed atomic increment per packet. None of it is worth a flag, and the stall push above depends on the same window. What the setting removes is the reading side: the 1 Hz `get_runtime_telemetry` IPC, its JSON round trip, and the Hue runtime lock plus `format!` it takes per call, and the readout's `get_runtime_telemetry_history`. The readout reads both every 2 s while it is open even with the lights off, because the history outlives the worker and the gap up to now is part of what it shows.
- **The capture-rate history is kept in Rust so it is there when the readout opens.** Five minutes of one-per-flush samples (`epochMs`, `fps`, `targetFps`) live in the app-lifetime telemetry store, not the worker, so they span mode changes; a stopped worker adds nothing and the readout draws that as a gap, never as zero. A synthetic test pattern records none — it captures nothing. `targetFps` is the rate capture was *asked* for (`capture_interval_for`: 20 for Hue alone, about 30 with a strip), a ceiling rather than a goal: capture counts distinct frames, so a still screen reads well under it with nothing wrong. Judging the rate against it — the status bar's fixed 45/25 thresholds do not, and a Hue-only session can never read above "low" — still has to allow for that. The timestamps are wall clock, for display; `Instant` does not advance while a Mac sleeps, so an age-based scheme would join samples from either side of a sleep into one line.

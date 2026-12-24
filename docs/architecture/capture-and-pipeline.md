# Screen capture and the frame pipeline

From a captured frame to bytes on a wire. This is the only hot path in the application: everything
here runs per frame, and a regression in it is a defect rather than a tuning matter.

Implementation in `src-tauri/src/commands/ambilight_capture.rs` and `lighting_mode/` (the façade
`lighting_mode.rs` lists its modules); the worker is `lighting_mode/worker.rs`:
`start_ambilight_worker` opens the strips and sends the warm-up frame on the caller's thread, and
`WorkerLoop` is the thread, one method per step of its loop.

## Decisions

**Capture is per-platform and native.** ScreenCaptureKit on macOS, Windows Graphics Capture on
Windows, X11 on Linux. Wayland is not supported and needs `xdg-desktop-portal` before it can be.
**No release is named for it in committed source**, deliberately: the code comment and this file
used to promise different versions, so neither promises one now. `xcap` already falls through to
PipeWire on a Wayland session, which is why it sometimes appears to work — that path is untested and
unsupported, not a soft launch.

**Frames are downscaled before analysis on all three platforms.** `MAX_CAPTURE_DIM` in
`ambilight_capture.rs` caps the working dimension at 640. Full-resolution analysis buys nothing for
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

**One capture worker drives every configured output at once.** Hue, serial, and WLED are fed from
the same frame rather than each running its own capture.

That is also the shape for more outputs, if they are ever built: one worker feeding N sources, not
N workers, because the limits sit on the sink side. Hue's 50 ms floor is per bridge, so two workers
at 20 Hz to one bridge is 40 Hz and the bridge drops the stream; one serial port needs one writer or
frames interleave; and one send cadence needs one quality controller, since two backing off
independently against a shared link oscillate. Arbitrary N sinks and a Hyperion-style instance
system were rejected, and `targets` stays a list of channel *types* — making its members instance
ids would break every consumer. What is not built because of it: per-monitor ambilight (only macOS capture is known ready for two streams; Windows pushes frames as it does but has
not been checked for it, X11 needs its capture pull reworked first, and Wayland is not viable), several Hue areas on one bridge (closed), several bridges
(deferred). The worker-count assertions stay valid under this shape, and the `_frame_source`
drop order (`lighting_mode/runtime.rs`) — the last reference to a capture source is dropped on the
command thread, never the worker, or a rapid mode switch crashes macOS — must hold for every source.

**Effects are drawn at each light, not on a screen, and are a mode of their own.** The first effects
drew a screen-space frame and let the strip and Hue sample it. On Hue that failed visibly: each
channel averages a box 30% of the frame wide, a rainbow drawn around the centre averaged to grey, and
a two-channel area showed two slow blobs. So the Effect mode's engine (`lighting_mode/effects/`)
colours every light where it is. The pipeline's effect stage replaces the analysis for an effect —
no sampling, no scene stage, no border crop — and writes the strip's and Hue's smoothing targets
straight from what it drew; `sample` takes nothing from the tick frame the effect's source
(`effect_source.rs`) hands the worker so its pacing and loop run unchanged.

- *Lights.* Every strip LED and Hue channel is an emitter in the room map's cube (`[-1, 1]`, y the
  depth with +1 the TV wall): strip LEDs on the screen's rectangle — the room map's TV anchor when
  there is one, a virtual screen on the TV wall when not — and Hue channels where the room map or
  the bridge puts them. Each has an order `u` along its output (Hue: its rank around the screen,
  evenly spaced, so a travelling effect hops lamp to lamp without a dark gap) and a seed. Extents
  are taken over all of them, so a wave crosses the strip and the room's lamps as one field. Nothing
  derives a sampling region from a light's distance to a surface.
- *A few lamps are never all dark.* An effect drawn for many lights went fully dark for seconds on a
  two-bulb area: a scanner's head in the gap between the lamps, a chase whose gaps lined up for
  both, a twinkle round where neither lit, a sunrise's first minutes. A set of at most eight whole
  lamps (`is_sparse`: every channel its own light) gets its own rules. The scanner walks the lamps'
  order and a chase makes the lamps its slots, so they take turns. The floor itself is held where
  it counts — on the smoothed, corrected Hue output (`hold_hue_floor`), not only in the engine: a
  floor set in the engine's light reached the wire about a fifth short (sRGB out, the correction's
  gamma 2.2 back in), and a smoother handing over between two lamps dipped under it. When even the
  brightest lamp would show under 2 % on the wire (after brightness), every lamp is raised by one
  factor, so the frame keeps its shape and nothing jumps when another lamp becomes the brightest;
  the engine seeds an all-black frame with the palette's colours. Hue's own dimming floor is
  0.2–5 % by model and the entertainment stream documents nothing below it, so 2 % of the peak
  channel is a working floor, not a measured one, and a deep colour shows dimmer than a pale one at
  it. A strip and a Hue gradient light (its segments share one light, so it is a strip of its own)
  keep the native look, as does an area of nine or more lamps. Brightness 0 is off and stays off.
- *Patterns and palettes.* A pattern (`patterns.rs`) gives each light a palette position and a
  perceptual level; the level is applied in linear light. Palettes blend in OKLCh — lightness and
  chroma move evenly and the hue takes the short way — because a straight OKLab line between distant
  hues cuts through grey. A palette that does not wrap plays there and back under a moving pattern,
  so nothing jumps from the last stop to the first. Effects and palettes are listed once, in
  `src/shared/contracts/effectCatalogue.json`, which the frontend imports and Rust reads.
- *Time.* Loops accumulate (`loops += dt × rate(speed)`), so a speed change never jumps; sunrise
  counts real seconds and natural light reads the local time. The clock lives on the runtime owner
  (`effect_clock`), so a worker rebuild carries the effect on; the payload is re-read every step, so
  a retune changes it in place. Stochastic patterns use seeded smooth noise per light.
- *Smoothing.* Hue gets its own short smoothing under an effect (τ ≈ 200 ms) because the bridge does
  not blend between 50 ms updates; the strip gets none, the patterns being continuous.
- *Cost.* `effect_budget_report` (ignored; run in release) measured 3–19 µs median per step for 164
  or 300 LEDs plus six Hue channels, inside the 40–74 µs of the Ambilight path.

Nothing is captured, so no screen-recording permission is asked for and none of the capture notices
can fire; the worker is told it is drawn (`WorkerPacing::drawn`) and paced at the output rate, while
the preview still reports it live. It is its own `LightingModeKind` rather than an Ambilight source,
or the capture preflight, the retune fast path and the tray check would all have taken an effect for
Ambilight. The payload reads one field at a time: an unknown kind is Off, an unknown effect the wave,
an unknown palette or direction the effect's default, so a mode saved by a newer build still reads.

**Test patterns are synthetic frames, not a window that capture then sees.** The LED test renders
its pattern straight into a `CapturedFrame` (`test_pattern.rs`, `SyntheticFrameSource`) with capture
off. That gives the strip exact bytes — the scene stage and the black-border crop are bypassed —
needs no screen-recording permission, and runs the same pipeline rather than a fork of it. The
original concept drew a full-screen animation for capture to sample, which needs the twin and the
popup excluded from capture on every platform (`SCContentFilter`, `SetWindowDisplayAffinity`).
The cost is that a test says nothing about capture or its latency. The LED preview's scenes are that
original concept, built now that the exclusion exists: a full-screen window capture sees, through
the whole pipeline and the user's own settings — black-border crop and scene stage included — with
the twin and the popup kept out (`ui-and-shell.md`). They are kept out of the capture-rate history:
what they measure is a test, not the user's screen.

**The latency scene measures pipeline delay, and says only that.** The scene flips the whole
screen between black and white every 500 ms; the worker (`lighting_mode/latency.rs`) takes a frame
on the far side of a flip as the start of a sample and the first send after it — the strip's
write, or with no strip the hand-off to the Hue sender, whose own 50 ms pace is not in the number —
as its end, and reports the median of the last fifteen to the
popup on `preview://latency`. A flip whose send has not come within 500 ms, or that the next flip
overtakes, counts as dropped rather than slow. The scene runs with smoothing off — the alpha at 1 and the saved presets cleared, since a preset
wins over an alpha in the worker's live settings — no black-border crop, no scene-adaptive stage and Hue snapping, because each would hold the flip back and the
number would measure them instead. On macOS the frame's time is when the display showed it
(`SCStreamFrameInfo.displayTime`, host clock), so the compositor's hand-off is inside the number;
elsewhere it is when the frame reached the app, a few milliseconds later. The strip's own response
and the display's are outside it: those need a camera or a photodiode, so the popup calls the number
"pipeline delay" and claims nothing about light.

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

**One frame, a stage per strip.** The pipeline holds one stage per strip it drives: each samples the
frame with its own LED sequence and window, keeps its own scene-stage state (a strip's spread and
lean are its own lights', not the room's) and its own smoother. The frame-wide parts are shared — the
border cache, the scene stage's view of the frame and its α, Hue and an effect — so a second strip
adds its sampling and smoothing and nothing else, and each strip runs exactly as it would alone
(`each_strip_runs_as_it_would_alone`). The worker gives each output its own sink and send gate,
steps when any of them is due, counts one send per step however many strips took it (strips of different
lengths rarely share a step, so `send_fps` reads close to their sum), and
reports the slowest strip's cost. Until the fan-out lands the mode apply hands it one strip, so one
strip runs byte for byte as before; an effect draws on the first stage only, and the twin shows it.

**Every sampler crops the same black borders.** `BlackBorderCache` re-detects letterbox and
pillarbox bars at most every 0.5 s, and the strip, the scene stage and Hue all sample inside those
insets: `sample_frame_within_insets` maps each LED onto the picture rectangle and keeps its window
out of the bars, so on a 2.39:1 film the top and bottom LEDs take the picture's edge instead of
black. `AmbilightFramePipeline::sample` is where the cache is refreshed, because it is the
first thing the pipeline sees of a frame; the consumers therefore read one answer per frame, however
many strips sample it (`two_strips_share_one_border_detection_per_frame`).
From the per-LED sampler in 1.4.0 until this was fixed the strip sampled the whole frame while Hue
was cropped. These edges are deliberate:

- The detector reads what real films put in the bars, not only clean black
  (`detect_black_borders`). A black frame — a fade, a cut through black — measures nothing
  (`None`) and the crop stays. On a flat dark edge the threshold follows that edge's own black, so
  limited-range video's 16 is still bar; an uneven one (a dim game, a dark interface) keeps the
  fixed threshold, and an edge brighter than 24 means no bar. A line is picture only with two
  samples on it, so a cursor or one bright pixel in a bar is not. Bars come in pairs: a dark band
  on one side only is a dark shot, and a pair that disagrees takes the shallower depth, so no
  picture is cropped — except a bottom bar whose extra content stays in the middle of the width
  with bar again above it, which reads as subtitles and takes the top's depth.
- The cache moves an axis — the letterbox rows or the pillarbox columns, each on its own — only
  when three reads in a row agree on a new depth to within a scan step (about 1.5 s), so a subtitle
  or a shot does not make the edge LEDs jump; the first read after detection is switched on is
  taken at once. When the crop moves, the scene stage skips that frame's change measure
  (`forget_previous_frame`): a histogram read in a different rectangle would look like a cut.
- The setting is read after capture, so switching detection off reaches the strip one frame after
  Hue and the scene stage.
- The worker's warm-up frame is sampled before the pipeline exists and is never cropped; the
  strip's smoother fades away from it over roughly the first second.
- A synthetic test frame is mostly black and the detector would crop it. Test patterns stay exact
  only because `start_led_test_pattern` builds its payload from `AmbilightPayload::default()`,
  which leaves detection off.

**Strip geometry is one answer, pinned on both sides.** Where each LED sits in strip order
(`build_led_sequence` / `buildLedSequence`) and where it samples (`led_to_screen_pos` /
`ledScreenPosition`) are held to one fixture,
`src/features/preview/__tests__/ledScreenGeometry.golden.json`, read by `cargo test` through
`include_str!` and by vitest. Rust is the authority — it decides what the LEDs show — and the
fixture is regenerated from it by the ignored `write_led_screen_geometry_golden` test. The twin
overlay draws each dot at its LED's sampling position, pulled in from the viewport edge. Each
edge's pitches spread end to end, and the bottom counts the stand gap (`bottomMissing`) among them
(`StripShape`): its LEDs sit either side of the gap where LED Setup draws them, the right-hand run
`floor(bottom / 2)` long, so each samples the screen above where it really is. Spreading them over
the whole edge instead, as the sampler once did, put the LEDs beside the stand under screen several
pitches away and showed the twin a strip with no gap. A one-LED edge samples the middle of its edge,
where LED Setup draws it: its lone LED stands for the whole edge, and it used to take the edge's
start corner, which is a colour from a neighbouring edge's end. A strip with no layout on record
runs as one LED (the legacy single-zone path), and since it shows one colour for the whole strip it
samples the whole picture inside any black bars (`WHOLE_FRAME_SAMPLE_WINDOW` via
`sample_window_for`: a window that reaches the whole content rectangle from the LED's place). It
once took the top-left corner, so a red corner tile lit a strip whose screen was blue. With neither a layout nor a
strip output (Hue alone) there is no strip at all (`strip_for_worker`): the fallback LED there was
sampled every frame for nothing and stood in an effect's bounds as a light that does not exist. The
twin's Hue lamps follow the same rule: `TwinLayout.lamps` puts each where it samples the screen, from
the room map's placements over the stream's channels as the worker's sample table reads them
(`hue_lamp_screen_points`), and lines them up along the bottom only when no room map places them —
the bridge's own x/y are depth and side, not a place on the screen.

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
`list_displays` builds each id as `<name>:<x>:<y>` from Tauri's monitor API, which no capture API
can match whole, so each platform keys on the part it can see. Windows keys on the
`\\.\DISPLAY<N>` device name and Linux on the xrandr output name, dropping the `:x:y` tail
(`select_named_monitor`), so moving a display keeps the match. macOS keys on the `x:y` origin alone, because `SCDisplay` exposes
no name, so rearranging displays in System Settings breaks it. That origin is in points on both
sides: `tao` multiplies `CGDisplayBounds().origin` by the display's backing scale while
`SCDisplay.frame()` reports points, so `list_displays` divides it back (`logical_origin`,
`displays.rs`) — without that, a HiDPI display at a non-zero origin never matched and the user
silently got the primary. Keying on `CGDirectDisplayID` instead would survive a rearrangement, but
changes the contract shape. All three then go through
`select_display_index`: the exact id, else the primary, else the first display. The fallback is
what stops a replug failing the start. It is also silent, with no log line and no status code, so
a user can end up capturing the wrong monitor with nothing saying so. Keep the fallback, and
surface it rather than remove it.

**Each captured frame is analysed once; the outputs step on their own clock.** `CapturedFrame`
carries a `seq` (unique per frame, kept by a clone) and a `captured_at`. The worker used to sleep a
fixed `interval / 2` and re-run the whole step on whatever the source held — with a strip that was
three to five passes over each 20 Hz frame, and each pass was smoothed again and counted as a
captured frame. Now the frame and the output steps are separate:

- **Push sources wake the worker.** ScreenCaptureKit and WGC publish into a `LatestFrame` (slot plus
  condvar); the worker waits on it with a timeout no longer than its next output step (and never
  over 50 ms, so a stop is seen). **Pull sources** — X11 via `xcap`, the synthetic test pattern —
  are called at the capture rate; the synthetic pattern at the output rate, since it animates per
  call. A frame whose `seq` was already seen is not sampled or analysed again.
- **A push source that dies says so through its slot.** No frame wakes the worker any more, and a
  still screen sends none either, so silence proves nothing. The callbacks that hear of it call
  `LatestFrame::fail`, which is final: Windows' `on_closed` (`AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND`)
  and an error from its frame handler (its own code), which ends the `windows-capture` thread; on
  macOS the stream delegate's stop (`AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE`, ScreenCaptureKit's own
  words in the log). `latest` then returns the error, and `wait_newer` reports no frame but still
  waits its time out, so the loop keeps its pace; the worker reads the failed source twice a second
  (`FAILED_CAPTURE_INTERVAL`) to keep the error recent, and the outputs go on with the last frame.
  Nothing restarts the capture by itself: a settings refresh, a retune and an output choice all keep
  the dead worker. The user's own repeat does — the running mode chosen again on any surface, the
  captured display picked again, or Hue's Start again and Reconnect — as it does for a worker that stopped on a panic
  (`ApplyRequest::restart_dead_worker`, `LightingWorkerRuntime::dead`). The main window sends that
  press only while the pushed health says the lights stalled; a press on a mode that runs is no
  choice. A healthy capture pays a few atomic loads: no lock, allocation or log.
  Whether Windows raises `Closed` for an unplugged monitor is unverified on hardware, and so is the
  macOS stop.
- **Analysis** (`AmbilightFramePipeline::analyze`) runs per new frame: strip sampling, the scene
  stage, live saturation, the smoothing targets for the strip and Hue.
- **Output steps** (`advance`) run whenever an output is due — a strip at its send interval, Hue's
  target every 25 ms, the preview's twin every 16 ms while it is open — and
  right after each new frame: the smoothers move by the time that passed, and each output that is
  due takes its share (the Hue sender eases on its own tick — `hue.md`). A still screen therefore keeps the strip refreshed (WLED drops out of realtime mode
  without packets) without re-analysing anything.
- **A change to what the analysis reads re-analyses the frame on hand** — saturation, the smoothing
  ceiling, border detection, a room-map move, a Hue stream swapped under the worker. A still screen
  brings no new frame, so without this a slider dragged over a paused film would do nothing; the old
  loop only hid that by re-processing the same frame forever.
- **Telemetry counts unique frames.** `capture_fps` is analysed frames per second, `send_fps` strip
  sends (or, with Hue alone, frames handed to Hue). A replaced frame that never reached an output is
  what queue health counts as an overwrite.

**Every output has its own beat, counted from when it was due.** `SendBeat` (`runtime_quality.rs`)
moves its next turn on by one interval from the last one, whenever the wake came, and the loop sleeps
until the earliest turn. It used to walk a fixed grid and then ask each gate whether a whole interval
had passed since the last *send*: any wake less late than the one before it — half of them — failed
that by microseconds and waited for the next grid point. WLED got about 42 frames a second instead of
62, a still 164-LED strip 14 instead of 22, Hue 25 targets instead of 40, the twin 40 frames instead
of 62. A tolerance in the gate would only move that edge. A turn taken late brings the next one closer,
never closer than 8 ms for WLED (`RuntimeQualityConfig::closest_ms`), and a long stall is followed by
one turn, not by all it missed.

A serial strip's interval is the writer's own pace rounded up to a millisecond
(`SerialSendBudget::pace_ms`, from the writer's `link_pacing`), not the bare wire time: sent a hair
faster than the writer writes, every packet waits longer for it than the last, up to a whole interval,
and then one is replaced unsent. The writer alone keeps the promise that no packet starts before the
wire is free, so a turn may come up to 3 ms closer after a late wake and wait those out in its slot.
A frame drawn by the app (an effect, a test pattern) is drawn when a strip is due, so it leaves in the
step that made it.

**A strip is sent on its beat whether or not a frame is about to come.** A repeat of the smoothed colours
holds a serial wire for a whole interval, so holding it back for the next frame looks like a gain: that
frame then finds the wire free within a millisecond. It was built and taken out again. For every frame
gap between one interval and nearly two it cut the strip to one packet a frame (164 LEDs at 80 ms: 12.5
a second where the link carries 22), and it bought no speed: the packet that leaves with a new frame
carries almost nothing of it, because the smoothers move to the moment the frame arrived before they
take its colours, so the frame first shows in the packet after. Measured on the test clock, from the
frame that brings a cut to a strip that shows it, on Moderate and 164 LEDs, half and nine tenths of a
cut took 164 and 244 ms at an 80 ms gap with the hold and 126 and 248 without, and 119 and 244 against
124 and 249 at 50 ms. The time a frame waits for the wire is not what a user sees; `cut_lag_report` is
the number to judge a change of timing by.

**Smoothing is time-based.** `lighting_mode/smoothing.rs`. A step closes `1 − exp(−dt/τ)` of the
gap to the target, `dt` being the time since the previous step, so a preset gives the same answer
at 20, 25 or 60 output steps a second and whatever sinks are on — the per-iteration EWMA it
replaces moved a strip-on session several times faster than a Hue-only one. The pipeline advances
the smoothers to the moment a new frame is analysed *before* switching targets, so what the lights
show at any instant depends on when frames arrived and not on when output steps happened to run.
`LightingSmoothingPreset` (`src/shared/contracts/lighting.ts`) still maps three names to three
alpha values, and the scene-adaptive stage below still picks each frame's alpha under that ceiling.
The alpha is read as the coefficient of the per-frame filter on the reference cadence, the ~25 Hz
Hue-only loop the presets and the scene stage were tuned on (`SMOOTHING_REFERENCE_INTERVAL`,
40 ms), and turned into `τ = 40 ms · (1 − a)/a`: that per-frame filter trails a steady ramp by
exactly that, so each preset keeps its lag — Subtle 227 ms, Moderate 74 ms, Intense 27 ms, and the
scene stage's floor on Moderate (a = 0.105) 341 ms. It is the mean delay that is kept, not the
shape: the old filter jumped by `a` the moment a frame came in, the new one starts from that moment
and glides. Smoothing state is `f32`; the `u8` state before it rounded every step and at the
floor parked a strip a few levels short of the target for good. `HueIntensityPreset` is a
deprecated alias kept so pre-v1.4 call sites compile.

**Capture rate follows the output plan.** `capture_interval_for` in `lighting_mode/pacing.rs`: 20 Hz with
Hue alone — the bridge takes 20 frames a second, so more would be read back and thrown away — and
30 Hz when a strip (serial or WLED) is in the plan, never faster than a serial strip's link takes a
frame. A push source that brings frames faster than it was asked to (Windows before 11 24H2, which
paces none) is read once per interval (`WorkerLoop::capture_beat`): the slot keeps the newest until its
turn, so nothing is analysed for no one and the last frame before a still screen is never the one
passed over. A frame may wait up to an interval for that, which on the test clock made a cut show 10
to 17 ms later on Moderate than analysing every frame. With several strips one capture feeds them all, so it runs at the fastest strip's pace (a
WLED strip counts as 30 Hz) and a slower serial strip skips frames at its own send gate rather than
holding the others to its wire — `two_strips_keep_their_own_send_gates_for_ten_minutes` pins it. The link budget the telemetry reports is the slowest strip's,
and a strip beside the mode's that cannot start is left out rather than failing the run. The capture
interval is chosen before the strips open, from every strip asked for, so a fast strip that then
fails to start leaves the capture at its pace until the run is replanned — a few wasted frames, never
a slower one. 30 rather than 60: with the strip smoothed between frames on every output step, the next
frame is new information arriving ~8 ms sooner on average, at 1.5 times the capture cost on
Windows, where every frame is a full-resolution GPU readback. ScreenCaptureKit and WGC are asked
for the rate; X11 is polled at it. The scene stage's per-frame rates (the change envelope's
release, the ambience memory, the σ envelope) are rescaled to the real gap between analysed
frames, so they mean the same at 20 and 30 Hz. The histogram change signal is not: it compares
consecutive frames, so a slow pan reads slightly smaller at 30 Hz. A cut reads the same.

**One colour pipeline.** `EncoderPlan` in `led_output/correction.rs` holds every per-pixel
correction — device-calibration saturation, Kelvin multipliers (computed once, never per pixel),
per-channel gamma LUTs, colour order — built once per sink or worker. The serial encoders, `CorrectedWledSink`,
the Hue channels and the twin overlay all go through it; `apply_color_correction_rgb` is a one-off
wrapper for Solid colours. Saturation has one implementation (`apply_saturation_to_pixel`) and
host-side brightness one (`scale_brightness`, for Adalight, WLED and the twin). The order is the
same for every sink: sample → scene stage → live saturation → time-based smoothing (gamma-encoded)
→ `EncoderPlan` → wire. Hue used to smooth *after* the gamma stage while the strip smoothed
before it, and never saw the live saturation slider. Hue takes `correct_precise`, the same stages
without rounding, because its wire is 16-bit: after a 2.2 gamma an 8-bit value has only a handful
of levels in a dark scene, and a slow fade walked up them in visible steps. For the strip every
byte is what it was (`strip_bytes_match_the_pipeline_before_item_27` pins it).

### Scene-adaptive stage

`src-tauri/src/commands/ambilight_scene.rs`. One sink-agnostic step between the region samplers and
the per-sink smoothers, driven by the maintainer's side-by-side against Hue Sync: sampling every
light on its own reads as many independent samples rather than one lit room, while a fixed
smoothing constant is either too sluggish on a cut or too jittery on a still shot. Every reference
implementation we read (Hyperion.ng, Prismatik, Luciferin) has exactly two positions — every light
independent, or every light identical — and the middle ground had to be built. The stage does four
things, in this order, per frame:

1. **One subsampled pass over the frame** (stride 8, inside the black-border insets) yields the
   frame mean and a 64-bin colour histogram. The histogram's L1 distance to the previous frame's is
   the *change* signal — the classical shot-boundary measure, chosen because the edge-based
   alternatives cost far more for no better hit rate.
2. **Coherence** is an edge-preserving (bilateral) filter over the *chain of lights* — neighbours by
   strip order for a USB strip, by position for a Hue set. Two lights blend in proportion to how
   close they are *and* how similar their colours are, so a uniform sky wraps around a corner but a
   sky-over-grass boundary stays a step. "Similar" is measured in Y and CIE u′v′ — the unit CIE
   specifies for light-source chromaticity difference; ΔE00 needs a white reference and RGB
   distance changes meaning with hue — and the scale of "similar" is set **per frame** from the
   median difference between adjacent lights: only what is unusual *in this frame* survives as an
   edge. Chroma is related over a wider neighbourhood than luminance, because chromatic contrast
   sensitivity is low-pass and luminance sensitivity is not — smoothing hue across neighbours is
   nearly free perceptually, smoothing brightness the same way flattens visible structure.
3. **Ambience blend.** The stage keeps a slow memory of the room's ambience colour and mixes a
   little of it into every light. How much depends on two things: *what the frame is* (a flat frame
   leans more, since nothing is lost; a structured one keeps its region colours) and *where the
   light is* — `screen_affinity`, `1.0` for a strip LED on the screen edge and lower for a Hue
   channel placed away from the TV wall. A bulb behind the viewer therefore shows mostly the room's
   colour with a hint of its side of the screen, instead of a hard sample of the bottom of the
   frame; that is the "defensible colour for a light with no screen region" the product bar asks
   for. Without a TV anchor, affinity for Hue comes from the bridge's own `y`; with one, the room map
   supplies a metre-based value through the same per-light `f32` (`room-map.md`).

   The ambience colour is the frame's chroma-weighted mean held at the plain mean's luminance: in
   the same stride-8 pass each sample counts `1 + 2·(max − min)/255`, the weighted mean gives the
   hue, and it is rescaled to the plain mean's Y, capped so no channel leaves the gamut. A plain mean
   went grey wherever neutral areas diluted the frame's colour — a fifth of the screen in red over
   grey averaged to a pale pink — and that colour is most of what a light far from the screen shows.
   Keeping the plain luminance stops one saturated element from setting the room's brightness, and a
   uniform frame comes out as its plain mean exactly. It is one continuous method for every frame and
   every light, never a choice between methods; hue cancellation (teal and orange, red and blue) is
   not something any weighted mean undoes, and is not attempted. The extra work is a max/min and
   three multiply-adds per sample inside the pass that already computes the plain mean.
4. **Alpha as a continuous function of change.** The change signal is run through an envelope with
   instant attack and slow release; alpha is interpolated between a floor (30 % of the preset) and
   the preset ceiling by that envelope. A hard cut lifts every sink to the ceiling for a few frames
   and the lights follow decisively; a still or slowly drifting scene sits at the floor and steers
   gently. There is deliberately **no cut detector and no state reset** — nothing is declared, the
   filter simply moves as fast as the content did, so a pan or an explosion raises alpha for a
   moment without ever producing a discontinuity. The strip's and Hue's smoothers read the same
   alpha.

Cost, measured with the `#[ignore]`d `cost_on_a_full_frame` test on a 640×360 frame and 200 LEDs:
about 22 µs per frame in release, ~160 µs in debug — three orders of magnitude under the frame
budget. Every threshold in the module is a tuning constant expressed in u′v′ / Y, not a derived
one; no published number exists for how far apart two adjacent lights may be before a wall stops
reading as one surface, and the module header says so.

Two things stay outside the stage: **synthetic test frames** bypass it (a test pattern must reach
the strip exactly as painted), and **`LUMASYNC_AMBILIGHT_LEGACY=1`** in the environment at worker
start bypasses it for a live session — a development A/B switch for bisecting a report, not a
setting, and it is read once when the worker starts.

### Measuring the frame budget

Everything the worker computes after capture is one type, `AmbilightFramePipeline` in
`src-tauri/src/commands/lighting_mode/frame_pipeline.rs`: per frame the black-border cache, strip
sampling, the scene stage and the smoothing targets; per output step the smoothers and Hue's colour
pipeline. Smoothing time is an argument; the pipeline reads no clock. The worker keeps only the I/O and the
timing around it — capture, waking, the sends, telemetry, the twin feed. That split is what lets the real
code be measured with no display and no hardware, from `lighting_mode/frame_pipeline_tests.rs`.

**Timing, locally.** An `#[ignore]`d report runs the pipeline plus the serial encoder over synthetic
640×360 and 640×400 frames — what ScreenCaptureKit hands the worker after its GPU downscale — for
164 LEDs and for 300, each with two room-aware Hue channels, and prints median / p95 / mean per
stage:

```bash
cd src-tauri
cargo test --release --lib frame_budget_report -- --ignored --nocapture
```

Quote release numbers: the whole step was ~40 µs (164 LEDs) and ~74 µs (300 LEDs) when this
landed, under 0.5 % of a 60 Hz frame. When analysis and output steps were split (review items 17
and 27) an interleaved A/B against the previous build on one machine put the new frame step at
23.9–26.1 µs median (164 LEDs) and 42.2–49.6 µs (300) against 24.0–28.0 and 42.1–52.5 µs for the
old whole step — the same within noise — with an output step between frames at 1.1 and 2.0 µs.
What changed is how often the full step runs: once per captured frame (20 or 30 a second), where
the old loop ran it on every pass, ~120 passes a second next to a WLED strip. Next to WLED that is
roughly 0.8 ms of work a second where it was ~2.9. Debug runs about 16× slower overall and up to 50× on the
encoders, so it only compares two builds of the same profile. A release build (test or
`tauri build`) failing with `can't find crate for ctor_proc_macro` on macOS 27 is an old toolchain:
rustc 1.94 strips proc-macro dylibs in a way macOS 27's dyld rejects ("mis-aligned LINKEDIT string
pool"), and 1.98.1 no longer does. `rust-toolchain.toml` pins a newer one (1.100.1), so something is
overriding the pin: `rustup show active-toolchain` names it.
`CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=none` also works around it.
It is a plain test, not `criterion`: the
pipeline's types are crate-private, which a `benches/` target cannot reach without a public facade
over the hot path, and criterion adds 16–19 crates to the lockfile for a report CI never runs.

**When things are sent is tested on a clock the test owns.** The worker loop reads time and waits
through one seam, `WorkerTime`, so `lighting_mode/send_timing_tests.rs` runs the real
`start_ambilight_worker` for a minute of its own time in about a second: a script says when the
screen brings frames and how late each wake is, and the test counts the sends of every output and how
old a frame is when it leaves. Rules tested alone, on a clock whose every wake is on time, say nothing
about a loop: a test of the send gate passed while the loop around it lost a third of its sends. A new
wait or clock read in the loop goes through the seam, or the runs stop being repeatable. Three ignored
reports print tables: `cut_lag_report`, how long a cut takes to show on a strip under each preset,
`send_timing_report` over strip lengths and pictures, both on the test's clock, and
`real_clock_send_report` on the machine's own, with a socket that counts what a WLED device would get
and the real serial writer.

**The CI guard counts instead of timing**, because wall-clock time on a shared runner is noise.
`steady_frame_allocations_and_lut_builds_stay_within_budget` runs in the ordinary `cargo test`. The
test binary installs a counting global allocator — it counts only on a thread that asks — and for
every steady-state frame through the pipeline and `SerialSink::send_frame`, over the production
serial writer with a counting port behind it, asserts:

- **at most two heap allocations** per new frame — the sampled strip and the encoded packet — and
  **one** (the packet) per output step between frames, and no more bytes than those need. The
  smoothed strip is read in place; it used to be a third allocation, queued for the sink. A copy of
  the frame, a rebuilt Hue sample table, a `collect()` on the Hue path or a cloned port name each
  fails it. Handing the packet to the writer is a copy into a buffer it gives back, not an
  allocation.
- **none on the writer thread.** The port counts from inside `write`, on the writer thread, what
  that thread allocated since its previous write.
- **no gamma or sRGB LUT tabulation.** Both tables live on the stack, so the allocator cannot see a
  rebuild; the thread-local build counters in `led_output/correction.rs` and `ambilight_scene.rs`
  can.

`CorrectedWledSink` has its own pin, `WLED_ALLOCS_PER_FRAME` (none: its buffers are reused), over a
loopback socket nothing reads.

A change that genuinely needs another per-frame allocation raises `ALLOCS_PER_FRAME` in the same
PR and says why. The worker's check of the Hue output slot (`hue.md`, "The worker follows the live
stream") is one relaxed atomic load per frame; it locks and clones only on the frame after a Hue
start, reconnect, restart or stop. Outside the guard: the Hue send's `to_vec()` (the sender thread takes an owned
`Vec`), the twin feed (`the_twin_frame_is_built_and_sent_only_while_a_twin_is_subscribed`; its LED and lamp buffers are reused, but the channel takes an owned body), and
capture itself.

**Equivalence.** `worker_output_matches_reference_*` drives the real threaded worker, and
`extracted_step_matches_reference_*` the pipeline directly, against a reference copy of the glue
written out inline — frame for frame, all four wire layouts, with settings, colour-order and
room-map changes landing on fixed frames, one reference interval apart. The threaded run gets a
scripted smoothing clock (`WorkerPacing::clock`) that moves one interval per frame served, so its
smoothing is reproducible whenever its output steps land; the repeats those steps send between
frames are collapsed before comparing. Both sides call the same stage functions, so tuning the
scene stage or an encoder leaves it green; changing the glue — what runs in which order, which
setting is read where — means updating the reference in the same PR, on purpose. The reference was
last changed for review items 17 and 27. `outputs_are_the_same_whatever_the_output_rate` holds the
pipeline to one answer at 20, 25 and 60 output steps a second.

## Gotchas

- **`AMBILIGHT_CAPTURE_PERMISSION_DENIED` means the macOS Screen Recording permission is missing**, not that capture is broken. It needs a user trip to System Settings, and the app cannot grant it. It is now only produced after a real preflight; a ScreenCaptureKit failure *with* permission granted is `AMBILIGHT_CAPTURE_SHAREABLE_CONTENT_FAILED` instead, usually a wedged `replayd`.
- **`list_displays` needs no permission, so a denied user still sees a full display picker.** It reads Tauri's `available_monitors()`, not ScreenCaptureKit. The picker being populated proves nothing about whether capture will produce frames.
- **Worker lifecycle is traceable in the log and should be read before guessing.** `[apply_mode_change]` for mode activation, `[ambilight-worker]` for the capture worker, `[stop-worker]` and `[stop_previous]` for teardown.
- **A frontend payload arriving without an LED count falls back to the persisted value.** The line `led_calibration fallback engaged — payload_total_leds=0` means the frontend sent nothing usable and the backend read `shell-state.json` instead. The fallback is deliberate — an invalid external input gets an explicit fallback, never a silent default — but it firing on every startup would mean something upstream is wrong.
- **Windows' capture-control `Drop` detaches its stop onto its own thread.** `CaptureControl::stop()` both signals and joins the WGC message-loop thread, an indeterminate wait. That `Drop` runs on the thread executing the mode command during a mode switch, so calling `stop()` inline would freeze the caller — and with it every mode command queued behind it — falsifying the non-blocking contract the macOS sibling (`MacOSLiveFrameSource`) already honours. No grace-period sleep is needed the way macOS needs 150 ms: that sleep guards a DispatchQueue ref-count race specific to `SCStream`, which `windows-capture` has no equivalent of.
- **Windows asks to capture without its yellow frame; whether it gets that is the OS's call.** WGC's default draws a frame round the captured display for the whole session, so with Ambilight on the screen sat inside a yellow-orange line. The session asks for `DrawBorderSettings::WithoutBorder`, gated on `is_border_settings_supported()` the same way as the cursor setting below; where it is absent or refused, the capture starts with the frame (next entry; `[ambilight-capture/windows] this build cannot drop the capture frame` or `Windows refused to drop the capture frame` in the log). Where the property exists, Microsoft documents that setting it to `false` takes `GraphicsCaptureAccess.RequestAccessAsync(GraphicsCaptureAccessKind.Borderless)` first, and `windows-capture` 2.0.1 never requests it. Without that access the set succeeds and is ignored, so no error surfaces and the frame stays: whether it is gone on a given build is checked by eye, not read from the log. Requesting the access ourselves is the next step if a build keeps the frame.
- **A setting this Windows refuses is left out; it does not end the start.** `GraphicsCaptureSession.MinUpdateInterval`, which paces the capture, arrived with Windows 11 24H2 (build 26100), and `windows-capture` answers a paced start on anything older with `MinimumUpdateIntervalUnsupported` instead of leaving the pace out, so asking for it unconditionally stopped Ambilight from starting there at all. `start_in_order` (`ambilight_capture/start_order.rs`) tries, in this order and leaving out what the system says it lacks: no frame and paced, framed and paced, no frame and unpaced, framed and unpaced. A refusal that names its setting drops that setting; one that does not (`WindowsError`, which the border, the pace, the session and the frame pool all share) moves on to the next line. A refused display and a lost graphics device (`DXGI_ERROR_DEVICE_*`) end the start at once, because no setting changes them. A refusal that names nothing is remembered once other settings have worked (`Settled`), and the next start goes straight to those: `windows-capture` 2.0.1 returns from such a refusal without closing the frame pool its own handler keeps alive, and with the refusal forced in a copy of the crate each one left about 18 MB of graphics memory, 13 MB of process memory and 87 handles behind at 1080p. A start that never worked, a lost device among them, is not remembered. The memory ends with the app or when the user comes back from sleep, a lock or a dark display (`away.rs`), so one hiccup does not keep the frame on for days. Every refusal is logged with its settings and Windows' own error, and the line that says what the capture does without tells a setting this build lacks ("cannot") from one Windows refused ("refused to"). Unpaced, Windows delivers at the screen's rate and each frame is a full readback; dropping frames in the handler is no way out, because the last one before a still screen could be the one dropped. The order is tested, the start itself is not: Windows 10 22H2 and Windows 11 23H2 are unverified.
- **The Windows frame includes the cursor; the macOS frame does not.** ScreenCaptureKit is configured with `with_shows_cursor(false)`. WGC gets `CursorCaptureSettings::Default`, which leaves the session's cursor capture at the system default, and that default is on, so a pointer parked at a screen edge can land in an edge LED's sample. `WithoutCursor` is not a drop-in fix: where `GraphicsCaptureSession.IsCursorCaptureEnabled` is absent (older Windows 10 builds), `windows-capture` refuses to start the session with `CursorConfigUnsupported`, so the setting has to be gated on `is_cursor_settings_supported()`.
- **A capture failure *after* a successful start can only travel through telemetry.** The command already returned `AMBILIGHT_MODE_STARTED`, so no status code is left to carry it. `RuntimeTelemetrySnapshot.last_capture_error_code` holds the reason, sticky for the worker's lifetime, and `last_capture_error_at_secs` is what separates "failing now" from "failed once and recovered" — read them together or a display unplugged an hour ago looks identical to one unplugged a second ago. A push source reaches that branch only through its failed slot (above); a pull source by returning the error. The failure branch of the worker loop carries its own `flush_if_due` for exactly this reason: the success branch owns the only other flush, so without it a sustained outage would freeze telemetry at the last good frame.
- **The UI learns about a stall by push, not by polling telemetry.** `get_runtime_telemetry` is only polled while Settings → Appearance "Show stats for nerds" is on, and it is off by default, so the stall notice (and the Lights page's serial link-budget note) cannot ride that poll. Each flush instead derives a `RuntimeHealth` — the failure reason while it is younger than `CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`, plus the link budget — and `RuntimeTelemetryWindow` emits `telemetry://health-changed` to the main window only when it differs from what that worker last sent: once at the worker's first flush (which also overwrites whatever the previous worker left), once when a stall starts, once when it clears. A worker that ends having reported something sends the empty value from its `Drop`. The emitter is a process-wide sink registered in `lib.rs` setup, because the worker is handed only the snapshot `Arc`; a worker started before registration publishes nothing. The frontend attaches one listener per window for the app's lifetime and seeds it with a single `get_runtime_telemetry` read, which covers a WebView reload in the middle of a stall — the worker will not repeat itself until something changes. Cost: nothing per frame; one comparison per one-second flush, and an event only on a change.
- **Collection stays on with the setting off, because it costs nothing worth gating.** Per frame the worker adds two or three `u32` increments, one `f32` store into a struct it owns and one `Instant::now()` for the flush check — no lock, no allocation; once a second it locks an uncontended mutex to publish, cloning a string only while capture is failing, and appends one 16-byte sample to the capture-rate history — a `VecDeque` allocated once at 300 entries, so the push never allocates. A standalone `rustc -O` replica of that bookkeeping measured about 20 ns per frame on an Apple-silicon Mac, 15 ns of it the clock read: roughly 1 µs per second at 60 fps, against a 50 ms frame interval. Hue adds one relaxed atomic increment per packet. None of it is worth a flag, and the stall push above depends on the same window. What the setting removes is the reading side: the 1 Hz `get_runtime_telemetry` IPC, its JSON round trip, and the Hue runtime lock plus `format!` it takes per call, and the readout's `get_runtime_telemetry_history`. The readout reads both every 2 s while it is open even with the lights off, because the history outlives the worker and the gap up to now is part of what it shows.
- **The capture-rate history is kept in Rust so it is there when the readout opens.** Five minutes of one-per-flush samples (`epochMs`, `fps`, `targetFps`) live in the app-lifetime telemetry store, not the worker, so they span mode changes; a stopped worker adds nothing and the readout draws that as a gap, never as zero. A synthetic test pattern records none — it captures nothing. `targetFps` is the rate capture was *asked* for (`capture_interval_for`: 20 for Hue alone, about 30 with a strip), a ceiling rather than a goal: capture counts distinct frames, so a still screen reads well under it with nothing wrong. Judging the rate against it — the status bar's fixed 45/25 thresholds do not, and a Hue-only session can never read above "low" — still has to allow for that. The timestamps are wall clock, for display; `Instant` does not advance while a Mac sleeps, so an age-based scheme would join samples from either side of a sleep into one line.
- **The fast-path guard is a list of everything read at worker construction, and adding a field to `LightingModeConfig` means adding it there too.** `apply_mode_change` retunes a running ambilight worker in place — cheap, and the only way a brightness drag is not a worker restart per commit. It can only do that for values the worker reads *live*, from `AmbilightLiveSettings` atomics. `led_calibration`, `color_correction`, `firmware_profile`, `chip_type`, `kind`, `targets` and `display_id` are read once, when the worker, encoder and sink are built, so each has to break fast-path equality or the change is silently swallowed: the command returns `AMBILIGHT_MODE_UPDATED`, the UI shows the new setting, and the strip keeps being driven the old way. `chip_type` shipped missing from that list, so selecting SK6812 RGBW left the encoder emitting three bytes per pixel. A frontend-side `force` flag does not help — it only bypasses the frontend's own signature dedupe so the invoke happens at all. `color_order` stays off it as one of those atomics; the one non-atomic field deliberately *not* on the list is `room_geometry`: the worker re-reads it live from the `RoomGeometryLive` cell (one relaxed atomic load per frame, a lock and table rebuild only when its generation moves), and the fast path writes that cell instead — putting it on the list would restart the worker, and the Hue stream with it, on every room-map drag commit. A new field is either on the list or read live through a cell like this one; there is no third option. The list is `worker_identity` in `transition.rs`, which destructures the config with no `..`, so a new field does not compile until it is placed (`ambilight`, `effect`, `room_geometry`, `color_order` and `solid` are not identity).
- **A running test pattern retunes in place; only its geometry forces a rebuild.** `SyntheticFrameSource` re-reads its pattern and speed from a shared `TestPatternLive` cell every frame, the same way `pattern_phase` already survives a rebuild — so `apply_mode_change` treats a test-to-test change as a fast-path update and writes the cell instead of tearing the worker down. Everything else the source bakes in at construction — the frame size (from `display_aspect`) and the LED sequence — still restarts it, and so does live→test or test→live, because the frame source itself has to change. Before this, every commit of a colour drag was one full worker teardown, which is the only reason the frontend throttle existed; lowering that throttle without the cell would have multiplied rebuilds rather than smoothing anything.
- **Opening the preview hides the main shell, and only the session that hid it brings it back.** The preview owns the screen while it runs, so `open_preview` hides `main` — but the session records whether it actually hid anything, because the tray opens the preview with the shell already away and closing it must not conjure a window the user never had. Every way out (`close_preview`, the popup or twin going away, the tray's rescue) runs `end_session`, which takes the session out under its lock before touching a window, so a second ending finds nothing and cannot raise a window the user had since put away. Note that hiding `main` fires `visibilitychange`, which parks the Hue health monitor and pauses telemetry until it is shown again — harmless during a preview, and worth knowing before reading a gap in the logs as a fault.
- **The worker join happens under the runtime lock on purpose, and moving it out would trade a stall for a crash.** `stop_previous` calls `LightingWorkerRuntime::stop` while the caller still holds `LightingRuntimeState::runtime`, so a ~100–300 ms join delays anything else wanting that lock. That reads like an oversight and is not one. `stop()` takes `self` **by value**, and the ordering is the point: signal `cancel`, join the worker thread so it drops its `Arc` clone, and only then let `self` drop — which releases the last `_frame_source` reference **on the command thread** (a blocking-pool thread since the mode commands went async — see the next entry — and the shutdown's lighting thread on quit; never the worker). That is what keeps `SCStream::stop_capture` off the worker thread, and off it is the difference between a clean teardown and a macOS crash on rapid mode switches. Releasing the lock between stop and start would also let a new `SCStream` be created while the old one is still tearing down — the exact rapid stop/recreate cycle `AmbilightLiveSettings` exists to avoid. The contention is small in practice: besides the mode-change paths themselves (the lighting transaction, the test-pattern start and stop), the other holders are brief reads — the preview feed's `twin_view`, the scene and test-pattern guards (`scene_active`, `test_pattern_active`), the strip-loss checks (`drives_serial`, `drives_wled`) and a committed transaction's `accepting_for_running` — and runtime telemetry polls a different lock entirely. The retired `get_lighting_mode_status` used to be a holder too; as a sync command it ran on the main thread and froze the window for as long as a join held the lock, so status reads (`get_lighting_runtime`) take the published runtime snapshot instead ([`lighting-transaction.md`](lighting-transaction.md)). **Do not "fix" this without first moving the frame-source drop somewhere provably safe.**
- **The mode commands are async and take turns, in arrival order.** The bare `set_lighting_mode` and `stop_lighting` (since retired for the lighting transaction, which takes the same turn) and the test-pattern start/stop used to be sync commands, which Tauri runs on the main thread: a worker join, capture setup, the up-to-1 s first-frame wait and the ~2 s bootloader settle froze the whole UI for up to ~3 s. They now run their body on the blocking pool through `run_mode_transition`. The main thread had also been serialising them for free, and their callers relied on that — quick adjustments were fire-and-forget at 20 Hz, so several commits queued behind one slow transition (drags now go to `retune_lighting`, which waits for no transition; `lighting-transaction.md`). The runtime lock alone does not replace it: the payload hydration, the connection snapshot and the preview broadcast all sit outside it, and a std mutex wakes waiters in any order, so the last drag value could land first and the strip settle on a stale one. Hence a second lock, `LightingRuntimeState::transitions`, a `tokio::sync::Mutex` held across the whole blocking body: it is fair (granted in the order `lock()` was called) and may be held across the `.await` on `spawn_blocking`, which a std guard must never be. The shutdown path calls `stop_lighting_blocking` *outside* it — quit must not wait out a queue of mode changes — and the runtime lock still orders it against the one transition in flight. It sets `LightingRuntimeState::closing` first, and `apply_mode_change` refuses any start under the runtime lock once it is set (`LIGHTING_MODE_SHUTTING_DOWN`), so a transition that reaches the lock after the quit's stop cannot bring a worker back up behind it. Nothing in capture setup needs the main thread: `CGRequestScreenCaptureAccess`, `SCShareableContent` and the stream start already run off it in the CI capture probe (`smoke_bench.rs`), the `SCStream` stop is detached onto its own thread, and `list_displays` from the test-pattern start reaches Tauri's monitor API, which dispatches to the main thread and waits, as any window getter off it does. `ipc_tests/lighting_commands.rs` holds the turn from a test and proves a queued apply neither runs nor applies a mode until it is released, that five commits and a stop apply in the order sent, and that the shutdown stop does not queue.
- **The per-frame budget is shared with whatever else runs per frame.** Anything added to this path competes with capture, colour work, and the send itself. Measure against the existing runtime telemetry before shipping, not after.

# Screen capture and the frame pipeline

From a captured frame to bytes on a wire. This is the only hot path in the application: everything
here runs per frame, and a regression in it is a defect rather than a tuning matter.

Implementation in `src-tauri/src/commands/ambilight_capture.rs` and `lighting_mode/`, each with its files
listed in its header (`lighting_mode.rs` is a façade); the worker is `lighting_mode/worker.rs`:
`start_ambilight_worker` opens the strips and sends the warm-up frame on the caller's thread, and
`WorkerLoop` is the thread, one method per step of its loop.

## Where each part is written down

Code comments that name this file mean one of these headings; it is here or on the page given.

| Page | Headings |
|---|---|
| [`capture-source.md`](capture-source.md) — which display, starting, losing it | Capture is per-platform and native · Frames are downscaled before analysis · `macos-private-api` · The preview keeps its own windows out of the capture · The macOS screen-recording permission · The display list · The chosen display is a monitor, not a name · A missing display · Displays are looked at when the system says they changed · One source per worker · A capture comes back by itself · A display in HDR is captured in floating point · A black picture is said, once · A push source that dies · Windows' capture-control `Drop` · The yellow frame · A setting this Windows refuses is left out · The pointer · Capture failures, the stall notice and the capture-rate history in telemetry |
| [`picture-quality.md`](picture-quality.md) — pixels to colours | One frame, a stage per light · Every sampler crops the same black borders · A display in HDR reads as the same desktop without it · What a light samples is a mean of light · Text is not light · Strip geometry is one answer · Smoothing is time-based · A strip is given its light ahead by one packet · A screen that shows its picture late · One colour pipeline (tint, dark areas) · One rounding, at the end · Effects (drawn at each light; "A few lamps are never all dark") · Test patterns are synthetic frames · Scene-adaptive stage · Judging the picture |
| [`output-timing.md`](output-timing.md) — when each output is sent to | Each captured frame is analysed once · Every output has its own beat · A new picture goes to WLED ahead of the beat · When and what are two files · What the worker reads wakes it · A still screen is sent twice a second · A strip is sent on its beat · Capture rate follows the output plan · Windows makes the picture small on the graphics card · A small pixel is the light of four · The latency scene · The threads that send run ahead of a busy processor |
| This page | One capture worker drives every configured output · Measuring the frame budget · starting, retuning and stopping the worker |

## Decisions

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
(deferred). The worker-count assertions stay valid under this shape, and the `frame_source`
drop order (`lighting_mode/runtime.rs`) — the last reference to a capture source is dropped on the
command thread, never the worker, or a rapid mode switch crashes macOS — must hold for every source.

### Measuring the frame budget

Everything the worker computes after capture is one type, `AmbilightFramePipeline` in
`src-tauri/src/commands/lighting_mode/frame_pipeline.rs`: per frame the black-border cache,
sampling, the scene stage and the smoothing targets; per output step the smoothers and Hue's colour
pipeline. A strip's colours are corrected and rounded in its sink (`OutputStage`). Smoothing time is an argument; the pipeline reads no clock. The worker keeps only the I/O and the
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

Quote release numbers. On a Ryzen 5 5600 the frame step takes 59 µs in the median for 164 LEDs and 87 for
300, under 0.6 % of a 60 Hz frame, and an output step between frames 4.0 and 7.5; with saturation at 1.5 in
both places the output step is 5.2 and 9.6. The frame step runs once per captured frame, 20 or 30 a second.
Looking for letters is a part of it, and a picture that is all coarse grain is its worst case: 76 and 91 µs
for the strip's samples instead of 27 and 33. Those are from before the guard weighed how wide a letter is;
the two builds in turn on the same, busier machine put that at 3 to 9 % of the frame step (82 to 87 µs and
112 to 121), and at half as much again for the grain (77 to 123 and 94 to 147). What stands alone is measured only where
something may: the samples of a strip and a lamp went from 122 to 167 µs with two lines of subtitles, from 71
to 80 with one ball low in the picture, and from 178 to 440 with balls all over it. Lamps that judge
their side and strips that read deeper in read the whole picture as well as its edges, and look for letters in
two fifths of it instead of a quarter: the two builds in turn, the best of six runs, put the frame step at 70 and
101 µs for 164 LEDs and two lamps, 102 and 141 for 300, and 231 and 321 with ten lights, some 40 % more. Of the
sampling alone it is twice as much (31 and 65 µs), and 55 instead of 29 with subtitles in the picture. Debug runs about 16× slower overall and up to 50× on the
encoders, so it only compares two builds of the same profile. A release build (test or
`tauri build`) failing with `can't find crate for ctor_proc_macro` on macOS 27 is an old toolchain:
rustc 1.94 strips proc-macro dylibs in a way macOS 27's dyld rejects ("mis-aligned LINKEDIT string
pool"), and 1.98.1 no longer does. `rust-toolchain.toml` pins a newer one (1.100.1), so something is
overriding the pin: `rustup show active-toolchain` names it.
`CARGO_PROFILE_RELEASE_BUILD_OVERRIDE_STRIP=none` also works around it.
The report ends with ten lights at once, 880 zones: four strips and six lights that have their places on
the screen. A picture takes 214 µs on the same Ryzen, 1.3 % of a 60 Hz frame, and a step between two 3.5
(the best medians of twelve runs on a machine that was also building). The four strips are 123 of it and the
walls of 128 and 64 zones 71. Those two took 352, and the picture 497, while the scene stage related each of
their zones to every other. One wall of 600 zones takes 172.
The bench (`testing-and-verification.md`) times the whole loop around the pipeline and compares two
builds; this report is the one that splits the step into its stages.
It is a plain test, not `criterion`: the
pipeline's types are crate-private, which a `benches/` target cannot reach without a public facade
over the hot path, and criterion adds 16–19 crates to the lockfile for a report CI never runs.

**When things are sent is tested on a clock the test owns.** The worker loop reads time and waits
through one seam, `WorkerTime`, so `lighting_mode/send_timing_tests.rs` runs the real
`start_ambilight_worker` for a minute of its own time in about a second: a script says when the
screen brings frames and how late each wake is, and the test counts the sends of every output and how
old a frame is when it leaves. Rules tested alone, on a clock whose every wake is on time, say nothing
about a loop: a test of the send gate passed while the loop around it lost a third of its sends. A new
wait or clock read in the loop goes through the seam, or the runs stop being repeatable. What each output
is sent, and when, is kept as files beside them ([`testing-and-verification.md`](testing-and-verification.md),
"The recording of what the lights are sent"). Three ignored
reports print tables: `cut_lag_report`, how long a cut takes to show on a strip under each preset,
`send_timing_report` over strip lengths and pictures, both on the test's clock, and
`real_clock_send_report` on the machine's own, with a socket that counts what a WLED device would get
and the real serial writer.

**The CI guard counts instead of timing**, because wall-clock time on a shared runner is noise.
`steady_frame_allocations_and_lut_builds_stay_within_budget` runs in the ordinary `cargo test`. The
test binary installs a counting global allocator — it counts only on a thread that asks — and for
every steady-state frame through the pipeline and `SerialSink::send_frame`, over the production
serial writer with a counting port behind it, asserts:

- **no heap allocation** per new frame, nor per output step between frames. The sampled strip, the
  smoothers, the output stage's bytes and the packet are buffers that are filled again. A copy of
  the frame, a rebuilt Hue sample table, a `collect()` on the Hue path or a cloned port name each
  fails it. Handing the packet to the writer is a copy into a buffer it gives back, not an
  allocation.
- **none on the writer thread.** The port counts from inside `write`, on the writer thread, what
  that thread allocated since its previous write.
- **no gamma curve tabulated.** A steady frame may not build one again; a thread-local counter in
  `led_output/correction.rs` tells. What light a code is comes from tables made once for the process.

`CorrectedWledSink` has its own pin, `WLED_ALLOCS_PER_FRAME` (none: its buffers are reused), over a
loopback socket nothing reads.

A change that genuinely needs a per-frame allocation raises `ALLOCS_PER_FRAME` in the same
PR and says why. The worker's check of the Hue output slot (`hue.md`, "The worker follows the live
stream") is one relaxed atomic load per frame; it locks and clones only on the frame after a Hue
start, reconnect, restart or stop. Outside the guard: the Hue send's `to_vec()` (the sender thread takes an owned
`Vec`), the twin feed (`the_twin_frame_is_built_and_sent_only_while_a_twin_is_subscribed`; its LED and lamp buffers are reused, but the channel takes an owned body), the 3D room's feed (the same, and none for a frame that repeats the last: `an_unchanged_room_frame_allocates_nothing`), and
capture itself.

**Equivalence.** `worker_output_matches_reference_*` drives the real threaded worker, and
`extracted_step_matches_reference_*` the pipeline directly, against a reference copy of the glue
written out inline — frame for frame, all four wire layouts, with settings, colour-order and
room-map changes landing on fixed frames, one reference interval apart. The threaded run gets a
scripted smoothing clock (`WorkerPacing::clock`) that moves one interval per frame served, so its
smoothing is reproducible whenever its output steps land; the repeats those steps send between
frames are collapsed before comparing. Which frames reach the strip depends on the machine, and the bytes
of one depend on the packet before it, since a byte is held against noise ([`picture-quality.md`](picture-quality.md),
"One rounding, at the end"): so each packet is held to the reference strip that was sent the same frames
as the real one. Compared with a strip that was sent all of them, it failed on a machine that woke 11 ms late. Both sides call the same stage functions, so tuning the
scene stage or an encoder leaves it green; changing the glue — what runs in which order, which
setting is read where — means updating the reference in the same PR, on purpose. The reference was
last changed for the single rounding at the output, smoothing in Oklab with a speed per light, no strip
smoothed faster than it is sent, and the light given ahead by one packet. `outputs_are_the_same_whatever_the_output_rate` holds the
pipeline to one answer at 20, 25 and 60 output steps a second.

## Gotchas

- **Worker lifecycle is traceable in the log and should be read before guessing.** `[apply_mode_change]` for mode activation, `[ambilight-worker]` for the capture worker, `[stop-worker]` and `[stop_previous]` for teardown.
- **`led_calibration fallback engaged — payload_total_leds=0` is the normal line, once for each mode applied.** The window does not send the layout with a mode, so Rust reads the saved one from `shell-state.json` (`maybe_hydrate_led_calibration`); only a test or a Blink brings its own. The line to look for is `led_calibration unavailable`: no saved layout was found either, and the strip is sent a frame of one LED.
- **The fast-path guard is a list of everything read at worker construction, and adding a field to `LightingModeConfig` means adding it there too.** `apply_mode_change` retunes a running ambilight worker in place — cheap, and the only way a brightness drag is not a worker restart per commit. It can only do that for values the worker reads *live*, from `AmbilightLiveSettings`. `led_calibration`, `firmware_profile`, `chip_type`, `kind`, `targets` and `display_id` are read once, when the worker, encoder and sink are built, so each has to break fast-path equality or the change is silently swallowed: the command returns `AMBILIGHT_MODE_UPDATED`, the UI shows the new setting, and the strip keeps being driven the old way. `chip_type` shipped missing from that list, so selecting SK6812 RGBW left the encoder emitting three bytes per pixel. A frontend-side `force` flag does not help — it only bypasses the frontend's own signature dedupe so the invoke happens at all. `color_order` stays off it as one of those atomics; the two non-atomic fields deliberately *not* on the list are `color_correction` (below) and `room_geometry`: the worker re-reads it live from the `RoomGeometryLive` cell (one relaxed atomic load per frame, a lock and table rebuild only when its generation moves), and the fast path writes that cell instead — putting it on the list would restart the worker, and the Hue stream with it, on every room-map drag commit. A new field is either on the list or read live through a cell like this one; there is no third option. The list is `worker_identity` in `transition.rs`, which destructures the config with no `..`, so a new field does not compile until it is placed (`ambilight`, `effect`, `room_geometry`, `color_order`, `color_correction` and `solid` are not identity).
- **The colour correction is one cell for the whole runtime, not one per worker.** `LightingRuntimeOwner::correction` (`ColorCorrectionLive`, the same `LiveCell` as the room geometry) holds what the lights show. A drag of it used to restart the worker, and the capture with it, on every change, and once more for the strips beside the first, whose records compared it too; `ActiveStrip` no longer carries it. The worker looks at the generation once per output step (`WorkerLoop::follow_correction`), builds one `EncoderPlan` when it moved and hands that to every strip, Hue and the twin between the same two steps, so no light shows a correction before another and the tables are built once however many outputs there are. The generation the worker starts from is read on the command's thread, before a retune can reach it; read on the worker's own, a change that came first would be taken for the one the strips were opened with. The cell outlives the worker because a retune takes no runtime lock and so cannot write `active_mode`: a Solid colour sent again and the twin's still frame read the cell, never that copy.
- **A running test pattern retunes in place; only its geometry forces a rebuild.** `SyntheticFrameSource` re-reads its pattern and speed from a shared `TestPatternLive` cell every frame, the same way `pattern_phase` already survives a rebuild — so `apply_mode_change` treats a test-to-test change as a fast-path update and writes the cell instead of tearing the worker down. Everything else the source bakes in at construction — the frame size (from `display_aspect`) and the LED sequence — still restarts it, and so does live→test or test→live, because the frame source itself has to change. Before this, every commit of a colour drag was one full worker teardown, which is the only reason the frontend throttle existed; lowering that throttle without the cell would have multiplied rebuilds rather than smoothing anything.
- **Opening the preview leaves the main window alone.** It used to hide it for as long as the session ran, which took the modes out of reach and fired `visibilitychange`, parking the Hue health monitor and telemetry. Every way out (`close_preview`, the bar or the twin going away, the tray) still runs `end_session`, which takes the session out under its lock before touching a window, so a second ending finds nothing. The app's own windows are kept out of the capture instead ([`capture-source.md`](capture-source.md)).
- **The worker join happens under the runtime lock on purpose, and moving it out would trade a stall for a crash.** `stop_previous` calls `LightingWorkerRuntime::stop` while the caller still holds `LightingRuntimeState::runtime`, so a ~100–300 ms join delays anything else wanting that lock. That reads like an oversight and is not one. `stop()` takes `self` **by value**, and the ordering is the point: signal `cancel`, join the worker thread so it drops its `Arc` clone, and only then let `self` drop — which releases the last `frame_source` reference **on the command thread** (a blocking-pool thread since the mode commands went async — see the next entry — and the shutdown's lighting thread on quit; never the worker). That is what keeps `SCStream::stop_capture` off the worker thread, and off it is the difference between a clean teardown and a macOS crash on rapid mode switches. Releasing the lock between stop and start would also let a new `SCStream` be created while the old one is still tearing down — the exact rapid stop/recreate cycle `AmbilightLiveSettings` exists to avoid. The contention is small in practice: besides the mode-change paths themselves (the lighting transaction, the test-pattern start and stop), the other holders are brief reads — the preview feed's `twin_view`, the scene and test-pattern guards (`scene_active`, `test_pattern_active`), the strip-loss checks (`drives_serial`, `drives_wled`) and a committed transaction's `accepting_for_running` — and runtime telemetry polls a different lock entirely. The retired `get_lighting_mode_status` used to be a holder too; as a sync command it ran on the main thread and froze the window for as long as a join held the lock, so status reads (`get_lighting_runtime`) take the published runtime snapshot instead ([`lighting-transaction.md`](lighting-transaction.md)). **Do not "fix" this without first moving the frame-source drop somewhere provably safe.**
- **The mode commands are async and take turns, in arrival order.** The bare `set_lighting_mode` and `stop_lighting` (since retired for the lighting transaction, which takes the same turn) and the test-pattern start/stop used to be sync commands, which Tauri runs on the main thread: a worker join, capture setup, the up-to-1 s first-frame wait and the ~2 s bootloader settle froze the whole UI for up to ~3 s. They now run their body on the blocking pool through `run_mode_transition`. The main thread had also been serialising them for free, and their callers relied on that — quick adjustments were fire-and-forget at 20 Hz, so several commits queued behind one slow transition (drags now go to `retune_lighting`, which waits for no transition; `lighting-transaction.md`). The runtime lock alone does not replace it: the payload hydration, the connection snapshot and the preview broadcast all sit outside it, and a std mutex wakes waiters in any order, so the last drag value could land first and the strip settle on a stale one. Hence a second lock, `LightingRuntimeState::transitions`, a `tokio::sync::Mutex` held across the whole blocking body: it is fair (granted in the order `lock()` was called) and may be held across the `.await` on `spawn_blocking`, which a std guard must never be. The shutdown path calls `stop_lighting_blocking` *outside* it — quit must not wait out a queue of mode changes — and the runtime lock still orders it against the one transition in flight. It sets `LightingRuntimeState::closing` first, and `apply_mode_change` refuses any start under the runtime lock once it is set (`LIGHTING_MODE_SHUTTING_DOWN`), so a transition that reaches the lock after the quit's stop cannot bring a worker back up behind it. Nothing in capture setup needs the main thread: `CGRequestScreenCaptureAccess`, `SCShareableContent` and the stream start already run off it in the CI capture probe (`smoke_bench.rs`), the `SCStream` stop is detached onto its own thread, and `read_displays` from the test-pattern start reaches Tauri's monitor API, which dispatches to the main thread and waits, as any window getter off it does. `ipc_tests/lighting_commands.rs` holds the turn from a test and proves a queued apply neither runs nor applies a mode until it is released, that five commits and a stop apply in the order sent, and that the shutdown stop does not queue.
- **The per-frame budget is shared with whatever else runs per frame.** Anything added to this path competes with capture, colour work, and the send itself. Measure against the existing runtime telemetry before shipping, not after.

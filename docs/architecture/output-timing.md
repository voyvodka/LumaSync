# Output timing

When an output is sent to: the capture rate, each output's own beat, and the delay that is measured. What
is sent is in [`picture-quality.md`](picture-quality.md), the wires themselves in
[`device-output.md`](device-output.md) and [`hue.md`](hue.md);
[`capture-and-pipeline.md`](capture-and-pipeline.md) is the way in, and says how the frame budget is
measured.

Implementation in `src-tauri/src/commands/lighting_mode/worker.rs`, `schedule.rs`, `pacing.rs` and
`latency.rs`, and in `runtime_quality.rs`.

## Decisions

**Each captured frame is analysed once; the outputs step on their own clock.** `CapturedFrame`
carries a `seq` (unique per frame, kept by a clone) and a `captured_at`. The worker used to sleep a
fixed `interval / 2` and re-run the whole step on whatever the source held — with a strip that was
three to five passes over each 20 Hz frame, and each pass was smoothed again and counted as a
captured frame. Now the frame and the output steps are separate:

- **Push sources wake the worker.** ScreenCaptureKit and WGC publish into a `LatestFrame` (slot plus
  condvar); the worker waits on it with a timeout no longer than its next output step (and never
  over 50 ms). **Pull sources** — X11, the synthetic test pattern —
  are called at the capture rate; the synthetic pattern at the output rate, since it animates per
  call. A frame whose `seq` was already seen is not sampled or analysed again.
- **Analysis** (`AmbilightFramePipeline::analyze`) runs per new frame: strip sampling, the scene
  stage, the smoothing targets for the strips and Hue.
- **Output steps** (`advance`) run whenever an output is due — a strip at its send interval, Hue's
  target every 25 ms, the overlay's lamps every 16 ms while it is open — and
  right after each new frame: the smoothers move by the time that passed, and each output that is
  due takes its share (the Hue sender eases on its own tick — `hue.md`). A still screen therefore keeps
  the strip refreshed without sampling anything.
- **A screen that stands still is looked at again** (`next_still_look`). It sends no frame, and the scene
  stage may still hold some of the picture before. After 100 ms without a frame the pipeline takes up the
  samples of the last one every 40 ms until the room's colour has arrived (`picture-quality.md`,
  "Scene-adaptive stage"). A step of the outputs catches up on every look that was due before it, at the
  look's own time, so the beat of the outputs changes nothing and no look needs a wake of its own.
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
62, a still 164-LED strip 14 instead of 22, Hue 25 targets instead of 40. A tolerance in the gate would only move that edge. A turn taken late brings the next one closer,
never closer than 8 ms for WLED (`RuntimeQualityConfig::closest_ms`), and a long stall is followed by
one turn, not by all it missed.

A serial strip's interval is the writer's own pace rounded up to a millisecond
(`SerialSendBudget::pace_ms`, from the writer's `link_pacing`), not the bare wire time: sent a hair
faster than the writer writes, every packet waits longer for it than the last, up to a whole interval,
and then one is replaced unsent. The writer alone keeps the promise that no packet starts before the
wire is free, so a turn may come up to 3 ms closer after a late wake and wait those out in its slot.
A frame drawn by the app (an effect, a test pattern) is drawn when a strip is due, so it leaves in the
step that made it.

A light with a thread of its own has its beat here too, from the pace it reported
([`light-host.md`](light-host.md), "What the worker gives a light").

**A new picture goes to WLED ahead of the beat.** It waits only until the last send is 8 ms back, or
until the strip can have shown it (30 µs an LED, 9 ms for 300), and the beat goes on from there
(`StripPace::note_new_picture`). The longest wait of a new frame falls from a whole beat to 10 ms at the
95th percentile, for 67 to 75 packets a second instead of 62 while the picture moves. What that buys is
the quickest colours: with no smoothing a cut shows 3 ms after its frame instead of 8 (`cut_lag_report`).
With the presets it is even, 54 ms against 53 to half a cut on Moderate, since each packet has the light
ahead by the time to the next one, whenever it leaves. A strip whose LEDs take longer to show than the beat gets
nothing ahead of it, and keeps the beat, because a controller may drive it over several outputs at once.
A serial strip has no such turn: its packet would wait for the wire in the writer's slot.

**When an output is served and what it gets are two files each.** The loop (`worker.rs`) asks
`OutputSchedule` and each strip's `StripPace` whose turn it is and calls `StripOutput::send`,
`feed_lamps` or `push_hue`; those (`worker/strips.rs`, `page.rs`) know the colours and no clock. The
numbers an output is served by are in its `OutputProfile` (`output_profile.rs`) as `OutputLimits`, beside
what it can show: its rate, its shortest gap, its refresh at rest and its own delay. Each strip runs by
the rules in `pacing.rs` and the limits are read off them. The rate counts for the colours too: no light
is smoothed faster than its strip is sent, and a strip gets its light ahead by one interval
(`picture-quality.md`). A delay of an output's own has no reader. A link that knows when its last
byte is out says so through `last_byte_at`; the serial writer does.

**Whatever the worker reads besides frames wakes it.** A still screen brings no frame, so a changed
setting used to wait for the next beat, and a stop for up to 50 ms. Every writer of something the loop
reads now pokes the slot it waits on: the live settings, the room map, the Hue stream coming or going,
the overlay's gate, a capture that fails, a stop. A bare notify would be lost between the loop's reading and its wait, so
`poke` raises a counter under the slot's lock; the loop notes it *before* it reads anything, the stop
included, and the wait ends when it differs. The wait for an early frame's turn hears pokes too, and
nothing else (`Seen::seq` is `None`): that frame is in the slot already, and another would end it at
every refresh. The writers hold the way there as a `WorkerWake`, because they are made
before the slot is or outlive it. A poke moves no beat: a strip is still sent on its own, only a Hue
target or a new analysis comes sooner. A worker that fetches its frames (X11, an effect) has no slot;
it looks at its settings before every fetch.

The pipeline answers two questions for the loop. `next_due` is when a frame held back for a late screen is
due, and ends the wait. `at_rest` says that nothing moves any more: every light is on its target to the
last bit, nothing is held back, and the looks at a still picture have ended. A cut ends in rest within
0.9 s on Moderate and 2.2 on Subtle; a fade to black, whose last part goes at the preset's slowest, in 3.4
and 7.2 (`the_pipelines_own_lights_come_to_rest`). The other tests of the rules below let a script say so
in its place (`WorkerTime::lights_have_arrived`), or their numbers would move with every change to the
smoothing.

**The 3D room has a beat of its own and no wake.** Somebody looks at the room: every 66 ms, or 200 for a
computer that draws slowly, the worker gives it what the strips and lamps show (`take_room_turn`,
`serve_room`). It never moves the lights for it. While the outputs run at their beat the room takes the colours
of a step they had anyway, up to one beat late. A step of its own would move the smoothing at another moment,
and the bytes a strip gets would change with somebody looking. Once the outputs are at rest there may be no
step for half a second, so the room is owed one look at what they rest on (`room_due`), which reads the
colours and steps nothing. Opening the room pokes no worker either. A recording of what the lights are sent is the same with the room looked at
(`a_room_that_is_looked_at_changes_nothing_of_what_the_lights_are_sent`), and with nobody looking the worker
reads one number a turn and wakes no more often. Who asks and what for is in
[`room-map.md`](room-map.md), "The room shows the strips' own colours".

**A still screen is sent twice a second.** Once every light has arrived, each strip gets those colours
three times at its beat (`FINAL_SENDS`: WLED listens on UDP, and a lost last packet must not leave it
beside them), Hue's sender and the pages once, and then everything goes out again every 500 ms in one
step (`REST_REFRESH`), so that five outputs wake the worker no more often than one. Not less: WLED leaves
its live mode without packets, and the original Adalight sketch turns its strip off after 15 seconds.
The worker used to wake 62 times a second for a WLED strip that showed the same picture, 100 with Hue
beside it, and send at every beat; it is 2 and 2, over ten still minutes on the test clock
(`a_still_screen_costs_no_more_than_its_budget`). A new frame, a frame analysed again and every poke put
all outputs back on their beat (`WorkerLoop::stir`; a `wake`, for a light with a thread of its own that comes
or goes, does not), without asking what changed, so a setting that moves
no light but what is sent, as the brightness does, shows within one beat. A change that forgot to poke is
half a second late and never lost. A source that draws is never at rest, and one that is fetched (X11)
brings a new frame at every fetch, so its outputs keep their beat.

**A strip is sent on its beat whether or not a frame is about to come.** A repeat of the smoothed colours
holds a serial wire for a whole interval, so holding it back for the next frame looks like a gain: that
frame then finds the wire free within a millisecond. It was built and taken out again. For every frame
gap between one interval and nearly two it cut the strip to one packet a frame (164 LEDs at 80 ms: 12.5
a second where the link carries 22), and it bought no speed: the packet that left with a new frame
carried almost nothing of it, because the smoothers move to the moment the frame arrived before they
take its colours, so the frame first showed in the packet after. Measured on the test clock, from the
frame that brings a cut to a strip that shows it, on Moderate and 164 LEDs, half and nine tenths of a
cut took 164 and 244 ms at an 80 ms gap with the hold and 126 and 248 without, and 119 and 244 against
124 and 249 at 50 ms. Those numbers are from before a strip was given its light ahead by one packet. Since
then the packet that leaves with a frame carries a good part of it, and with no hold it is 88 and 174 ms
at an 80 ms gap and 93 and 166 at 50. The time a frame waits for the wire is not what a user sees;
`cut_lag_report` is the number to judge a change of timing by.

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
frame is new information arriving ~8 ms sooner on average, at 1.5 times the capture cost. ScreenCaptureKit
and WGC are asked
for the rate; X11 is polled at it. The scene stage's per-frame rates (the change envelope's
release, the ambience memory, the σ envelope) are rescaled to the real gap between analysed
frames, so they mean the same at 20 and 30 Hz. The change signal is not: it compares consecutive frames, so a slow pan reads slightly smaller at 30 Hz. A cut reads the same.

**Windows makes the picture small on the graphics card.** A whole frame is 8 MB at 1080p and 33 MB at 4K,
and all but one pixel in 9 or 36 was thrown away once it had been copied to memory. The frame is now
copied inside the card into a texture that has its own halvings, the card averages it down
(`GenerateMips`), and only the smallest halving with a longer edge of at least 480 pixels is copied out
(`reduce_windows/card.rs`): 480 × 270 for 1080p and 4K, 640 × 360 for 1440p, 860 × 360 for 3440 × 1440.
No screen costs more than 2 MB a frame (`at_most_two_megabytes_a_frame_leave_the_card`). Everything after
it reads the size off the frame, so nothing may count in pixels of a 640-pixel picture. The texture is of
an sRGB format, so the card averages light and not codes.

A display in HDR comes with eight bytes a pixel, as light already. It takes the same way under the same
2 MB, so an ultrawide is halved once more than without HDR: 430 × 180 for 3440 × 1440. A whole
picture of 66 MB at 4K is never copied to memory; a card that cannot make it small has the display
captured in 8 bits instead ([`capture-source.md`](capture-source.md)). On the card it takes twice the
memory. A made-up frame, partly too bright for the straight part of the curve, took 1.0 ms at 1080p, 2.3
at 1440p and 1.8 at 4K on an RTX 4060 Ti: most of that is the curve, once for each small pixel on the
capture's own thread. Without HDR a frame goes the way it always did, and nothing in it is new but a
comparison.

**A card that cannot is found out before the first frame.** Averaging returns no error, and a driver that
does nothing, or averages codes, would only make wrong colours. So a checkerboard is drawn into a corner
of each new texture and read back small: half the light of white is code 188. The first frame itself
would be no test, because a black one looks the same either way. If that or any call fails, also in the
middle of a capture, the frame is copied out whole and made small by the processor as on X11, for the
rest of that capture, with one line in the log. No frame is lost by it. A graphics device that is gone,
after a driver update or a reset, fails every call as well and says nothing about its card: the capture
ends with `AMBILIGHT_CAPTURE_DEVICE_LOST` instead, which is worth opening again.

**The last frame of a burst is read though it came too early.** Windows before 11 24H2 brings a frame at
every refresh whatever it was asked for. Only one in each gap is copied to memory; the others are copied
inside the card, each over the one before. Dropping them instead would lose the last one, which may be
what the screen shows for the next hour, so a thread of the capture (`last-frame`) reads it 20 ms after
its turn if nothing newer has come. The thread starts with the first frame that comes early, so a
capture that Windows paces has none, unless its display is in HDR: there the same thread reads the last
frame again when the brightness of white is moved. Whether a frame is early is told by the stamps of the frames, not by
when they arrive: a late wake must not hold back a frame that Windows did pace.

**A frame is fetched into memory that is used again.** `Reducer` (`reduce.rs`) fills the block of an old
frame that nobody holds any more instead of asking for a new one a frame; four blocks are kept, as many as
the slot and the worker ever hold between them. On Windows the copy out of the card goes through one
texture for the life of the capture (`Readback`), and the rows are read by their pitch, straight from it:
a card pads them, an NVIDIA one the 13,760 bytes of a 3440-pixel row to 13,824. The tests of all this run
on Windows' software device, so they need neither a card nor a screen; `report_cost_of_a_frame` measures
a real one. On an RTX 4060 Ti, in release and taken in turn, a frame made small on the card took 0.24 ms
at 1080p, 0.38 at 1440p and 0.38 at 4K, and one copied whole 3.0, 3.9 and 6.8.

**A small pixel is the light of four, not one of its cell.** Where the processor makes the picture small (X11,
and a Windows card that cannot), `Reducer` takes one pixel for every `stride` × `stride` of the screen, and a single one of them flickered wherever fine detail moved under
it: a scrolling page of text changed the lights with every line. Four are read, two by two and about
half a cell apart, decoded to light by a table, averaged and encoded again by another. Averaging the
codes instead would read a black and white checkerboard as 128, where half the light of white is 188.
The distance between two of them is odd, or a pattern that alternates by the pixel would be met on one
colour only. A flat area keeps its exact code, and a screen that is not shrunk keeps every pixel.

**An X11 capture keeps one connection.** `xcap` opens two connections to the X server for every frame,
and turns every pixel of the whole screen into another order, with three divisions, before all but a few
are dropped. `Screen` (`grab_linux.rs`) connects once and hands `Reducer` the server's answer as it lies,
blue first, so only the pixels that count are read. The copy of the whole screen through the socket is
still there: shrinking on the server (XRender) waits for a number from a real X11 desktop. So does
asking the server whether anything changed (XDamage): some drivers and compositors do not report what a
full-screen program draws, and the lights would stand still. A screen whose pixels are not the usual four
bytes, and a Wayland session, go through `xcap` as before.

**The latency scene measures pipeline delay, and says only that.** The scene flips the whole screen
between black and white every 500 ms; the worker (`lighting_mode/latency.rs`) takes a frame on the far
side of a flip as the start of a sample and the last byte of the first send after it as its end — for
WLED when the datagrams are sent, with no strip the hand-off to the Hue sender, whose own 50 ms pace is
not in the number — and reports the median of the last fifteen to the overlay on `on-screen://delay`, with the delay the user has set in it: a send before the flip is due does not end the sample. A
serial packet is only queued when `send` returns: its writer starts it when the wire is free, and the
wire then takes 43 ms for 164 LEDs. The writer therefore says when the last byte is out, expected while
the packet waits and exact from its start (`WriterSlot::last_byte_at`), and the worker reads that just
before the strip's next packet. The number of a USB strip once ended at the queueing and left out its
largest part. A flip whose send has not come within 500 ms, or that the next flip overtakes, counts as
dropped rather than slow. The scene runs with smoothing off — the alpha at 1 and the saved presets
cleared, since a preset wins over an alpha in the worker's live settings — no black-border crop, no
scene-adaptive stage and Hue snapping, because each would hold the flip back and the number would measure
them instead. On macOS the frame's time is when the display showed it (`SCStreamFrameInfo.displayTime`,
host clock), and on Windows when the system composed it (`SystemRelativeTime`, the performance counter
`Instant` reads too), so the compositor's hand-off and the readback are inside the number. A stamp in the
future, or half a second old, is not this frame's and gives way to when the frame arrived. X11 stamps
nothing: there it is when the grab began. The strip's own response and the display's are outside it:
those need a camera or a photodiode, so the bar calls the number "pipeline delay" and claims nothing
about light.

**The threads that send run ahead of a busy processor.** With every core busy, as in a game that renders
as fast as it can, Windows ended a wait of 16 ms late by 9 to 17 ms in the middle and by 40 ms one time
in a hundred; a thread at "above normal" ended it 0.5 ms late (Ryzen 5 5600, both in turn,
`report_waits_under_full_load`). The worker, the serial writer and Hue's sender ask for that when their
loops begin (`thread_priority::raise`), and on macOS for the user-interactive class. They mostly sleep,
so what they take from the game is small. The capture's own thread is left at normal: it waits for the
graphics card, and what it would cost a game at a raised priority has not been measured. Linux gives no
program the right to it.

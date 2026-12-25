# USB serial and network output

The output sinks other than Hue: USB LED controllers over serial, and WLED devices over UDP.
Implementation in `src-tauri/src/commands/` — `device_connection.rs`, `led_sink.rs`,
`led_output/` (wire format, colour pipeline, encoders, serial writer, `SerialSink`), `wled_sink.rs`,
`device_handshake.rs`.

The serial wire format itself — data frames, pixel layouts, the handshake, and what the planned
firmware adds — is specified in [`serial-protocol.md`](serial-protocol.md). This file holds the
decisions around it.

## Decisions

**USB serial is gated by a 9-entry VID/PID allowlist.** `SUPPORTED_USB_DEVICE_ALLOWLIST` in
`commands/device_connection.rs`, which is `BOARDS` of the driver crate (`crates/lights/src/drivers/lumasync.rs`): CH340, FTDI FT232R, CP2102, Arduino Uno R3+, Arduino Uno (early),
PL2303, CH341, CP2105, FT232H. Every port is enumerated and returned with `isSupported` so the user
can see what was found; connecting to anything outside the list is refused with `PORT_UNSUPPORTED`.

The allowlist exists because a serial port is not self-describing — opening an arbitrary one and
writing LED frames at 115200 means writing to whatever the user has plugged in. Showing every port
but refusing to open the unknown ones is the compromise between discoverability and not driving a
stranger's device.

**A port name reaches `open()` only through the listing, and output only through a connection.**
`admit_port` (`device_connection.rs`) is the single gate for `connect_serial_port` and
`run_serial_health_check`: it admits a name only when `list_serial_ports` would show it with
`isSupported`, so a name typed, left over in `lastSuccessfulPort`, or sent over IPC directly gets
no further than the picker would. On the output side, `apply_mode_change` builds a serial plan only
from a status that is `connected`; a name alone was never admitted, and opening it would bypass the
allowlist. A registered WLED sink is still the "usb" channel with no serial connection at all. The
enumeration and open behind both connect and the health check sit behind `SerialPortIo`, which hands
back the settled handle for the PING, so the tests drive the gate with a synthetic inventory, see
every attempted open, and script what the device answers.

**Read the constant. Never hardcode the list elsewhere.** A second copy is a second thing to keep
in sync, and the failure is silent: a device works in one code path and is rejected in another.
The one mirror that exists, `SUPPORTED_CONTROLLER_IDS` in `device.ts`, is held to it entry by
entry and in order by `verify:shell-contracts`, and `allowlist_has_nine_entries` pins the count —
so adding a chip touches `BOARDS`, the mirror and that test, and a half-done edit fails CI instead of a user.

**The serial link runs at 115,200 baud, 8N1, unless a faster one is picked — and on a long strip that, not
the software, is the frame-rate ceiling.** 11 520 bytes/s against a `6 + N × bpp` frame
([`serial-protocol.md`](serial-protocol.md) §1.2) gives `link_max_fps` in
`led_output/wire.rs`: 23 fps at 164 LEDs in GRB, 17 fps in RGBW. The pacer already clamps to it and
telemetry already reports it through `linkConstrained` and `linkMaxFps`. Read that number as "the
link is full", not as a pipeline shortfall — it has been misread as one, and the fixes that follow
from the misreading (splitting the frame across two channels) aim at a bottleneck that is not
there. Taking the write off the capture thread (below) let the app reach that ceiling; nothing
host-side takes it past it.

Raising the ceiling means raising the baud, and the board has to listen at it. Every chip on the
allowlist supports far more than 115,200, but the speed is compiled into the sketch, so only the user
knows it: with Adalight one can be picked, from `SERIAL_BAUD_RATES`. LumaSync v1 stays at 115,200 until
its firmware negotiates another ([`serial-protocol.md`](serial-protocol.md) §2.2), because a strip at a
speed its board does not listen at is simply dark. A new strip starts at 115,200 for the same reason.
`a_164_led_strip_is_capped_by_the_link_at_23_fps` pins the arithmetic at that speed.

| 164 LEDs | On the cable | Frames the strip can show |
|---|---|---|
| 115,200 | 43 ms | 23 a second |
| 230,400 | 22 ms | 37 |
| 500,000 | 10 ms | 65 |
| 1,000,000 | 5 ms | 97 |

The beat stops at 60 a second, so past 500,000 this strip gains delay alone. Above 115,200 the pace also
leaves the board the time it needs to show a frame, 30 µs an LED and 0.3 ms (`deaf_for`,
`led_output/wire.rs`): a board that drives its strip by software hears nothing meanwhile, and a faster
link would lose more bytes to it. After a drained packet, as every Solid write is, that time counts from
the end of the drain (`WriterPacing::after_drain`). At 115,200 frames always went back to back, and still do.

**How a strip's frames go out is one value.** `StripWire` (`led_output/strip_wire.rs`) carries the
firmware profile, the chip, the speed and the white tone from the saved strip, or from the mode, to the
encoder, the send budget and the port, so none of them can be asked with another strip's. Its speed is
the effective one (`contracts-and-state.md`, "A strip's saved speed"). `LedOutputBridge::set_speed` tells
the port before the first frame of every run and before a Solid write. The serial writer keeps a speed for
each port (`Sessions::speeds`); another one than before closes the port first, since an open one goes on
at the speed it was opened at, and the next packet opens it again. That resets the board, about 2 s of
dark.

**The serial write never blocks the worker.** Each open port gets a writer thread
(`WriterSession`, `led_output/serial.rs`). `send` copies the packet into a latest-wins slot and
returns; the writer takes the newest packet, writes it, and waits out its wire time plus 2 % before taking
another. Before, the worker wrote and then flushed — `tcdrain`, a wait for every byte to leave —
so each frame cost its ~43 ms of wire time on the capture thread, the quality controller counted
that as frame cost and stretched the interval, and a 164-LED strip got about 15 fps from a link
that carries 23. Pacing in the writer instead of draining keeps the property the flush was buying:
the OS buffer never holds a backlog, so what reaches the strip is never older than one wire time.
Streaming never flushes; only Solid, a one-shot write, uses `send_and_wait`, which drains and
reports that packet's own outcome.

Solid's one-shot write retries once when it fails on a cached session (`LED_OUTPUT_WRITE_FAILED`
or `_FLUSH_FAILED`): after an unplug and replug the cached writer is dead, the sender has already
dropped it, and the retry opens the port afresh (`SolidUsbOutput::send`). Only there: the worker's
per-frame sends never retry, or an unplug would become a loop of DTR resets.

What did not change: a failed write still reaches the worker as the same coded error
(`LED_OUTPUT_WRITE_FAILED`, `LED_OUTPUT_FLUSH_FAILED`), one send later, and removes the session so
the send after reopens the port; the bootloader settle still runs once per newly opened handle.
Dropping a session — `disconnect_session`, or a failure — interrupts a pacing wait at
once, closes the port before reporting the writer gone, and waits at most `OUTPUT_TIMEOUT_MS` +
100 ms for a write in progress before detaching the thread. The writer allocates nothing per frame
once its two ping-pong buffers have grown; the allocation guard runs the production writer to prove
it (`capture-and-pipeline.md`).

**One attempt per port.** An open asserts DTR and resets the board, and a second open of a port the
first is opening fails on the OS lock, which the registry would record against a strip that is fine.
`port_gate.rs` gives each port name one turn at a time: `connect_serial_port` holds it from the open to
the announced answer, and a connect that waited for another gets that one's answer instead of opening
again. A health check takes the same turn but shares nothing, in either direction: its answer is not a
connect's. It opens the port itself, and the lighting's cached writer holds that port exclusively,
through a mode and after Off. So the check first drops a writer no run uses
(`release_idle_writer`), and the strip's page does not ask for one while a mode lights the strip: the
row says the lights are using it. It used to fail there and blame the cable of a strip that was lit.
No other lighting call is made while the turn is held. Lights switched on during a check are refused
the port: a mode with Hue goes on without the strip, and when the check ends `hand_port_back` tells the
lighting the strip is there, as a connect would, so it joins. The start does not wait for the check: it
would hold the runtime lock for seconds, past what a quit allows the lights. With the strip alone the
start fails and says so.

**Which strips are driven is resolved once per apply: `resolve_strips` → `StripSet`
(`lighting_mode/strip_set.rs`).** It matches the registry's connected outputs, in connect order, to
the saved `ledStrips` — a port by name, a WLED device by its address alone, as binding the same
device again keeps its place whatever port or LED count its saved sink carries. Every connected
output is driven whose strip is on, or that has none (a port connected before a strip was saved for it is
driven as it always was). A saved strip that is off is left out as `Disabled` before anything else is asked, also
when it is the only one there: it used to be lit then, since a mode went to the earliest output whatever its
switch said. One that matches no connected output is left out as
`NotConnected`, and a second one on a port already taken as `DuplicateTransport`. The mode is for
one of them (`payload_index`): the saved primary — the first enabled saved strip, the one every
setting with no strip named applies to — when it is connected, else the earliest connected of those that are on, so a
setup whose primary is unplugged still lights the strip that is there — with that strip's own layout,
profile, chip and colour order (`stand_in`, stamped by `stamp_stand_in` ahead of every hydration),
or the primary's when it has no layout that can drive LEDs. `primary()` is that strip's output. Before, the earliest connected took the mode whatever was saved, and with two
connected the first port in could be sent the other strip's layout. Every mode also drives the
strips `fan_out` lets beside it: saved, laid out with more than one LED, on a serial port
like the mode's own — checked in that order and named when one is left out (`NoLayout`,
`InvalidLayout`, `OtherTransport`); a connected port no strip names is not driven beside it. Each runs
from its own saved layout, profile, chip and colour order, and the one top-level colour correction;
a strip's own copy of the correction is not read yet. A test pattern that names no lights, a preview scene
and a latency run stay on the mode's strip alone, and a WLED
device beside another waits until it can be switched off when let go. The
runtime owner keeps one record per strip (`StripRecords`, `strip_records.rs`) that says what became
of it: running, refused (asked for beside the mode's strip and not started), ended (the last run lit
it, for an Off to paint black), held (painted black, its session kept warm) or idle (only its session
is left). What a run drives is what started, not what was asked for: a strip beside the mode's that
would not open or take its first frame is left out with a warning and the run goes on, while the
mode's own strip failing still fails the run. A retune keeps the worker only when the next apply
would ask for the same strips beside it, in the same order. The colour correction is not part of
that question: all of them share the one, and it moves while they run. A strip that was asked for but dropped
at start therefore stays out through a plain refresh: opening a port that just refused resets its
board for nothing. Its own reconnect asks again (`StripRecords::came_back`), as an unplug forgets it was asked
for. A strip that connects while the mode already writes another joins it (`output_connected`,
`TxKind::StripJoin`): the turn re-applies the running mode when the strips it drives are not the
ones an apply would drive now, so the ones that stay keep their sessions, and a connect that adds
nothing restarts nothing. A run on the mode's strip alone (a test pattern, a
scene, a latency run) paints the strips beside it black but keeps their sessions, so the mode
it hands back to finds them warm instead of reopening each port and resetting its board. A strip that is switched off is let go of whatever takes its place, a WLED device or Hue alone
included (`lighting-transaction.md`, "A light is switched by its id").

**One send to several strips (`send_all` in `usb_output.rs`, `serial/many.rs`).** A solid colour, each step of
its drag, a black frame and a release go to all strips of the run at once. One after another, three cold ports
took three settles under the runtime lock, and one that hung held the rest.

- Every port that is open has its packet first, which waits for nobody. The others are opened beside each other,
  each on a thread that only opens; the packet is queued once the port is there, so one that opens too late never
  shows an old colour. Then there is one wait for all: until the last settle, the longest packet and
  `CONFIRM_SLACK`.
- A write that fails at once is tried again over a port opened anew, as a dead session after a replug needs. One
  that is only late is not: its packet may still go out, and to open the port would reset the board under it. A
  strip that was late is not waited for again until a write of its own is through (`Late::Still`). It still gets
  the newest packet, so it shows the right colour if it wakes up.
- Only the mode's own strip fails the mode, and the strips that had the colour by then are painted black
  (`StripRecords::take_back`). A strip beside it that fails is refused with its code, and its row reads
  `blocked`, `fault`; `retry_light`, its next connect or the next choice tries it again. The port of one that was
  late at a start is closed, or the next try would find it held.
- A release queues every black frame, waits for them together, then closes all ports with one wait for their
  writers.
- Each strip has a hold of its own (`SolidHold`). A hold that opens a port anew does it outside the lock a
  retune publishes under, so a driver that hangs there keeps neither a drag nor the next mode waiting.

**A new strip's firmware.** No LumaSync firmware is published, and most ready-made controllers and
sketches run Adalight, which cannot answer the handshake. New strips used to start on LumaSync v1, so
the common controller stayed dark on its first blink, with the reason third in a list. A strip added
now starts on what its controller says it runs, and on Adalight when it says nothing
(`persistSerialPort`, `withSerialTransport`); the strip's page says so in one line under Firmware until
the strip lights or the user picks another (`state/assumedFirmware.ts`, for the session). Silence is
only taken as an answer after 2 s of PINGs (`NEW_STRIP_HANDSHAKE_WINDOW`), so a board that resets on
the open and boots slowly is still heard; one slower than that shows as a firmware mismatch at its next
connect. A port that fails while it is asked has said nothing either way, so that connect fails and no
strip is made of it; the next Add asks again (`Asking::NewStrip`). The add is finished — saved, and the
other outputs let go of — even when the user left Devices before the port answered. Only a strip
whose first serial controller this is, with no profile chosen, is set (`awaitsSerialFirmware`): one that has a port keeps
what it runs on, also when it moves to another port, or to a WLED device and back (`withWledTransport`
writes down the LumaSync v1 it ran on). Because Adalight never answers, the page's health check counts
its silence, or a greeting it repeats, as "The port works" rather than a fault.

**One registry holds what is connected: `LocalOutputRegistry` (`local_outputs.rs`).** It keeps a
status per serial port that passed admission (connected, failed, lost, let go of) and the bound WLED
device, and the connect order lives there alone: `connected_outputs()` lists every connected output
earliest first. Whether there is a strip to light is not its question: the Off blank, a retune and the launch's wait
for a strip ask `strip_to_drive`, the mode's strip of the set above, so one that is off is none.
It replaced a single serial status that every connect attempt overwrote and a sink slot that stored a
`Box<dyn LedSink>` nothing ever wrote to. That split had three faults: a failed serial attempt emptied
the slot and unbound a working WLED device the UI still showed, binding WLED never marked the serial
strip replaced, and a failed attempt on a second port erased a live connection on the first. Each
change bumps `revision` and emits `device://local-outputs-changed` (payload: `get_local_outputs`'s
snapshot) to the main window. The snapshot names the output `driven()` picked (`driven`), so the
frontend reads the rule instead of repeating it: it once kept its own copy, "serial wins", while Rust
let a bound WLED device win, and named the strip while the panel was what lit. The main window holds
the snapshot in one store (`features/device/state/localOutputsStore.ts`, on `shared/lib/revisionedStore.ts`) that listens before its first
read — a change between the two is then in the read or in a later event — and keeps the newest
revision it has seen, since events are sent outside the lock and can arrive out of order. The shell
waits for that first read before it calls the launch done: Rust can have a strip connected by then, and
the no-output banner would flash. A failed
attempt on a port that is connected leaves it connected: two reconnects of one port race on the
open, and the loser must not mark the strip that lights as off. Several outputs can be connected; the
registry's own `driven` is the earliest connected (a connect stamps its place; connecting a connected
port again keeps it), and what a mode drives is the strip set above. A connect never moves the drive — a strip lighting a
running mode keeps lighting it when a WLED device is bound beside it — only a leave does, and every
leave (`let_go` in `local_outputs.rs`: a disconnect, a WLED forget, an unplug the watcher sees) runs
the same way: if the running mode wrote to what left, it re-applies onto the earliest that remains
(the settings refresh, whose Ambilight fast path now also compares the output it would write to, so a
worker never keeps writing to one that left); with nothing left it drops `usb` as an unplug does. A
strip it lit is then painted black and a WLED device it lit switched off — a black frame alone lasts
only until the device leaves realtime mode and goes back to its own effect. Moving from one strip to
another paints the old one black inside `StripRecords::release_others`, through its still-cached session and
sized by the outgoing mode: after the release a black frame would reopen the port, and the reopen
resets the board. A leave the lighting refuses (it still writes there afterwards) is put back in its
old place in the order. An unplug runs the same way; with nothing left the mode goes on without `usb` or ends
(`lighting-transaction.md`, "`usb` that is only missing").
Every connection controller (the shell's and the Devices page's) takes its connected port from that
store (`state/registryFollower.ts`), never from a command's answer: a connect is a success only once
the registry holds the port connected, a failed attempt on another port leaves the one that lights
connected, and an unplug or a replacement reaches every mount without them telling each other. A
`DISCONNECTED` entry reads as information ("Disconnected — LumaSync no longer sends to this strip"),
not as a failure. What a leave or a connect means for the outputs is Rust's to decide: the window
only switches on the light the user connected, and shows the reason the lighting snapshot carries.
**One kind at a time.** Cables run beside each other. A WLED device runs beside none of them: the registry holds one
device, and a run beside it was never made. So a light that is switched on by its id switches the other kind off
(`one_kind_at_a_time` in `lights/switch.rs`, the one function that says so; it goes when the two can run together).
In a choice that names both kinds the cables stay, and of two devices the first.

`add_light` and `replace_light` go by this rule and let nothing else go (`contracts-and-state.md`, "A light is
added from what was found"). The Devices page, as long as it connects by itself, is stricter still. After the user's own connect — a strip's Connect, or a
WLED device's — and once it is saved, every other connected local output is let go of through Rust
(`disconnect_serial_port` for a strip, `disconnect_wled_device` for a device; `state/releaseOthers.ts`).
A launch or replug reconnect lets nothing go: the user chose nothing.
A connect of a port or device that a saved strip is on already turns that strip on and the others off
(`withTransport` in `stripWrites.ts`); each keeps its name and layout, and Connect on its page goes back to
it. It used to rewrite the strip that was on, so one device had two strips and the other's port none. A USB strip
that is on already leaves the other USB strips on, since a mode can drive them together. Nothing stays on beside a
WLED device: a mode drives none beside it, and the launch would go back to the first one that is on.
Letting go writes nothing to the file. A WLED device was let go of by forgetting it, which took its strip out, and
a second write put one that was only switched off back: a quit in between, or a write that failed, lost it.
`disconnect_serial_port` marks the entry first (so no mode applied meanwhile plans the port again),
takes `usb` out of a running mode the way an unplug does (session only), paints the strip black if
the mode was lighting it — stopping only stops writing, and a Solid colour would stay lit on a strip
the user let go of — then closes the writer; if the lighting would not let go, the entry is put back
and the call reports `SERIAL_DISCONNECT_FAILED`.

**The registry also holds what the list of lights reads** (`LocalFacts`; `contracts-and-state.md`, "The
list of lights"), none of it in `get_local_outputs`. The ports a connect is opening now, from the first
look at the inventory until the answer is recorded. The watcher's last listing with the unsupported ports
in it, under the watcher's own rule that one listing without a port is no unplug. The code of a connect
that ended before it could open a listed port, which gets no entry of its own. And what the newest run
came to (`LastRun`): the outputs it writes, and the strips it asked for that did not start, with the code
each failed with. Those are written in two places. A strip beside the mode's own comes from the run's
records, copied after every apply with the runtime lock released (`note_run`). A strip that failed to
carry the mode is known to the turn alone, which goes on with another one, so the turn writes it as it
ends (`turn_ended`). A turn that applies or ends a mode replaces both, an Off included; a connect takes
its own strip out.

**The serial port watcher.** A thread in Rust (`spawn_serial_watch`, `device_connection.rs`) lists the
serial inventory every 1.5 s — through `listed_ports`, so the macOS `cu`/`tty` filter holds, and
without opening anything, so it never collides with a connect or its settle. It diffs the supported
ports and emits `device://serial-ports-changed` (`{ ports, appeared, lost }`) to the main window,
after the registry's own announcement, so a reader that sees a port go already knows from the
registry whether the strip went with it. A port is lost only after two polls in a row without it (one
bad listing is not an unplug). When the connected port is lost it marks the port's entry not
connected (`PORT_NOT_FOUND`, details `unplugged`) — only if no connect landed after the listing was
taken — and drops the
lighting runtime's cached writer for that port, so the replug opens a fresh handle. The loss is
announced once, but the clear is retried on every poll while the connected port stays missing: a
connect that finished after one listing must not leave the entry "connected" for good. Every lost
port's writer is dropped, connected or not — a strip WLED replaced is no longer connected, yet its
cached writer may still hold the port exclusively — unless a connect of it landed after the
listing. The watcher never unbinds WLED. A connected port that is back after a single miss is no loss,
but its cable may have been out and its controller restarted dark. An Ambilight, effect or test worker lights it with its next frame; a Solid colour was
one frame, so `ports_bounced` (`local_reconnect.rs`) sends it again, 0.5 s after the return and 2 s
after that: the write reopens a dead session and changes nothing on a live one. It goes the way a retune
does (`TuningCell::resend_solid`), not as the mode applied again, because an apply whose write is
refused ends the mode, Hue with it, and a port that has just come back can refuse its first open. While
a transaction holds the outputs the colour is owed, and its commit sends it: a Hue restart can hold them
for 13 s and leaves the strip as it is. A cable out for less than one poll is not
seen at all. A writer stuck in a write past `WRITER_EXIT_TIMEOUT` is detached with its
exclusive handle, so a very fast replug can find the port held once.

**An unplugged port is not opened again until it connects.** What runs on it goes on writing until its
own turn to end, and a slow Hue bridge can hold that turn for many seconds. A write used to open the port
the moment it was back, exclusively, so both of the reconnect's attempts met the app's own handle and
the strip stayed dark until the user pressed Try again. The watcher now calls the port lost
(`lose_serial_port`, `Sessions::lost` in `serial.rs`) and every write to it is refused as a port that
does not open, which costs nothing while a port is up. A connect of it, whoever asked, clears that before
the lighting hears of the strip (`output_connected`). A plain disconnect, on a port that is still there,
does not mark it. When the strip is back before the unplug's turn has come, that turn finds the same mode
on the same outputs and writes nothing, so a Solid colour is sent again the same way
(`StripRecords::came_back`).

**Strips come back by themselves** (`local_reconnect.rs`), and only from Rust: a window that also
opened the port would be a second open, and there is no window while the app sits in the tray. The
watcher's first successful listing is the launch. Every strip that is on (below) and whose port is on it gets
one attempt with no retry, all at once; a port that is not listed is not tried. The first strip that is there
waits for the others to answer, a second at most (`Gathered`), and so does a launch restore that comes in
between: the mode then starts once on all of them, its own strip among them although it came last. Each used
to join by itself, with capture and worker started anew. What hangs longer, or is plugged in later, joins as it
always did. The first poll runs at
setup, not 1.5 s later. A port that appears after that is a replug: one attempt 0.5 s after it is
listed, while the driver settles, and one more 2 s later on a refusal that can pass (`TRANSIENT`),
never on `CONNECT_REPLUG_REQUIRED`, since re-opening a wedged driver is what wedges it. After that it
is the user's Connect or the next appearance. A second appearance during the wait takes over from the
first. Before every attempt the saved strips are read again and the attempt is dropped when the port
is no strip's any more, when its strip is off by now, when it is connected, or when the app is closing: a
strip the user moved to another port or to WLED during the wait must not be taken back. They are read once more when the
open has answered, since it takes two seconds: a strip forgotten, moved or switched off in them is not recorded as
connected, nor its refusal, and a user's Connect that waited behind such an attempt opens the port for
itself instead of taking its answer. A user's Connect or Try again on a saved strip ends with the strip
in the same way (`made_for`), whose own connect alone goes on for one that is off: a Forget pressed while the port was opening found nothing to let go of,
and the strip came on afterwards with no row in any list. It is looked at once more after the port is
recorded, for a Forget that came in between. Every attempt goes through
`connect_port`, the command's own path, so the allowlist, the one-attempt gate, the settle and the PING
are the same, and a user's Connect that meets one shares it. Nothing here saves a port or lets another
output go.

**Only a strip that is on comes back by itself** (`strips_on`: its own switch, and `usb` among the outputs), a WLED
device like a port: the
launch, a replug and Try again go by it, while the user's own connect goes by what is saved, since it is what
turns a strip on. Every saved one used to come back. The launch then bound a WLED device that was off, usually before the
strip that is on had settled; the mode's wait took what came first, and with nothing else connected the mode goes to
the earliest strip there is, so the one the user had switched off lit, for good when the other was unplugged. Its
page offered Blink alone, as for any strip that is there. Of two WLED devices the first in the file was bound,
whichever was on. What follows from the rule:

- *The only strip that is on is away.* The lights wait for it, and one that is off beside it stays off.
- *Every strip is off,* one by one or with their output. None comes back, and no port is opened: a launch on Hue alone
  used to open the strip's port for nothing, which restarted its board and kept every other app off it. The lights say
  that the strip is there and off (`deselected`).
- *One that is off is plugged in.* Its port stays closed. Its entry says `PORT_NOT_FOUND` from the unplug, which its
  page reads as a cable that is out and offers nothing for, so it becomes `DISCONNECTED` (`port_is_there`).
- *A forget leaves none on.* The strips are off then, and no other one comes on for it.

The WLED device to bring back is asked for its `/json/info` at setup, then every 5 s for 30 s, as long as the
launch waits for a strip and it is on: a controller on the strip's own supply can take that long to join the network
after a power cut. The first answer binds it on the saved port and protocol, and saves a changed LED
count, since the device owns that. The registry snapshot carries how it stands (`wledRestore`), so the
strip's page shows "connecting" and then the reason. The wish to bind and the binding live under one
lock: a forget takes the wish away first (`wled_restore_dropped`), so an answer that lands after it
binds nothing. A refused serial port waits for this device's first answer, not for the half minute,
before the launch falls back to Hue.

**A port another program holds is not a missing port.** serialport answers `NoDevice` for both:
Windows' "access denied", `EBUSY` and a failed `flock` read the same as a port that is gone.
`connect_error_code` asks the listing again after such a refusal. A port still on it is
`CONNECT_IO_ERROR`, which the strip's page shows as "Busy" with Try again and "Another app may be using
the port"; only one that has left it is `PORT_NOT_FOUND`, which the page shows as "Unplugged" with
nothing to press, since a strip that is out comes back by itself. A held port gives no such sign when
the other program lets go of it, so the retry is the user's. A refused port whose cable is then pulled
becomes `PORT_NOT_FOUND` when the watcher counts it lost (`refused_port_left`), and its plugging back in
is a replug like any other; the lighting is told nothing, since no connected strip went. Both were
`PORT_NOT_FOUND` once, and a strip refused at launch read "Unplugged" until its cable was pulled.

**`CONNECT_REPLUG_REQUIRED`.** The macOS CH340 driver can wedge — after the app is killed
mid-stream, or after rapid open/close — and then refuses every open's termios setup with EINVAL
until the cable is re-plugged. serialport keeps no errno, only nix's fixed description, so
`connect_error_code` matches `ErrorKind::Unknown` with "Invalid argument"; the copy asks for a
re-plug. It is the one refusal the automatic paths show rather than swallow — at launch, and at a replug. POSIX only: on Windows the same failure reads `CONNECT_IO_ERROR`. It is the driver's
fault, not the app's close discipline, so the answer is the code, not a workaround.

**Every sink goes through the `LedSink` trait.** Serial and WLED differ in transport, not in what
they are asked to do. New output types implement the trait rather than branching at the call site,
and add a variant to `UsbOutputPlan` (`local_outputs.rs`) and `ActiveUsbSink`
(`lighting_mode/usb_output.rs`) with their
own config interface in `device.ts` beside `WledUdpSinkConfig`. One sink per output channel; Hue
and the local sink are separate channels fed by the same capture worker, and run together. There is
deliberately no generic TypeScript sink union: `SinkRef` claimed to be one, no command ever accepted
it, and it was deleted (#354) before someone designed against it.

**WLED is driven over UDP with DDP, or DRGB/DNRGB on the realtime port.** These are WLED's own
realtime protocols; there is no HTTP request per frame. WLED is also the documented route for any
strip the serial path cannot drive yet — APA102 and SK9822
([`serial-protocol.md`](serial-protocol.md) §4).

WARLS is not offered. It spends four bytes per LED on an index for sparse updates this pipeline
never sends, and caps at 255 LEDs; the encoder that once shipped for it wrote a packet no WLED
protocol parses, so colours landed on scattered LEDs while the test said OK. A persisted `"warls"`
is read as DRGB (`parse_protocol`, `wled_discovery.rs`) — same port, same transport — so no saved
config breaks.

A frame goes out in datagrams that fit one 1500-byte MTU, because an IP-fragmented datagram is
usually lost over Wi-Fi, where most WLED boards are. DDP sends 1440-byte chunks and sets the push
flag on the last chunk only — pushing every chunk makes WLED latch each fragment as a complete
frame — and stops at the first failed chunk rather than push a partial frame. DRGB promotes itself
to DNRGB above 490 LEDs. The two offsets are different units: DDP's counts bytes, DNRGB's counts
LEDs; the module header of `wled_sink.rs` spells out both, and the tests pin both.

**The WLED test says "confirmed" only when the device confirms it.** A returning `send_to` proves
nothing about delivery, and the first test called a wrong port, a rejected format or disabled
realtime a pass. `test_wled_bridge` (`wled_discovery.rs`) now fails closed with
`WLED_REALTIME_PORT_MISMATCH` when the DRGB port is not the device's `udpport`, re-reads
`/json/info` 250 ms after the frame, and answers `WLED_TEST_LIVE_CONFIRMED` only when `live` reads
true — otherwise `WLED_TEST_SENT_UNCONFIRMED`. Its timing is `sendLatencyMs`, host-side send time;
it is deliberately not called a round trip.

**A WLED device is found by an mDNS browse or by the IP the user types.** `browse_wled_devices`
(`wled_discovery.rs`) listens for `_wled._tcp` adverts for 2.5 s and asks each advertised device for
`/json/info`: at most 32 devices, and only at a local network address, since anything on the LAN can
advertise and naming a public address would have the app fetch from it unasked. It attaches to the
shared registry in `network/mdns.rs`, as the Hue browse does — a second mDNS daemon in the process
makes one responder silently miss replies on macOS. `discover_wled_devices` probes the one address
typed, for a network that drops multicast. A search ends with a
word: nothing found, or that it could not run, each with "type its address" and Search again
(`useWledBrowse`'s `ended`). The row used to vanish with the search, a few seconds in. A strip whose
device does not answer offers the address row on its own page, since a router can give it another one:
after a connect that failed, and while the device is bound but leaves its probes unanswered
(`reachable`), since a send over UDP never unbinds a device that moved.

**Serial colour order is a host-side correction, relative to the firmware.** `LedColorOrder`
(`led_output/wire.rs`, persisted as the strip's `hardware.colorOrder`) permutes the three colour bytes after every
correction. It says how to fix what the firmware already sends, not what order the strip's
datasheet names — so a strip showing red and green swapped wants `grb` regardless of its chip —
because the host cannot see what order a flashed build compiled in, and an absolute value would be
wrong for every build that already reorders. `rgb` is the identity and byte-identical to the output
before the setting existed. On RGBW it moves R'G'B' and leaves W fourth. It is retuned live: the
worker reads it from `AmbilightLiveSettings` next to brightness, and it is deliberately not in the
fast-path equality list that forces a restart, because a restart re-opens screen capture for a
byte shuffle. WLED ignores it — WLED has its own per-output colour order, and applying both would
correct twice.

The lighting transaction stamps the order from the primary strip when it applies a mode (`rgb` when
unset), and a save that changes it re-applies the running mode, which retunes the order in place
(`lighting-transaction.md`, "Settings refresh"). The stamp is caller-wins for anything that does
send one, unlike chip type and profile, which means nothing may put a `colorOrder` into the persisted
`lightingMode` — `normalizeColorOrder` never invents one for that reason. The
Identify flow (`useColorOrderIdentify.ts`) runs one `channelProbe` per slot and saves the three
answers as read. It applies in a fixed order: save, then stop the probe, then retune. Stopping
restores the prior mode with its stamps re-read from disk, so the save must land first; the retune
must wait for the stop, or it would reach the test rather than the restored mode. It only sends a
stop after a start reported itself active. A stop with no test running used to restore nothing and
turn the lights off; it now answers and leaves the lights alone (`lighting-transaction.md`, "A test
pattern is not the mode").

**Nothing makes the frame length and the panel's length agree, so the sink says so once.** The
frame is sized by the LED calibration and the panel by its own configuration, and the two are
authored independently — newly easy to get wrong now that a WLED-only setup is reachable without a
strip. Both failure directions are silent: DDP writes what it is given and the panel ignores
anything past its end, so a too-long frame leaves the tail of the strip dark, while a short one
leaves the remainder holding its last colour. `WledUdpSink` compares the two on the first frame of
each session and logs `WLED_LENGTH_MISMATCH`. Once per `start()`, not per frame — at 20 Hz the
per-frame version is 1 200 identical lines a minute, which is the same as not reporting it — and
re-armed on `stop()`, because either side may change between sessions. A panel reporting `0` is
reporting "unknown" and is not treated as a mismatch.

**Opening a port needs a 2 s settle delay before the handshake.** `BOOTLOADER_SETTLE_DELAY_MS` in
`commands/device_connection.rs`. Opening the port asserts DTR, which triggers the AVR auto-reset on
Arduino-style boards; the bootloader owns the bus for ~1.5–2 s before jumping to the sketch, and a
PING sent inside that window is a guaranteed `SERIAL_HEALTH_HANDSHAKE_TIMEOUT`. The delay must run
inside `spawn_blocking` — on the IPC dispatcher thread it froze the whole app for ~4 s during Run
Health Check (observed on v1.5.0-rc). Cost is +2 s per connect and per health check, accepted: the
alternative is a guaranteed handshake failure on every Arduino-class board. The frontend never bounds
that await (`connectionLifecycle.ts`, `healthCheck.ts`): a client-side timeout would race a settle
window it cannot see and report a failure on a connect that is about to succeed.

**A check at a picked speed can pass without having heard anything.** `run_serial_health_check` takes
an optional `baudRate`, opens the port at it and listens for three seconds: an Adalight board says `Ada`
when it starts, which the open makes it do, and once a second while nothing is sent to it. A check at a
speed replaces `HANDSHAKE` with `SPEED`, because an Adalight board never answers a PING and running both
would always fail. A speed that is not in `SERIAL_BAUD_RATES` counts as none. The button is beside the
speed (`StripSpeedRow`), and not for a strip the lights are using: the lights hold its port, and the
strip itself shows whether the new speed is right. Many sketches stay silent, so silence passes, as `SERIAL_SPEED_UNCONFIRMED`. That
makes `HealthCheckResult.pass` true for a strip that may be dark, so the strip page and the status card
ask `isSpeedUnconfirmed` before they read `pass`, and show a third result instead of "passed".

**Off paints the strip black, and switches a WLED device off.** Only a user's Off does
(`lighting-transaction.md`, "Off turns the lights off"). Before, Off stopped the worker and
nothing else: `SerialSink::stop` writes nothing, so the strip kept the last frame it was sent
unless its firmware blanks on its own after a quiet spell, and a Solid colour stayed up
indefinitely. A WLED device held the last frame until it left realtime mode (the DRGB packet asks
for 2 s; DDP uses the device's own timeout), then went back to its own effect or preset — lit.
Now, once the mode has stopped, `blank_usb_after_off` sends one all-black frame to every strip the
run drove through the same Solid path (`blank_all`), each from the record the run left
(the `Ended` strips of `StripRecords`), so its own profile, chip type, colour order and length apply
and its cached serial session is reused rather than reopened. A port let go of while lit, by a
switch or an unplug, is blanked the same way from its record. Black pixels at full brightness rather than a zero
brightness byte: a firmware may read brightness 0 as "unchanged", never a black pixel as anything
but off. For WLED the black frame covers the realtime window and `power_off_wled`
(`wled_discovery.rs`) then sends `POST /json/state {"on":false}`, so the device stays dark when
realtime ends: WLED restores its own brightness on leaving realtime, and that is now 0. It still
shows realtime frames while off (`realtimeLock` lights an off strip at its last brightness), so the
next mode needs no switch-on. The write reuses the discovery client — redirects never followed, no
system proxy (`hue.md`, "One transport"), the same address guard (`parse_ipv4`) — with its own 1.5 s bound (`WLED_POWER_OFF_TIMEOUT`), and accepts
only WLED's `{"success":true}`. A failure is logged with its `WledPowerOffError` variant and changes
nothing else: the stream has stopped either way, and a device that missed the write only returns to
its own effect.

**A Solid colour is resent, because one frame lasts only until the strip's own timeout.** Solid
used to write one frame and stop. The original Adalight sketch turns its strip off after 15 seconds
without a frame (not seen on a board of ours), and a WLED device leaves realtime mode once no frame has come within its timeout (2 s on DRGB, the device's own
setting on DDP) and goes back to its own effect, so a Solid colour, and every Solid scene, reverted
after about two seconds. Measured with a stand-in device counting datagrams: one frame on apply, then
nothing. While Solid runs, `SolidHold` (`lighting_mode/usb_output.rs`) resends the
same frame every 500 ms from a thread: to WLED over one socket it keeps, through the same `CorrectedWledSink`
correction and brightness as the first write, and to a serial strip, whatever its firmware, over the port
that is open (`LedPacketSender::repeat`). It opens none that is closed, since every open resets the board,
but the one whose write just failed: once, as the first write of a colour does, and not again within a
minute (`REOPEN_AGAIN`). Left closed, an Adalight board went dark after its 15 seconds. A frame
the board missed, the last of a drag say, is made up for by the next. 500 ms rather than 1 s so a lost datagram on Wi-Fi
does not open a gap past a 2 s window. A retune publishes its colour and the correction to the hold
under its lock before it writes, so a resend can never follow it with the old ones. The hold is created
only after the first write succeeded; `stop_previous` drops
it first, joining the thread before whatever the next mode writes (see Off above). It sits outside
the worker, so the per-frame budget does not apply to it. JSON's `/json/state` colour was the
alternative and was not taken: it bypasses the host-side correction, is per segment where realtime
is not, and overwrites the device's own effect and brightness. If LumaSync quits or crashes the
device reverts within its timeout, as it does after streaming.

**Forgetting a WLED device is an unplug that also forgets.** There was no way to let go of a WLED
device at all, and once the discovery list was gone the page showed only the launch's restore note.
A saved device keeps its page, with Forget behind a confirmation there; it goes by the light's id
(`forget_light`, `contracts-and-state.md`), as a strip does. `disconnect_wled_device` (`wled_discovery.rs`) is what
a strip connected in a device's place lets go of it with, and leaves the file alone; both end in
`let_go_of_wled`. When that device is the bound "usb" sink, the binding goes first and the mode moves onto what
is left; with nothing left the transaction takes `usb` out of the session's selection (`drop_local_output`) —
the mode keeps running on Hue, or ends if the device was its only output. One the lighting will not let go of is
bound again. `lastOutputTargets` keeps `usb` while another strip is on. With the last one that was on it goes, since
the strips are off then; the next one the user connects brings it back, as every connect of the user's does. A device no mode lights is asked nothing; one that was lit
is painted black and switched off, as after any leave.

## Gotchas

- **Opening a serial port toggles DTR, which resets many boards.** Reconnecting on every mode change makes an Arduino-class controller reboot each time, so a cached session is deliberately preserved across mode changes — the log line `cached serial sessions preserved to avoid DTR-reset cycle` is that working as intended, not a leak. That preservation is scoped to the *same* port only: `StripRecords::release_others` (`lighting_mode/strip_records.rs`) takes the ports the next run holds, several when strips run side by side, and releases via `output_bridge.disconnect_session` each previous port that is not among them, so switching away from a port does not hold its OS handle open until the app quits.
- **The output path settles too, because connect drops its handle.** `connect_serial_port` opens, waits `BOOTLOADER_SETTLE_DELAY_MS`, PINGs on that same handle (`serial-protocol.md` §1.5), and drops it (`drop(handle)` in `connect_serial_port_blocking`). So the first frame reopens the port through `SerialLedPacketSender`'s factory, which is a *second* DTR assert and a second auto-reset; the session cache above only protects frame 2 onward. Frame 1 is the one the user is watching, so the same settle runs after any newly opened output handle — once per session, never per frame; per frame it would put the capture-to-output path forty times over budget. The open stays on the caller, so a port that will not open still fails that send with `LED_OUTPUT_PORT_OPEN_FAILED`, but the settle is the writer's: the session's `ready_at` holds its first byte back, and the caller returns at once. It used to be a `sleep` run by the caller under the sessions lock, which froze every other port's sends for 2 s while one opened — fatal with more than one strip — and charged the worker's first frame 2 s of send cost. Frames queued meanwhile collapse into the latest-wins slot; `send_and_wait` starts its time budget at `ready_at`; dropping the session cuts the wait short and lets the port go at once. Two consequences to read a report against: the worker's first frame now costs microseconds, so the quality controller starts at its base interval instead of seeding its average with 2 s and throttling the first frames; and the open itself is still on the caller, but no longer under the sessions lock: the caller marks the port as opening, lets go, opens, and takes the lock back to file the writer (`ensure_open` in `led_output/serial.rs`). A CH340 or FTDI open takes over 100 ms, and with two strips the other port's frames used to wait behind it on every reconnect; now only callers for the same port wait, on a condvar, and they share the one open. A disconnect that lands mid-open is remembered, and what the open returns is closed instead of filed. Latest-wins also means two `send_and_wait` calls on one port inside one settle both resolve `Ok` with only the second packet written; mode transitions stop the previous output before a Solid write, so nothing issues two today.
- **macOS phantom serial endpoints accept `open()` and `write()` and go nowhere.** `/dev/cu.Bluetooth-Incoming-Port` and similar route to nothing — every frame "succeeds" at 20 Hz while the strip stays dark, which a user reads as a crash. This is why the allowlist rejects up front instead of trying and failing.
- **A failed connect must not leave its port name in the connection status.** `SerialConnectionStatus.portName` is the port that was opened, and is `null` whenever `connected` is false. The refused name goes in `status.details` (`port="…"`). It used to be echoed back, and that did two kinds of damage. `apply_mode_change` (`lighting_mode/transition.rs`) planned USB output from `port_name` even while `connected` was false, so the next Solid or Ambilight start opened and wrote to a port that had just been refused `PORT_UNSUPPORTED`, which bypassed the allowlist. It also fed the room map's connection read, so it showed a refused or unplugged port as ONLINE. `failed_connect_status` in `device_connection.rs` builds every failure status and has no way to set a port name, and `apply_mode_change` now requires `connected` as well, so neither side alone can reopen the hole. The LED test pattern needed the second guard most: with no output available it sends `targets: []`, which the legacy rule reads as "USB required", and a test skips the USB gate — so only the plan stood between a stale name and the worker.
- **macOS exposes every USB adapter under two paths, and only one of them works.** `/dev/cu.*` is the call-out device and is correct; its `/dev/tty.*` sibling is a blocking terminal device that waits on DCD, and CH340/FTDI/CP2102/Arduino boards never assert it — so the `tty.*` port opens successfully and then stalls, producing "Connect and verify: Pass" followed by a handshake timeout. Real incident, 2026-04-26. All `/dev/tty.*` paths are filtered, including `usbmodem*`, because the `cu.*` sibling always exists. The filter used to cover only the listing: connect looked names up in the raw inventory, where the `tty.*` sibling carries the same allowlisted VID:PID, so a stale or directly invoked name still opened it. Connect and the health check now refuse an enumerated `tty.*` path with `PORT_UNSUPPORTED` and name the `cu.*` path in `details`, rather than silently opening the sibling — the caller asked for a path, and quietly substituting another would hide the stale value instead of surfacing it. The filter stays macOS-only; no other platform names a serial device `/dev/tty.<name>`.
- **A test pattern must use the same output settings as everything else** — chip type, firmware profile, colour correction, and colour order. Bypassing them means the test lights nothing, or the wrong colours, on exactly the hardware it exists to verify. This shipped broken once.
  There is one test engine, `start_led_test_pattern`, and everything that lights a strip to look at it goes through it: LED Setup, Blink and the colour-order question on the strip's page. LED Setup once called a separate calibration command that read a cached "connected" flag and returned "started" without building a frame, while the page showed output as active. An "output active" indicator must come from a sink that actually sent.
  **A test can name the lights it borrows** (`lights` in the payload). Without names it lights the strip the mode is for, which with two strips is not always the one whose page is open. The named strips run beside each other, each with its own saved layout, protocol and colour order (`StripSet::only`); a layout in the payload is the first strip's, wherever Hue is named. A test of Hue alone is sized by the saved layout. The others are painted black and keep their sessions (`hold_others`), under a test on a WLED device or on the screen alone too, so the mode comes back without a board starting anew. A strip that is off is not lit by its name: it is out of the set, and a test that names no other runs on the screen. A named strip with no layout anywhere is `LED_TEST_PATTERN_NO_CALIBRATION`: it never takes the first strip's, which has another length. A WLED device beside a named USB strip is not held dark: the mode stops sending to it, and it shows what it shows by itself.
  **Blink is a short test** (`blink_light`, `lighting_mode/blink.rs`): three beats of white on one named strip, over whatever runs. A strip without a layout gets sixty LEDs along one edge, a WLED device its own count, since a blink is the first thing a new strip does. A strip that is off or not connected, or a WLED device that has stopped answering, is `LIGHT_NOT_REACHED` before anything is stopped, and a start that fails brings back the mode it stopped. The beats are written into the running test's pattern, so the worker starts once. A choice, an unplug or a lock ends the test as it ends any other, and another test that starts over the blink keeps its run number, so the blink paints and stops only while the pattern is still the one it wrote last. A picture of the preview is `LIGHT_BUSY` from its press on, asked before the blink queues behind the bridge it may wait for, and so is a blink that a picture or a test cut short. The window asks for it by the strip's id, from its page and from the room map alike. A strip that is switched off holds no port, so there is nothing to blink it through.
  **One exception: `channelProbe` pins the identity colour order.** It lights a single wire slot pure red, green or blue so the user can report which colour that slot shows, and the answer is only meaningful when nothing reorders the slots — under a saved order the probe would confirm the saved order instead of measuring the firmware. Only the order is overridden (set on the test config, and hydration is caller-wins); chip type, profile and correction still apply. A slot above 2 is refused with `LED_TEST_PATTERN_INVALID_PARAMS`.
- **Every serial encoder corrects pixels through one `EncoderPlan`** (`led_output/correction.rs`), built from the colour correction when a `SerialSink` is constructed and once per Solid write — never per frame, because a gamma other than 2.2 costs about 3,000 `powf`s to tabulate. When the correction moves the worker builds one plan and every running sink takes it over (`SerialSink::follow`, `CorrectedWledSink::follow`), each keeping its own colour order. The order is patched in place (`SerialSink::set_color_order`), which touches nothing else in the plan. Before the plan existed each encoder derived its own corrections, and the default one (LumaSync v1 + WS2812B) quietly hardcoded gamma 2.2, so the gamma sliders did nothing on the most common setup. A new per-pixel stage belongs in the plan, not in one encoder.
- **Adalight carries no brightness, so the host scales the pixels.** Third-party Adalight firmware has no brightness input, so the encoder dims the corrected light by brightness before the bytes are rounded, the same way `CorrectedWledSink` does. Only LumaSync v1 frames carry a brightness byte. The slider used to do nothing under Adalight.
- **An absent `firmwareProfile` is LumaSync v1**, in Rust (`unwrap_or_default()`) and on the strip's page. A strip saved before new strips were started on Adalight has none and may be lit by exactly that, so nothing fills it in later ("A new strip's firmware", above). A profile that disagrees with what the controller answers is shown as a mismatch, never switched.
- **The frame budget sizes pixels by what the encoder actually writes, not by the chip type.** `WirePixelLayout::for_output` decides both the encoder dispatch and the serial budget. SK6812 under Adalight is sent as 3-byte pixels, because Adalight has no RGBW frame, and sizing it at 4 bytes held it a quarter below the frame rate the link can carry.
- **A saved serial strip and a saved WLED strip are mutually exclusive, and the write that binds a new one drops the other (`stripWrites.ts`).** Rust drives several strips at once, but never a WLED device beside one (`OtherTransport` above), and the user's own connect lets the other go. If both were on in the file, the launch would connect both — the WLED device first, the strip after its 2 s settle (`BOOTLOADER_SETTLE_DELAY_MS`) — and the user would see a "connected" strip receiving nothing while the device lit. Two that are saved already are the exception, from a file that held both and from a connect that went from one to the other: the one that is switched off stays, reads "Off", and is not connected until the user does it.
- **A WLED restore probes before it connects, because `connect_wled_sink` cannot fail for an absent device.** `WledUdpSink::start()` binds a local `0.0.0.0:0` socket and never contacts the bridge, so a blind restore reports `WLED_CONNECT_OK` for a device that is powered off. `bring_wled_back` asks `/json/info` first and only registers the sink once the device has answered. `test_wled_bridge` would prove reachability too, but it sends a red-ramp frame — not something to do to someone's lights at every launch.
- **The room map is currently Hue-only.** `src/shared/contracts/roomMap.ts` models positions and room dimensions, and `commands/hue/hue_config.rs` resolves its zones and Hue lights for the stream — but no serial or WLED sink reads any of it. Placement does not yet affect what a USB strip is sent.
- **Every connection controller follows one registry, so a pair in one mount is never invisible to the others.** `useDeviceConnection` is instantiated separately per caller, each with its own controller; before a shared source, a pair completed in `DevicesPage.tsx` left the Lights surface believing USB was still offline until a WebView reload. The controllers now take the connected port from the local-output store (`registryFollower.ts`), which Rust's announcements keep current, so nothing has to be broadcast between them. `connectionEvents.ts` is left carrying one thing: that the user connected a strip (the LED Setup nudge, and `usb` among the outputs). Rust's own reconnects emit nothing there. The store shares *state* only, not the *work* each mount does to get there.
- **`useDeviceConnection` is mounted twice, each with its own controller instance:** `App.tsx` (the lights every surface lists) and `DevicesPage.tsx` (the pair UI). Neither reconnects anything: Rust does (above). Both used to try the saved port at launch, and the loser's failed open was recorded against a strip that was fine. Two connects of one port that still meet — Rust's reconnect while the user presses Connect — share one attempt ("One attempt per port", above). Each mount still runs its own port scan, once: a controller is built only after the saved port is read, where it used to be built, torn down and built again when the read landed, scanning and reading the registry twice on every visit to Devices. Collapsing the two mounts to one controller remains untaken.
- **What the firmware says of itself is in the registry, and a health check's newer answer goes over it.** The strip page's firmware row compares the saved profile with the PONG of the port's last connect (`SerialOutputStatus.firmware`), whoever made that connect, until a health check of that port asks again (`useAdvertisedFirmware`, over the `firmwareProfileEvents` bus). Every strip's page is mounted at once, so a check's answer and its result (`healthChecks`) are kept by port. It used to be broadcast by the controller that connected; a strip Rust connects at launch has no such controller.

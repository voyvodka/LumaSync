# USB serial and network output

The output sinks other than Hue: USB LED controllers over serial, and WLED devices over UDP.
Implementation in `src-tauri/src/commands/` — `device_connection.rs`, `led_sink.rs`,
`led_output/` (wire format, colour pipeline, encoders, serial writer, `SerialSink`), `wled_sink.rs`,
`device_handshake.rs`.

The serial wire format itself — data frames, pixel layouts, the handshake, and what the planned
firmware adds — is specified in [`serial-protocol.md`](serial-protocol.md). This file holds the
decisions around it.

## Decisions

**USB serial is gated by a 12-entry VID/PID allowlist.** `SUPPORTED_USB_DEVICE_ALLOWLIST` in
`commands/device_connection.rs`, which is `BOARDS` of the driver crate (`crates/lights/src/drivers/lumasync.rs`): CH340, FTDI FT232R, CP2102, Arduino Uno R3+, Arduino Uno (early),
PL2303, CH341, CP2105, FT232H, the ESP32-S3 and C3's own USB, CH9102, Raspberry Pi Pico. Every port is enumerated and
returned with `isSupported` so the user can see what was found; connecting to anything outside the list is refused with
`PORT_UNSUPPORTED`, unless the user said that it is their strip (below). An id joins the list when its maker says what
it is: `303A:1001` stands in Espressif's esptool, `1A86:55D4` in WCH's own Linux driver, `2E8A:000A` in Raspberry Pi's
list of USB ids. No strip was driven by the last three yet.

The allowlist exists because a serial port is not self-describing — opening an arbitrary one and
writing LED frames at 115200 means writing to whatever the user has plugged in. Showing every port
but refusing to open the unknown ones is the compromise between discoverability and not driving a
stranger's device.

**A board nobody knows is asked about.** Many controllers have an id no list holds, and "not supported" ended there.
"Not in the list?" names each such USB board with one button, and one question: is this your strip? The yes opens it and
is saved in the strip's own row, as `allowedBoard` beside its port (`commands/allowed_boards.rs`), and nowhere else. So
it goes with the strip's device: a strip that is forgotten or given another device takes it back.

- *It is for that very board.* `add_light` and `replace_light` carry the board the question was about (`allowBoard`),
  and what is on the port as it is opened is held against it: with another one there by now, a known one included,
  nothing is opened. By its USB id and serial number it is known in every socket.
- *One without a number of its own* cannot be told from another of its make, a printer's twin say, so it is allowed at
  its strip's port alone, and in the socket Rust listed it in (`location`) where the system names one: Linux gives a port
  name to whichever board comes up first, so after a restart the twin can have the strip's. In another socket the user is
  asked again. The same can happen where a restart numbers the USB buses anew. What counts as a number is
  `Plug::own_serial`'s: Windows makes up a digit for a board without one, and some makers print "0001".
- *It is for USB boards alone.* A Bluetooth port, a port of the computer's own and one of an unknown kind never ask for
  a yes, whatever a settings file says: a Bluetooth port takes the open and every byte, and lights nothing.
- *There is one rule.* `listed_ports` takes the saved yeses beside the allowlist, and the list, the connect, the health
  check and the port watcher all read it. A yes counts only in a row that is read as a strip on a port, since no list
  shows any other. An older build ignores the field and refuses the board as it always did.

**DTR and RTS are raised for a chip with USB of its own.** Its firmware reads nothing while DTR is low, and Windows
opens a port with both lines low. Behind a USB-to-serial chip a high DTR resets the board, so those are opened as they
always were. The known boards say which kind they are (`Usb::dtr`); a board nobody knows is taken for the first. macOS
and Linux raise both lines for every port by themselves, and nothing is changed there. `open_port` is the one place, for
the connect and the writer alike. It opens first and looks for what is on the port after: a pulled strip is tried again
and again, and a listing before each try held every other open up.

**On hardware, look at the lines first.** No board of the three new ids was driven yet. RTS goes up right after DTR
because an ESP32's own USB reads the pair: RTS alone is a reset, DTR alone asks for the boot loader. A
board that stays silent on Windows and runs on macOS or Linux, or that restarts as its port opens, is a matter of these
two lines and their order.

**A port name reaches `open()` only through the listing, and output only through a connection.**
`admit_port` (`device_connection.rs`) is the single gate for every connect and for
`run_serial_health_check`: it admits a name only when `list_serial_ports` would show it with
`isSupported`, so a name a file holds, or one sent over IPC with a health check, gets
no further than the listing would let it. On the output side, `apply_mode_change` builds a serial plan only
from a status that is `connected`; a name alone was never admitted, and opening it would bypass the
allowlist. A registered WLED sink is still the "usb" channel with no serial connection at all. The
enumeration and open behind both connect and the health check sit behind `SerialPortIo`, which hands
back the settled handle for the PING, so the tests drive the gate with a synthetic inventory, see
every attempted open, and script what the device answers.

**Read the constant. Never hardcode the list elsewhere.** A second copy is a second thing to keep
in sync, and the failure is silent: a device works in one code path and is rejected in another.
The one mirror that exists, `SUPPORTED_CONTROLLER_IDS` in `device.ts`, is held to it entry by
entry and in order by `verify:shell-contracts`,
so adding a chip touches `BOARDS` and the mirror, and a half-done edit fails CI instead of a user.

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
firmware profile, the chip, the speed, the white tone and the tape from the saved strip, or from the mode, to the
encoder, the send budget and the port, so none of them can be asked with another strip's. Its speed is
the effective one (`contracts-and-state.md`, "A strip's saved speed"). `LedOutputBridge::set_speed` tells
the port before the first frame of every run, as its ports are opened, and before a Solid write. The serial writer keeps a speed for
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
`port_gate.rs` gives each port name one turn at a time: a connect holds it from the open to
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

**A port is a strip's or a kit's, never both.** `PortHold` in the same file is held from before a port is
opened until it is closed, by connect, by the health check and by the writer's thread. A kit, a serial light
of another brand, is let in only while no strip holds it, is connected on it or names it
([`light-host.md`](light-host.md), "Who owns a port").

**Which strips are driven is resolved once per apply: `resolve_strips` → `StripSet`
(`lighting_mode/strip_set.rs`).** It matches the registry's connected outputs, in connect order, to
the saved `ledStrips` — a port by name, a WLED device by its address alone, as binding the same
device again keeps its place whatever port or LED count its saved sink carries. Every connected
output is driven whose strip is on, or that has none (a port connected before a strip was saved for it is
driven as it always was). A saved strip that is off is left out as `Disabled` before anything else is asked, also
when it is the only one there: it used to be lit then, since a mode went to the earliest output whatever its
switch said. One that matches no connected output is left out as
`NotConnected`, and a second one on a port already taken as `DuplicateTransport`. The mode is for
one of them (`payload_index`), and so are what is set on the screen, a scene and a test that names no light: the saved primary — the
first enabled saved strip, the one every setting with no strip named applies to — when it is connected and laid out,
else the earliest connected of those that are on and laid out, so a setup whose primary is unplugged still lights the
strip that is there, and one whose primary has no layout still shows a test. With no layout on any it is the
primary, or the earliest. Another strip takes the mode with its
own layout, profile, chip and colour order (`stand_in`, stamped by `stamp_stand_in` ahead of every hydration). A stand-in with no layout is marked (`unplaced`), and the saved one is not read for it: that is
the primary's, and it would be written at the primary's length. `primary()` is that strip's output. Before, the earliest connected took the mode whatever was saved, and with two
connected the first port in could be sent the other strip's layout. Every mode also drives the
strips saved beside it, on a cable or on a WLED device alike, laid out or not (`fan_out`); a connected port
no strip names is not driven beside it. Each runs
from its own saved layout, profile, chip and colour order, and the one top-level colour correction;
a strip's own copy of the correction is not read yet. A test pattern that names no lights and what is set on the
screen stay on the mode's strip alone. The
runtime owner keeps one record per strip (`StripRecords`, `strip_records.rs`) that says what became
of it: running, refused (asked for beside the mode's strip and not started), ended (the last run lit
it, for an Off to paint black), held (painted black, its session kept warm, or a WLED device kept black) or idle (only its session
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
  each on a thread that only opens (a port whose writer has failed since is closed first and counts among them); the packet is queued once the port is there, so one that opens too late never
  shows an old colour. Then there is one wait for all: until the last settle, the longest packet and
  `CONFIRM_SLACK`.
- A write that fails at once is tried again over a port opened anew, as a dead session after a replug needs. Its
  packet is made anew too: one that went on to a strip's old end can have failed for its length alone. One
  that is only late is not: its packet may still go out, and to open the port would reset the board under it. A
  strip that was late is not waited for again until a write of its own is through (`Late::Still`). It still gets
  the newest packet, so it shows the right colour if it wakes up.
- Only the mode's own strip fails the mode, and the strips that had the colour by then are painted black
  (`StripRecords::take_back`). A strip beside it that fails is refused with its code, and its row reads
  `blocked`, `fault`; `retry_light`, its next connect or the next choice tries it again. The port of one that was
  late at a start is closed, or the next try would find it held.
- A worker's ports are opened the same way before it starts (`open_all`), since it writes its first frame from the
  thread that holds the runtime lock: a driver that hung there kept the next mode, and an Off, waiting for as long
  as it liked. A strip beside the mode's that is late is refused, as in a solid colour. The mode's own being late
  fails the start, which then goes to another strip; the ports that did open are kept for it (`StripRecords::opened`).
- A release queues every black frame, waits for them together, then closes all ports with one wait for their
  writers.
- Each strip has a hold of its own (`SolidHold`). A hold that opens a port anew does it outside the lock a
  retune publishes under, so a driver that hangs there keeps neither a drag nor the next mode waiting.

**A new strip's firmware.** No LumaSync firmware is published, and most ready-made controllers and
sketches run Adalight, which cannot answer the handshake. New strips used to start on LumaSync v1, so
the common controller stayed dark on its first blink, with the reason third in a list. A strip added
now starts on what its controller says it runs, and on Adalight when it says nothing
(`add_light`); the strip's page says so in one line under Firmware until
the strip lights or the user picks another (`state/assumedFirmware.ts`, for the session). Silence is
only taken as an answer after 2 s of PINGs (`NEW_STRIP_HANDSHAKE_WINDOW`), so a board that resets on
the open and boots slowly is still heard; one slower than that shows as a firmware mismatch at its next
connect. A port that fails while it is asked has said nothing either way, so that connect fails and no
strip is made of it; the next Add asks again (`Asking::NewStrip`). The add is finished even when the user
left Devices before the port answered. A strip that is given another controller keeps what it ran on when that one
says nothing, also after a time on a WLED device (`replace_light`). Because Adalight never answers, the page's health check counts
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
What a leave means for the outputs is Rust's to decide: the window shows the reason the lighting snapshot carries.
**One WLED device at a time.** Cables and a WLED device run beside each other, but the registry holds one device, with
one probe and one restore. So a device that is switched on by its id switches another one off
(`one_wled_at_a_time` in `lights/switch.rs`, the one function that says so), and of two in one choice the first stays.

`add_light` and `replace_light` go by this rule and let nothing else go.
The window lets go of nothing by itself. It used to: after each connect every other local output was disconnected
and a write put the new device on the strip that was on, so a second strip took the first one's row, layout and
name, and a WLED device deleted the strips. A light is now added or given another device by its command alone
(`contracts-and-state.md`, "A light is added from what was found"), every row stays, and the window
asks before a light that is added switches others off (`givesWay` in `features/setup/`).
Letting go of a port (`disconnect_serial_with`) marks the entry first (so no mode applied meanwhile plans the port again),
takes `usb` out of a running mode the way an unplug does (session only), paints the strip black if
the mode was lighting it — stopping only stops writing, and a Solid colour would stay lit on a strip
the user let go of — then closes the writer; if the lighting would not let go, the entry is put back
and the caller is told (`NotLetGo::StillLit`).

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

**Nothing in the app says that a WLED device got a frame.** A returning `send_to` proves nothing about
delivery. A WLED device had a test of its own, which sent one red ramp and read `live` back to say so; Blink
is what every light is tried with now, and the user sees it. Whoever builds such a check again has to ask the
device (`/json/info`, `live` and `udpport`): the first one called a wrong port or disabled realtime a pass.

**A WLED device is found by an mDNS browse or by the IP the user types.** A round of the
search (`browse_wled_devices`, `wled_discovery.rs`) listens for `_wled._tcp` adverts for 2.5 s and asks each advertised device for
`/json/info`: at most 32 devices, and only at a local network address, since anything on the LAN can
advertise and naming a public address would have the app fetch from it unasked. It attaches to the
shared registry in `network/mdns.rs`, as the Hue browse does — a second mDNS daemon in the process
makes one responder silently miss replies on macOS. `find_light_at` asks the one address
typed, for a network that drops multicast. The search runs while the
list that adds a light is open (`useLightSearch` asks for it every 20 s, and Rust ends it 30 s after the last time), so what
turns up later joins the list and there is nothing to press. The page says what to do when nothing is found,
that no search is possible here, or that it did not run, and only then Search again. A strip whose device does not
answer offers the address row on its own page, since a router can give it another one: after a try that failed,
and while its probes stay unanswered, since a send over UDP never unbinds a device that moved. A device whose
first send failed beside a cable, as after a wake before the network has a route, is asked for once more with the
first probe it answers (`Probes::tell`).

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

**Every frame has the length of the strip.** A strip keeps what it was sent last, LED by LED, so with a layout
shorter than the strip the LEDs past its end went on showing whatever had lit them: an older layout, the effect
of a WLED device, a test. So the LEDs no light falls on are in every frame, black, the first one included. There
is no frame of its own that paints them: the writer keeps only the newest packet, and one sent once can be
replaced before it goes out.

How long that is, `StripRun::of` (`models/strip_tape.rs`) decides for everything that is sent:

| Count | Is | Used for |
|---|---|---|
| lit | what the layout uses and a second lap adds, all of a strip that lies to and fro; without one 300, or what a WLED device counts, all in one colour | a Solid colour, the frame |
| said | the larger of lit and the `leds` of the strip's saved `tape` | the notice that a WLED device has another count |
| length | the larger of said and what a WLED device counts | the frame (for WLED see below), its time on the wire, the beat and the rate of the capture |

- *The black is added behind the last colour stage*, in the packet encoder and in `CorrectedWledSink`, so the
  lit LEDs keep every byte they had and no stage before it knows of the rest. The buffers are the ones that are
  kept from frame to frame.
- *`StripWire` carries the tape*, as it does the speed and the white tone, so Ambilight, an effect, Solid and
  its retune and resend, a test, Off, a release and a strip held dark all have it, on the mode's strip and on
  those beside it, with no count of their own.
- *A frame costs what it is long.* A strip of 180 LEDs with 104 in its layout runs at the pace of 180. Short
  frames with a full one now and then would be faster, but many Adalight sketches read a fixed number of LEDs,
  and a short frame could garble them.
- *Without a tape* a strip on a port is as long as its layout, and what is sent to it is what always was. A WLED
  device counts its own LEDs, so its frames go on to its end with nothing saved, while that costs no datagram.

**What a WLED device keeps is less, so its end is not sent for ever.** WLED turns the whole device black as it
goes over to realtime (`realtimeLock`), so an older layout or its own effect leaves nothing behind there. Old light
past the layout can only come from within one session, when a mode, a test or a shorter layout follows another
before the two seconds are over that WLED waits for the next frame. `CorrectedWledSink` therefore sends:

- to the end of the *said* strip, always: one length for a strip the user has measured.
- on to the device's end while the datagrams of that have room, 480 LEDs in each for DDP and 490 in the one DRGB
  has. A longer frame would be two DNRGB datagrams in place of one DRGB, and a DDP device of 8,192 LEDs behind a
  layout of 104 would take 18 in place of one, for every frame.
- to the device's end whatever it costs with the first three frames of a run, or after the count of lit LEDs
  changed, and with the frame that turns the strip dark. Three, since a datagram that is lost is not sent again.
  A Solid that is held has had them, so a step of a colour drag, which is a sink of its own, goes no further than
  one datagram.

**How a strip is laid.** Once round the screen by its layout, unless its tape says more. `led_laps.rs` works the LEDs
out for the light and `strips/model/stripLaps.ts` for what is drawn; `stripLaps.parity.json` holds the two together.
With once round every byte is what it was.

- *Twice round, `laps: 2`*: the LEDs past the layout light a second lap just inside the first, and only what is past
  that too is dark. Each lit edge has `round(0.024 × density)` fewer LEDs, 12 mm at each end, and never less than one
  fewer. So the density is part of the light with a second lap, and only then.
  - With four lit edges and no gap it goes on the same way from the same place. Where an edge is dark or the stand
    leaves a gap a tape in one piece cannot go on: it would carry its LEDs across what has none, and every one after it
    would be off by as many. It turns and comes back.
  - Each lap reads the picture for itself, one behind the other, so an LED shows what is beside it on the screen. An
    effect's place along the strip is counted for each lap, the way the first goes (`Lap::along`), or what runs round
    would show at two places at once.
  - The scene stage sees an open chain (`strip_topology_for`): the last LED is somewhere on the second lap, not beside
    the first one, and would lend that its colour.
- *To and fro, `rows`*: all of the strip lies across the back of the screen in lines as long as each other. It begins at
  the corner the layout's first LED is nearest to and leaves it the way the layout does, so the first LED and the
  direction, which every strip has already, say all there is to say: from the top left clockwise the lines run across,
  counter-clockwise up and down. Fewer lines than asked for come out where the last ones would have no LED.
  - Each LED reads the picture round its own place (`Reads::Points`), about as far as the next one is off, and not an
    edge. The guide of LED Setup is painted by those places too, with the two ends of every line marked.
- *Away from the screen* a strip is read by its place in the room (`strip_in_room.rs`; `picture-quality.md`, "A strip
  away from the screen"). A test and an effect go by its layout there too: they are drawn round the screen.

A painting is held by shares of the light, so its stretches lie on the LEDs of either way; the bar and the band in the
room show the laps' sides, or the lines, in the order of the wire.

The DDP datagrams with nothing but black go first, so the push flag, which shows the frame, is on one that carries
light: a lost tail costs the tail and not the picture.

**A total that is lowered leaves no old light either: each port remembers how far it was lit** (`PortReach`,
`led_output/serial.rs`). Nobody says that a strip got a shorter layout, so there is no tape that would cover the
rest.

- Every packet given to a port's writer raises its reach to the length of the strip it is for. A run whose strip
  is shorter pads each frame up to the reach until the writer has *written* three such frames; then the reach is
  the new length and the frames are short again. Three, since a frame can be garbled on the wire and the link says
  nothing of it. It is no more than that, so a total that was typed as 1000 by mistake does not slow the strip
  down for the session.
- *A padded frame that fails to be written takes the reach down to the strip's length at once.* A port whose
  write takes no 4096 LEDs in time took none of the frames after that number was corrected either, since they
  were as long, and the strip stayed dark until the app was started again. The price is old light that may stay
  past the end where the failure had another cause.
- *Given, not written*, raises it: an Off can come while the long frame before it is still on its way. And a
  frame that is written lowers it no further than what the one waiting behind it needs.
- *Nothing waits for it,* and a write that fails is the failure it always was. The start queues its first frame
  and goes on, also on a port that settles; the frame that replaces it is as long. A write that is waited for,
  a Solid colour or a black frame, is one of the three like any other.
- It is kept beside the port's speed and not with its writer, so a port that is closed and opened again keeps
  it. The frame path reads it with one atomic load.
- It is not kept across a start of the app. A quit after an Off leaves nothing lit. A quit while a mode runs, like
  a crash, leaves the strip as it was and forgets the reach: where the layout is shortened before anything is
  shown again, the old light can stay past its end until the strip loses power.

**Nothing makes the layout and the panel's length agree, so the sink says so once.** The layout comes from LED
Setup and the panel has its own configuration, and the two are authored independently — newly easy to get wrong
now that a WLED-only setup is reachable without a strip. Both failure directions are silent: DDP writes what it
is given and the panel ignores anything past its end, so a layout that is too long never lights its tail, while
one that is too short leaves the rest of the strip dark. What is compared is the count *said* above and not the
frame, which can go on past it in black: a user who has said that the strip is longer than its layout is
told nothing, and one whose layout is simply too short is. The same comparison gives the window its notice
(`wled_frame_advisory`). `WledUdpSink` compares the two on the first frame of each session and logs
`WLED_LENGTH_MISMATCH`. Once per `start()`, not per frame — at 20 Hz the per-frame version is 1 200 identical
lines a minute, which is the same as not reporting it — and re-armed on `stop()`, because either side may change
between sessions. A panel reporting `0` is reporting "unknown" and is not treated as a mismatch.

**Opening a port needs a 2 s settle delay before the handshake.** `BOOTLOADER_SETTLE_DELAY_MS` in
`commands/device_connection.rs`. Opening the port asserts DTR (on Windows for a chip with USB of its own alone, see above), which triggers the AVR
auto-reset on Arduino-style boards; the bootloader owns the bus for ~1.5–2 s before jumping to the sketch, and a
PING sent inside that window is a guaranteed `SERIAL_HEALTH_HANDSHAKE_TIMEOUT`. The delay must run
inside `spawn_blocking` — on the IPC dispatcher thread it froze the whole app for ~4 s during Run
Health Check (observed on v1.5.0-rc). Cost is +2 s per connect and per health check, accepted: the
alternative is a guaranteed handshake failure on every Arduino-class board. The frontend never bounds
that await (`addLight.ts`, `useSerialPorts.ts`): a client-side timeout would race a settle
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
but off. For WLED the black frame covers the realtime window (its device is not made to wait for a cable, which
can take most of the two seconds a sleep allows: `LeftWled`) and `power_off_wled`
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
under its lock before it writes, so a resend can never follow it with the old ones. A cable's hold is created
only after its first write succeeded; a WLED device's before the send, since the send waits for cables that may take
seconds to open, and it is dropped if the run fails. `stop_previous` drops
it first, joining the thread before whatever the next mode writes (see Off above). It sits outside
the worker, so the per-frame budget does not apply to it. JSON's `/json/state` colour was the
alternative and was not taken: it bypasses the host-side correction, is per segment where realtime
is not, and overwrites the device's own effect and brightness. If LumaSync quits or crashes the
device reverts within its timeout, as it does after streaming.

**Under Solid a light can have a colour of its own, whole or in stretches** (`solid.painted`; how it is kept and what a
request says of it is in `contracts-and-state.md`). A stretch is a part of the light's length and no list of LEDs, so
another LED count keeps the picture: a third stays a third. It starts at the first LED on the wire, so nothing moves
with another start corner in LED Setup, for the strip did not move. An LED belongs to the stretch its middle is in.
- A strip is painted under its row's id. The one the mode is for carries it too (`LightingModeConfig::strip_id`, stamped
  beside its hardware), or a user with one strip would see nothing. It is no part of what a run is compared by. A new
  strip gets no id that a painting still names (`new_strip_id`): a strip that was forgotten leaves its entry, since a
  scene may hold it. One added on the port of a drawing in the room is taken for the strip that was there, and has
  its id and its colours back. While Solid runs a strip that became another light is applied anew
  (`drives_strips_of`), so that the wire and the room name the same one.
- Every way a colour goes out asks the same place (`Laid::shown`): the start, each step of a drag, black, and the hold,
  or a strip fell back to the colour of all after half a second.
- `share` is a part of the light and not of the code, where 30 % would come to 7 after the gamma. A v1 frame has one
  brightness byte, which the firmware multiplies in once more, so with any share under 100 the frame says full and the
  pixels take all of it (`encode_lights`).
- A strip without a layout has no ends that anybody told, so only a stretch from end to end counts. Its limit in current
  stays, and the share is taken after it, as the brightness is.
- With nothing painted the calls are those from before, byte for byte.

**Forgetting a WLED device is an unplug that also forgets.** There was no way to let go of a WLED
device at all, and once the discovery list was gone the page showed only the launch's restore note.
A saved device keeps its page, with Forget behind a confirmation there; it goes by the light's id
(`forget_light`, `contracts-and-state.md`), as a strip does, and ends in `let_go_of_wled` (`wled_discovery.rs`),
which leaves the file alone. When that device is the bound "usb" sink, the binding goes first and the mode moves onto what
is left; with nothing left the transaction takes `usb` out of the session's selection (`drop_local_output`) —
the mode keeps running on Hue, or ends if the device was its only output. One the lighting will not let go of is
bound again. `lastOutputTargets` keeps `usb` while another strip is on. With the last one that was on it goes, since
the strips are off then; the next one the user connects brings it back, as every connect of the user's does. A device no mode lights is asked nothing; one that was lit
is painted black and switched off, as after any leave.

## Gotchas

- **Opening a serial port toggles DTR, which resets many boards.** Reconnecting on every mode change makes an Arduino-class controller reboot each time, so a cached session is deliberately preserved across mode changes — the log line `cached serial sessions preserved to avoid DTR-reset cycle` is that working as intended, not a leak. That preservation is scoped to the *same* port only: `StripRecords::release_others` (`lighting_mode/strip_records.rs`) takes the ports the next run holds, several when strips run side by side, and releases via `output_bridge.disconnect_session` each previous port that is not among them, so switching away from a port does not hold its OS handle open until the app quits.
- **The output path settles too, because connect drops its handle.** A connect opens, waits `BOOTLOADER_SETTLE_DELAY_MS`, PINGs on that same handle (`serial-protocol.md` §1.5), and drops it (`drop(handle)` in `connect_port_blocking`). So the first frame reopens the port through `SerialLedPacketSender`'s factory, which is a *second* DTR assert and a second auto-reset; the session cache above only protects frame 2 onward. Frame 1 is the one the user is watching, so the same settle runs after any newly opened output handle — once per session, never per frame; per frame it would put the capture-to-output path forty times over budget. The open stays on the caller, so a port that will not open still fails that send with `LED_OUTPUT_PORT_OPEN_FAILED`, but the settle is the writer's: the session's `ready_at` holds its first byte back, and the caller returns at once. It used to be a `sleep` run by the caller under the sessions lock, which froze every other port's sends for 2 s while one opened — fatal with more than one strip — and charged the worker's first frame 2 s of send cost. Frames queued meanwhile collapse into the latest-wins slot; `send_and_wait` starts its time budget at `ready_at`; dropping the session cuts the wait short and lets the port go at once. Two consequences to read a report against: the worker's first frame now costs microseconds, so the quality controller starts at its base interval instead of seeding its average with 2 s and throttling the first frames; and the open itself is still on the caller, but no longer under the sessions lock: the caller marks the port as opening, lets go, opens, and takes the lock back to file the writer (`ensure_open` in `led_output/serial.rs`). A CH340 or FTDI open takes over 100 ms, and with two strips the other port's frames used to wait behind it on every reconnect; now only callers for the same port wait, on a condvar, and they share the one open. A disconnect that lands mid-open is remembered, and what the open returns is closed instead of filed. Latest-wins also means two `send_and_wait` calls on one port inside one settle both resolve `Ok` with only the second packet written; mode transitions stop the previous output before a Solid write, so nothing issues two today.
- **macOS phantom serial endpoints accept `open()` and `write()` and go nowhere.** `/dev/cu.Bluetooth-Incoming-Port` and similar route to nothing — every frame "succeeds" at 20 Hz while the strip stays dark, which a user reads as a crash. This is why the allowlist rejects up front instead of trying and failing.
- **A failed connect must not leave its port name in the connection status.** `SerialConnectionStatus.port_name` is the port that was opened, and is `None` whenever `connected` is false. The refused name goes in `status.details` (`port="…"`). It used to be echoed back, and that did two kinds of damage. `apply_mode_change` (`lighting_mode/transition.rs`) planned USB output from `port_name` even while `connected` was false, so the next Solid or Ambilight start opened and wrote to a port that had just been refused `PORT_UNSUPPORTED`, which bypassed the allowlist. It also fed the room map's connection read, so it showed a refused or unplugged port as ONLINE. `failed_connect_status` in `device_connection.rs` builds every failure status and has no way to set a port name, and `apply_mode_change` now requires `connected` as well, so neither side alone can reopen the hole. The LED test pattern needed the second guard most: with no output available it sends `targets: []`, which the legacy rule reads as "USB required", and a test skips the USB gate — so only the plan stood between a stale name and the worker.
- **macOS exposes every USB adapter under two paths, and only one of them works.** `/dev/cu.*` is the call-out device and is correct; its `/dev/tty.*` sibling is a blocking terminal device that waits on DCD, and CH340/FTDI/CP2102/Arduino boards never assert it — so the `tty.*` port opens successfully and then stalls, producing "Connect and verify: Pass" followed by a handshake timeout. Real incident, 2026-04-26. All `/dev/tty.*` paths are filtered, including `usbmodem*`, because the `cu.*` sibling always exists. The filter used to cover only the listing: connect looked names up in the raw inventory, where the `tty.*` sibling carries the same allowlisted VID:PID, so a stale or directly invoked name still opened it. Connect and the health check now refuse an enumerated `tty.*` path with `PORT_UNSUPPORTED` and name the `cu.*` path in `details`, rather than silently opening the sibling — the caller asked for a path, and quietly substituting another would hide the stale value instead of surfacing it. The filter stays macOS-only; no other platform names a serial device `/dev/tty.<name>`.
- **A test pattern must use the same output settings as everything else** — chip type, firmware profile, colour correction, and colour order. Bypassing them means the test lights nothing, or the wrong colours, on exactly the hardware it exists to verify. This shipped broken once.
  There is one test engine, `start_led_test_pattern`, and everything that lights a strip to look at it goes through it: LED Setup, Blink and the colour-order question on the strip's page. LED Setup once called a separate calibration command that read a cached "connected" flag and returned "started" without building a frame, while the page showed output as active. An "output active" indicator must come from a sink that actually sent.
  **A test can name the lights it borrows** (`lights` in the payload). Without names it lights the strip the mode is for, which with two strips is not always the one whose page is open. The named strips run beside each other, each with its own saved layout, protocol and colour order (`StripSet::only`); a layout in the payload is the first strip's, wherever Hue is named. A test of Hue alone is sized by the saved layout. The others are painted black and keep their sessions (`hold_others`), under a test on a WLED device or on the screen alone too, so the mode comes back without a board starting anew. A strip that is off is not lit by its name: it is out of the set, and a test that names no other runs on the screen. A named strip with no layout anywhere is `LED_TEST_PATTERN_NO_CALIBRATION`: it never takes the first strip's, which has another length. A WLED device beside a named strip is kept black by a thread of its own (`keep_others_dark`, `SolidHold::dark`): nothing more sent, it would leave realtime mode within seconds and show its own light in the middle of the test.
  **Blink is a short test** (`blink_light`, `lighting_mode/blink.rs`): three beats of white on one named strip, over whatever runs. A strip without a layout gets sixty LEDs along one edge, a WLED device its own count, since a blink is the first thing a new strip does. A strip that is off or not connected, or a WLED device that has stopped answering, is `LIGHT_NOT_REACHED` before anything is stopped, and a start that fails brings back the mode it stopped. The beats are written into the running test's pattern, so the worker starts once. A choice, an unplug or a lock ends the test as it ends any other, and another test that starts over the blink keeps its run number, so the blink paints and stops only while the pattern is still the one it wrote last. What is set on the screen is `LIGHT_BUSY` from its press on, asked before the blink queues behind the bridge it may wait for, and so is a blink that a picture or a test cut short. The window asks for it by the strip's id, from its page and from the room map alike. A strip that is switched off holds no port, so there is nothing to blink it through.
  **One exception: `channelProbe` pins the identity colour order.** It lights a single wire slot pure red, green or blue so the user can report which colour that slot shows, and the answer is only meaningful when nothing reorders the slots — under a saved order the probe would confirm the saved order instead of measuring the firmware. Only the order is overridden (set on the test config, and hydration is caller-wins); chip type, profile and correction still apply. A light with a thread of its own goes on sending in its own order, the one it was set or the one its driver knows (`Facts::order`), since another would open it anew for each question; the worker turns the colour round before that instead (`before_its_order`), so the same place on the wire is lit. A slot above 2 is refused with `LED_TEST_PATTERN_INVALID_PARAMS`.
- **Every serial encoder corrects pixels through one `EncoderPlan`** (`led_output/correction.rs`), built from the colour correction when a `SerialSink` is constructed and once per Solid write — never per frame, because a gamma other than 2.2 costs about 3,000 `powf`s to tabulate. When the correction moves the worker builds one plan and every running sink takes it over (`SerialSink::follow`, `CorrectedWledSink::follow`), each keeping its own colour order. The order is patched in place (`SerialSink::set_color_order`), which touches nothing else in the plan. Before the plan existed each encoder derived its own corrections, and the default one (LumaSync v1 + WS2812B) quietly hardcoded gamma 2.2, so the gamma sliders did nothing on the most common setup. A new per-pixel stage belongs in the plan, not in one encoder.
- **A strip without a layout is lit in one colour.** Every mode was refused for it, and Hue or another strip beside it stayed dark with it. It takes the mean of the followed screen under Ambilight, the colour of Solid, and is one light in an effect. A layout that cannot drive LEDs, one LED or counts that do not add up, counts as none. A test draws on LEDs that have a place, so it leaves such a strip out (`LED_TEST_PATTERN_NO_CALIBRATION` when it is the only one).
  *How many are sent:* 300 to a port, since a board says no count (`UNCOUNTED_LEDS`); a board with fewer lets the rest go by, as it hunts for the next header. A WLED device gets its own count. At 115 200 baud 300 LEDs take 79 ms, so such a strip runs at 12 frames a second; each strip has its own pace, and the others keep theirs.
  *What they draw:* all together 400 mA at most, by the 20 mA a colour of an LED `powerEstimate.ts` counts with (`UNCOUNTED_MA`), because the strip may hang on a USB port that gives 500. For 300 that is 2 % of white each, or 7 % of a pure red. A shorter strip draws less by as much as it is shorter: nobody knows. The limit is for each strip, so two on one hub without a supply of its own draw twice that, and dark LEDs add their own 0.5 to 1 mA each. A blink of such a strip keeps to it too (`white_of_uncounted`). The limit is on the light, and brightness dims what is left (`OutputStage::render_uncounted`), or the slider would do nothing above a few per cent. So few steps are rounded by eight neighbours that share them, for Solid too, and dimmed in the pixels under LumaSync v1 as well, with the frame's brightness at full: the firmware would round most of them away.
- **Adalight carries no brightness, so the host scales the pixels.** Third-party Adalight firmware has no brightness input, so the encoder dims the corrected light by brightness before the bytes are rounded, the same way `CorrectedWledSink` does. Only LumaSync v1 frames carry a brightness byte. The slider used to do nothing under Adalight.
- **An absent `firmwareProfile` is LumaSync v1**, in Rust (`unwrap_or_default()`) and on the strip's page. A strip saved before new strips were started on Adalight has none and may be lit by exactly that, so nothing fills it in later ("A new strip's firmware", above). A profile that disagrees with what the controller answers is shown as a mismatch, never switched.
- **The frame budget sizes pixels by what the encoder actually writes, not by the chip type.** `WirePixelLayout::for_output` decides both the encoder dispatch and the serial budget. SK6812 under Adalight is sent as 3-byte pixels, because Adalight has no RGBW frame, and sizing it at 4 bytes held it a quarter below the frame rate the link can carry.
- **A strip on a cable and one on WLED can be on together, and either can be the mode's own.** The first saved one that is on is, whatever its kind. The launch connects both, the WLED device first and the strip after its 2 s settle (`BOOTLOADER_SETTLE_DELAY_MS`), and whichever comes second joins the run (`TxKind::StripJoin`). Every end of a mode asks `ended_strips` for the device wherever it stood in the run: black alone lets it go back to its own light.
- **A WLED device is asked before it is bound, because binding cannot fail for an absent one.** `WledUdpSink::start()` binds a local `0.0.0.0:0` socket and never contacts the bridge, so a blind bind reports a device that is powered off as there. `try_wled` (the launch, a retry, a switch) and `open_wled` (adding) ask `/json/info` first and go on only once the device has answered. No frame is sent to find out: that is not something to do to someone's lights at every launch.
- **The room map is currently Hue-only.** `src/shared/contracts/roomMap.ts` models positions and room dimensions, and `commands/hue/hue_config.rs` resolves its zones and Hue lights for the stream — but no serial or WLED sink reads any of it. Placement does not yet affect what a USB strip is sent.
- **The window opens no port, and holds no word of its own on which one is open.** `useSerialPorts` lists what is plugged in and runs the health check; it is mounted by `App.tsx` and `DevicesPage.tsx`, and each mount lists once and then follows the port watcher. Which strip is connected is the light's row, and for the strip's page the registry too. Each mount used to have a connection controller of its own, with one "connected port" that a second strip had no place in. `lightAdded` carries one thing: that the user added a light or gave one another device (the LED Setup line, and what went off beside it). A launch or a replug says nothing there.
- **What the firmware says of itself is in the registry, and a health check's newer answer goes over it.** The strip page's firmware row compares the saved profile with the PONG of the port's last connect (`SerialOutputStatus.firmware`), whoever made that connect, until a health check of that port asks again (`useAdvertisedFirmware`, over the `firmwareProfileEvents` bus). Every strip's page is mounted at once, so a check's answer and its result (`healthChecks`) are kept by port. 

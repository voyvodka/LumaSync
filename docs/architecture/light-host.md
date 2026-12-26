# The host of the lights

`src-tauri/src/lights/host/` runs a light of a brand: its thread, its clock, its connection, and what has
to outlive the app. What a brand says and does is the crate `src-tauri/crates/lights`
([`light-brands/README.md`](light-brands/README.md)); its section "What the app's side has to keep" is the
contract this side keeps.

**No light of the app goes through it yet.** USB strips, WLED and Hue run as they did. The host stands
beside them, and nothing makes one outside the tests: no command, no setting, no saved key.

```
worker ──► StripOutput (serial, WLED) ........ the sinks and the writer there have always been
       └─► HostedOutput: beat + slot ──► thread of that light: Life, Lane, driver ──► net / cable
```

| File | Holds |
|---|---|
| `host/mod.rs` | `Host`: which lights there are, their wishes, the end |
| `slot.rs` | What a light's thread is told: newest picture, what is wanted, what came from the light |
| `light.rs` | The thread: does what `Life` and `Lane` say |
| `script.rs` | `Link`, what a driver's script talks through |
| `way.rs` | The way to a light behind one trait, and what several lights of one connection share |
| `net.rs`, `cable.rs` | The ways there are: UDP, TCP, HTTP and lines of JSON; a serial port |
| `journal.rs` | `lights-before.json` |
| `lighting_mode/worker/hosted.rs` | The worker's side |

## Decisions

### The slot

**The worker copies, rings and goes on.** One buffer goes round between the worker, the slot and the light's
thread, so a picture costs no allocation and no lock is held longer than a swap. A light that hangs is a slot
nobody empties.

- **A picture carries the number of its source, a wish the number of its request.** A slot takes a picture
  only while its light is wanted lit and the numbers match. So no colour follows an Off, whatever order the
  two come in, and switching one light on changes nothing for the others. An older wish is refused.
- A light that stays wanted keeps its picture until the new source has one. One that was wanted dark starts
  without: its last picture belongs to what was shown before. A dark that was over before the thread looked
  is none, and the picture stays: on a still screen the worker gives it once and would not give it again.
- A picture that replaces an unsent one keeps the jump that one carried.
- Nothing is done before the first wish, also when something is owed: at a launch the light is about to be lit,
  and put back first it would blink.

### The thread of a light

One thread for each light, raised like the worker's (`thread_priority`). It alone runs the light's scripts and
its beat. Serial and TCP writes block, and a light that takes five seconds takes them from itself.

- **Every wait is on the slot**, so whatever changes ends it: a wish, a picture, an answer. A script notices at
  its next call that the light is wanted differently and ends with `Cancelled`. `Script` takes the light's turn
  on a cable before its eight seconds begin, because another light's script may take all of its own. It ends
  at the light's own end too, in the middle of putting it back.
- **A connection is kept while `Life::is_linked`** says so, and dropped otherwise. A broken one of a light that
  nobody wants is dropped without telling `Life`, which would open it again.
- **Questions beside the stream have a thread each**, for as long as they take. One that hangs would hold the
  next one of the same light, and a light's thread cannot end it.
- **A panic ends that light's thread alone** and shows in its report.
- **One light has one thread.** A light that is added again waits until the thread before it is over, also when
  it had left the list and is still being put back, and also under another id for the same part of the same
  device. Else the old thread's end reaches the lamp after the new one's start. One that keeps its id is given
  three seconds for that end, not thirty: what is left of it is in the journal under that id, and the new thread
  takes it over. A light whose dead address was put right is lit that soon.
- **A stranger at a light's address gets nothing.** `look` says who answers. Another identity than the expected
  one ends there, before `enter`. The light is then looked for with its brand's own search, as after three
  silences in a row, and moves only when exactly one answer carries its identity. Two lamps that swapped
  addresses while the router restarted find their own pictures again.

### A connection that several lights share

`Turns` says who writes, `Parts` which parts of the device the app holds. On a cable a script has the turn for
as long as it runs: what the headers of a board share is read, changed and written back, and two scripts at
once undo each other. `Card::apart` counts over a connection, and on UDP over all lights of the brand. A light
that waits for its turn is rung when it is free.

### The network

One UDP socket for everything, and one more for each port that a brand's lights insist on answering to; a port
another program has costs the light its answers, not its picture. Each has a reader, which hands a datagram to
the lights at the address it came from. Without one an acknowledgement could not let a waiting picture go.

- **A datagram the system does not take is a lost one.** Windows reports a port nobody listens to as an error of
  a later call (10054); a network that is gone for a moment looks the same. The next question finds it out.
- **Only private and link-local addresses are written to**, the program on this computer aside. No redirect is
  followed. The client is WLED's (`wled_http_client`). An answer over 64 kB comes without its body.
- `{token}` is filled in here, the log has the path as the driver wrote it, and a failed request is logged
  without its error, which would name the address with the login in it. A login that could lead out of its place
  in the path is not sent.
- Lights of one TCP address share a connection, and those that open while it is being made get that one or its
  failure. It is made on a thread of its own, so that all of them wait on their slots: ten lights of a program
  that does not answer are told after two seconds, not one after the other. After a message that cannot be cut
  it is closed: nothing behind it could be read.

### Who owns a port

**A port is a strip's or a kit's, never both, and who has it is a fact in Rust.** The saved list knows too late:
a strip is connected first and its row is written after that, or not at all.

- `PortHold` (`commands/port_gate.rs`) is one table for the process. Whoever opens a port holds it from before
  the open until the handle is closed: `attempt_connect` for a saved strip and for a new light, the health check
  and the strips' writer for a strip, `cable.rs` for a kit. The writer's thread carries the hold, so a port that
  stays warm after an Off, or hangs in a write, is still held. Ports that are opened beside each other are held
  one by one, and an open nobody waits for any more keeps its hold until the driver is through. Marking
  and asking are one step under one lock, so in a tie one of the two is in.
- A kit then asks `strips_of`: a port that is connected, or that a row names, is a strip's also while nobody has
  it open. `attempt_connect` keeps its hold until its answer is recorded, so there is no moment between the two.
- A strip that meets a kit is told what it is told about any program that has the port (`CONNECT_IO_ERROR`,
  `LED_OUTPUT_PORT_OPEN_FAILED`).
- **A kit opens a port only through its own card's USB ids.** `1A86:7523` is on the boards of our strips too, and
  other ids are on things that are no light.

A cable is listened to by polling what has arrived. A read that waits would hold up the writes: on Windows both
ends of a port share one synchronous handle. So it is listened to only during a script and under a stream whose
light talks, and not after an Off, when a serial port stays open for as long as the app runs. Two things follow.
What came in between is dropped before it is listened to again. And a plug that was out and in meanwhile is
found by the next script, which then opens the port once more.

**A board that stops reading costs its own light two seconds and nobody else anything.** A drain has no limit of
its own on any system. So a port is drained and closed on a thread that is left behind with the port and its
hold when it takes too long, and not drained at all after a write that failed. A write that ran out of time is
not a pulled plug: Windows calls it a success with nothing written (`WriteZero`).

### The journal

`lights-before.json`, beside the settings, has an entry for each light that still shows something of ours: what
it was, whether it is dark for a pause, and when the app last knew it to be its own. It is on disk before
`enter` changes anything. A lit light is noted again every ten minutes, because one that cannot say whose
picture it shows is believed to be ours for an hour after a crash.

- **No backup file.** It would be one write older and could put an old picture on a light that was given back
  since. A file that makes no sense is set aside as `.unread` and counts as empty. One that is there and cannot
  be read now, because a scanner or a backup has it, is asked for again at each use and never written over before
  that; what was noted meanwhile is added to it.
- An entry of another device is not put on this one: brand and identity have to match.
- **The held parts of a board** are kept beside it until the computer starts again, also after an Off that got
  through. When it started is worked out from the clock, so two readings within two minutes are the same start.

### The end

A light that is lit goes back to what it was, all of them at once, and none is waited for longer than the end
allows; the rest is in the journal. **One that is dark for a pause stays dark** and is put back after the next
run: lit again it would shine into a locked room. One that only a hand could help, with its plug out or its
board hung, is not waited for at all.

### What the worker gives a light

A hosted light is a stage of the pipeline behind the strips, with a beat of its own from the `Pace` it reported.

- **It is there from the start and costs nothing until it is open.** Its facts then place its stage and wake the
  worker, and the frame on hand is read for its stage alone. No restart when it comes, goes or is something else.
- **Nothing is sent to another output for it.** A light that answers and then fails comes and goes every half a
  minute; `LatestFrame::wake` ends the worker's wait without putting the strips and Hue back on their beat. Nor
  is anything held back: a step that is the light's alone does not put off their refresh at rest.
- It gets corrected light, not bytes; level, rounding and the jump go beside it, and the crate makes the wire's
  values.
- **It is told what it rests on once.** The strips' rest does not wait for it: a slow bulb that still glides must
  not have every strip repeat its last colours for longer.
- The scene that measures the delay leaves these lights out and logs it. Their last byte is their thread's to
  know.
- An effect is one field over all lights it drives. A frame it draws is due with the strips or Hue, and with a
  hosted light only when that is alone.

## Gotchas

- **`HostTime` has no way to wait but `wait`.** A sleep anywhere else in a light's thread would stand outside the
  tests' clock and would not end with a wish.
- **Read `rings` before what a ring stands for.** A change that comes between the look and the wait ends the wait
  only then.
- A HID device has no way yet: `net.rs` answers `Unsupported`. `Way::feature`, `Way::descriptor` and `Turns` are
  there for it.
- On Windows a brand that asks for a port's own product name (`Usb::product`) opens nothing. The listing has the
  driver's name for the port in its place.
- mDNS is not asked by `Link::seek`. A driver that has its light found that way does without.

## How it is tested

`host/tests/clock.rs` is time for real threads: it stands still while any of them works and goes on to what is
due next once all of them wait. So "a light that hangs for five seconds moves no send of another" compares two
runs send by send. `host/tests/killed.rs` kills a second process while a lamp is lit and lets the next run put
the lamp back. What a hosted light does to the strips and Hue beside it is held to the script of the recording
(`Page::is_kept_by`): as many packets, no closer, and at the same moment the same light. Line by line it cannot
hold, because with more wakes the late ones fall elsewhere; **without** a hosted light every line is the
recorded one. The waits on real threads are a report:
`cargo test --lib report_waits_on_real_threads -- --ignored --nocapture`.

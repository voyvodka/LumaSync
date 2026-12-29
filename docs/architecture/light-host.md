# The host of the lights

`src-tauri/src/lights/host/` runs a light of a brand: its thread, its clock, its connection, and what has
to outlive the app. What a brand says and does is the crate `src-tauri/crates/lights`
([`light-brands/README.md`](light-brands/README.md)); its section "What the app's side has to keep" is the
contract this side keeps.

**The brand lights of the list go through it** (`lights/roster.rs`, [`contracts-and-state.md`](contracts-and-state.md),
"A brand light has a thread"). USB strips, WLED and Hue run as they did, and the host stands beside them.

```
worker ──► StripOutput (serial, WLED) ........ the sinks and the writer there have always been
       └─► HostedOutput: beat + slot ──► thread of that light: Life, Lane, driver ──► net / cable / hid
```

| File | Holds |
|---|---|
| `host/mod.rs` | `Host`: which lights there are, their wishes, the end |
| `slot.rs` | What a light's thread is told: newest picture, what is wanted, what came from the light |
| `light.rs` | The thread: does what `Life` and `Lane` say |
| `script.rs` | `Link`, what a driver's script talks through |
| `way.rs` | The way to a light behind one trait, and what several lights of one connection share |
| `net.rs`, `cable.rs`, `hid.rs` | The ways there are: UDP, TCP, HTTP and lines of JSON; a serial port; a HID device |
| `shared.rs` | One connection or device for everybody who wants it at once |
| `sockets.rs` | The UDP sockets, whom a question goes to, and where anything may be sent at all |
| `asked.rs` | A light that is only asked something: how it is, its parts, a login |
| `finder.rs` | Looking for lights that are in no list, with no `Host` around it |
| `names.rs` | Found by an mDNS record, or as a program that listens on this computer |
| `limits.rs` | How much a device may say of itself |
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
- **A plain colour is one colour and a mark** (`Drawn::fills`). Whoever gives it does not know how many zones
  the light has, and before it is open nobody does. The light's thread spreads it, again after an opening that
  brought another count. A buffer that comes back to the worker has lost the mark, or its next picture would be
  spread too. A light in colours of its own under Solid (`device-output.md`) is given beside it how they are laid over
  any number of zones (`Drawn::parts`), and asks that at the same place: panels and zones in the device's own order.
- **A slot that is being closed takes no wish.** A turn of the app that is still under way when the app ends
  holds these slots, and would light what has just been put back.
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

### What a light reports

`Hosted::report` is read by whoever shows the light, `Hosted::lines` by the report a user writes. `Host::new`
gets one callback, which says that a report is another one and not which. It runs on the light's thread with
nothing locked, and not for a picture that goes out: it may read reports, and writes nothing.

- **`at_rest` belongs to a wish.** The report is the thread's, and older than a wish the thread has not looked
  at. Read by itself it would say "dark" of a lamp that is just being lit, so the slot counts what is wanted and
  the report names the count it stands by. Resting means that nothing more is done: left, paused, or out of
  reach for anything but its plug. A lamp that does not answer an Off is not at rest.
- `owes` is on from before the first wish where an earlier run left something, and stays when the thread ends
  before it got through.
- A wish is told at once, before the first script, which may take eight seconds. A light that is wanted says
  `Opening` in that time and not `Off`.
- `stranger` is about the last try. It goes with a try that met nobody, so "another device is there" and "it does
  not answer" stay apart.
- **What a device says has an end** (`limits.rs`): forty characters for a name or a model, without control
  characters, 64 counts to offer, and 64 characters for an identity. A longer identity is none: cut short, it
  could be another light's. It is done where an answer is read, before anything is kept.
- The last forty lines are a closed set of events, with numbers and no text of the device's.

### Asked by itself

`Host::probe`, `Host::parts` and `Host::pair` open a light, run one script and let go, each on a thread of its own
with no `Life`, no journal and no picture. The light need not be in the list. What they give back is waited for
with `Errand::waits`, which blocks.

- **A probe changes nothing for anybody.** The crate's `probe` runs `look`, and for a driver that says `SIGNS_IN`
  it only searches for the light: a login to a Twinkly string ends the session of the phone's app, and a line of
  status is not worth that. Its count comes with the first picture. `conform` counts the logins of each fake, so a
  driver that signs in and does not say so fails.
- **A light that has a thread is asked through it** (`Slot::ask_look`), unless its thread is another device's by name,
  which had the address before, or the question brings a key that no thread has. A kit keeps its port open after an Off, and
  another open would be refused, or reset the board. The thread reads the light only while nobody wants it lit and
  it is owed nothing; else it says what it knows, and brings the next try of a missing light forward. `Life` is not
  told what came of it: a refusal then would block the light for the next scene, which presses nothing.
- A light that has just left the list is asked once its end is through.
- **A pairing has a turn** (`begins_pairing`), taken as the command begins: a stop that comes before the light is asked
  counts too.
- **A pairing asks once a second for a minute** and stops at once: whoever stops it closes its slot, on which every
  wait is. There is one at a time.
- **`Hosted::when_over` says when a light's thread is gone**, at once when it is already. Until then a removed light
  may still be put back, for up to 30 s, and needs its key for that.

### The login

**A key is asked for by the light's own thread**, when it first connects, and kept while the thread lives. A
keychain that waits for a password holds that light and no other, and one that is locked again later does not keep
a lamp from being put back.

| The keychain says | The light |
|---|---|
| a key | goes on |
| there is none | `NeedsPairing`, blocked |
| it cannot say, locked or absent | `Refused(KEYS_LOCKED)`: tried again up the ladder like any refusal, never blocked |

The last two must not be mixed up. After an automatic start the app is there before the keychain is open, and a
person would pair again for nothing.

### A connection that several lights share

`Turns` says who writes, `Parts` which parts of the device the app holds. On a cable a script has the turn for
as long as it runs: what the headers of a board share is read, changed and written back, and two scripts at
once undo each other. `Card::apart` counts over a connection, and on UDP over all lights of the brand. A light
that waits for its turn is rung when it is free.

### The network

One UDP socket for everything, and one more for each port that a brand's lights insist on answering to; a port
another program has costs the light its answers, not its picture. Each has a reader, which hands a datagram to
the lights at the address it came from. Without one an acknowledgement could not let a waiting picture go.

- **A socket is there while a light or a search uses it.** `Sockets` knows them weakly. Kept for good, one visit to
  the page for adding a light would hold Govee's port 4002 until the app ends, and no other program could have
  it. The reader has the port for a moment longer than whoever let go, so the next one who wants that port waits
  for its end: bound too early it would fail, and the light would be taken for one whose port another program has.
- **A datagram the system does not take is a lost one.** Windows reports a port nobody listens to as an error of
  a later call (10054); a network that is gone for a moment looks the same. The next question finds it out.
- **Only private and link-local addresses are written to**, the program on this computer aside. An answer to a
  search from anywhere else is none (`Seeks::reaches`): followed there, the light would be blocked. No redirect is
  followed. The client is WLED's (`wled_http_client`). An answer over 64 kB comes without its body.
- `{token}` is filled in here, the log has the path as the driver wrote it, and a failed request is logged
  without its error, which would name the address with the login in it. A login that could lead out of its place
  in the path is not sent.
- Lights of one TCP address share a connection, and those that open while it is being made get that one or its
  failure. It is made on a thread of its own, so that all of them wait on their slots: ten lights of a program
  that does not answer are told after two seconds, not one after the other. After a message that cannot be cut
  it is closed: nothing behind it could be read.

### The search

**An address that is known is asked alone.** `Asked` says whom a question goes to, and there is no third way.

| Who asks | Whom |
|---|---|
| `Link::seek`, at each start of a light whose driver needs its search reply | its address, twice; then, if it was silent, the group once (`lights::driver::SEEKS`) |
| a light that was silent three times in a row, or whose address has another one | the group of its own brand, once a try |
| a light that falls silent while it is lit | the same, at once and then every 30 s |
| a light whose key is refused at its address | the same, before a person is asked to pair again |
| `Finder::asks` | as its caller says |
| `Finder::at` | one address, up to three times, and never a group |

A question to a group wakes every light of a brand and is seen by everybody in the network, and most starts need
none. Whether Govee, Yeelight and Twinkly answer when they are asked alone only a real one shows; one that does
not costs 0.8 s and the one question to its group at each start.

**A question to a group goes into each home network of this computer by itself** (`everybody` in `sockets.rs`). Windows sends
one to `255.255.255.255` by one network alone, the one with the lowest metric, and with Cloudflare WARP or Tailscale on that is
the VPN, where nobody has a lamp. So a broadcast goes to the address that reaches
everybody in each private network, a multicast leaves by each of them, and `255.255.255.255` is asked only where there is no
such network. Adapters that are down or a tunnel by their type are left out (`Network::is_home`): point-to-point on macOS and
Linux, and on Windows PPP, tunnels and the virtual type that WireGuard, Tailscale and OpenVPN have. A VPN that shows itself as an
Ethernet card (a `tap` device on macOS and Linux, some on Windows) cannot be told from one, and is asked too, with the same few
packets. Where Windows does not say the type, only `is_p2p` counts. mDNS does that by itself.

**What a search costs.** It runs while the list of "Add a light" is on screen, and nothing of it runs before or after. Each round is
one packet of under 200 bytes to each group and network for each of Govee, WiZ, Twinkly and Yeelight, one mDNS browse for
Nanoleaf beside those for WLED and Hue, one try to connect to a port of this computer for OpenRGB, and the system's
list of HID devices, which opens none for writing. The second round comes after a second and the others every five. A launch does
none of it: a saved light is asked at its own address, on its own thread.

**When Windows asks about the firewall.** At the first UDP socket or mDNS browse of the program, so with the first "Add a
light", and at the first start that page is the first one. It asks once for each copy of the program, and the brands bring no
question of their own. A no keeps a Govee dark for sure (below); for the others it has not been tried.

`Finder` needs no `Host`, only the `Sockets`, which are handed to both: two tables would bind a brand's port
twice. It has a thread for each brand it asks for, each with a slot of its own, so an answer is read by the brand
that was asked and by no other. What `asks` returns is the search: dropped, its sockets go at once. It knows
nothing of which brands are offered.

**A name is asked of everybody or of nobody.** mDNS has no question to one address, so for a brand that is found
that way `Asked::Only` answers `Unsupported`, and `Link::seek` goes to the group: only a pairing uses it there, when
somebody stands at the light. The browser is Hue's and WLED's, because a process has one daemon
(`network/mdns.rs`). `MdnsRegistry::listen` ends it a quarter of a second after the last who listens; the two that
are read by the round stay as they were, or a second round would not know what the first resolved. A record over
1 kB is dropped, and a value cannot pass for two lines.

**A Nanoleaf cannot be told from another one by asking it.** Its answers carry no name it is found by. So:

- The name is taken from the record at its address when it is added (`Host::probe`). Without it the light is lost as
  soon as the router gives it another address.
- A refused key may mean that another one of its kind is there by now. The light is looked for by its name first,
  also when the refusal comes in the middle of a stream. Only when it is nowhere else it needs pairing. Until then
  its key has gone once to the device at the old address, in the home network.
- Its record may still name the address it had, so that one does not count while it is looked for.

**Kept out by the firewall.** A Govee answers a search at the port it was asked from and every other question at port
4002, which Windows gives to no program that the user refused when it asked. The light is found and mute then, and so it
is where another program streams to it: `Unheard` says that alone. So the host asks Windows (`by_the_firewall`,
`lights/firewall.rs`): `INetFwMgr::IsPortAllowed` answers for this program and that port by the rules there are. Only
where it says no does `Unheard` become `AllowInFirewall`, for which the page has a button. On Windows 11 it said no for a
program with a rule that blocks it, and yes for one with a rule that lets it in and for one that has none. A firewall of
another maker is not known there, and macOS and Linux are not asked, so there it stays "its answers do not arrive".
Such a light is tried again like one that is silent, and Windows is asked every two seconds meanwhile, as after its
Dynamic Lighting. As soon as it is let in it comes without a press, and one that nobody wants lit is said to be well.

A program on this computer (`Seek::Here`) is one try to connect to its port. That it listens is all that is known of
it then.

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
- **And only the device it was** (`Plug`, `found_again`). The same chip is in label printers, and some kits ask
  nothing before they send. It is looked at before the port is held and before every open, so after a replug too.

| What is known of the kit | Its port is |
|---|---|
| a serial number | the only one with the same chip and number, under any name |
| that number is on two ports | the one of them with the same name in the same socket |
| no serial number, or one that says nothing | the same name, chip and socket, with no serial number either |
| and the system says no socket, then or now | the same name and chip: whether it is the same socket cannot be told |

  A number says nothing under six characters or when it is one character over and over: CP2102 boards say `0001`, and
  Windows makes up a digit for a board without one. The socket is the place in the USB tree, which `serialport` tells
  with `usbportinfo-location`. **A stranger with the same chip and no number, put into the same socket, cannot be told
  from the kit.** A strip has that today.

  **A socket that is missing says nothing, and is no match either.** On Windows `serialport` finds none for some
  devices, such as a port of a device with several functions that is deep in the tree. The name decides then. That is
  as good there: Windows keeps the name of a board without a number for the socket it is in. macOS and Linux
  say the socket. Refusing such a kit would mean that it never came back after a start. The search for lights asks
  the same function which port a saved light is at, over the whole listing, so of two boards with one number the
  second can be added.

A cable is listened to by polling what has arrived. A read that waits would hold up the writes: on Windows both
ends of a port share one synchronous handle. So it is listened to only during a script and under a stream whose
light talks, and not after an Off, when a serial port stays open for as long as the app runs. Two things follow.
What came in between is dropped before it is listened to again. And a plug that was out and in meanwhile is
found by the next script, which then opens the port once more.

**A board that stops reading costs its own light two seconds and nobody else anything.** A drain has no limit of
its own on any system. So a port is drained and closed on a thread that is left behind with the port and its
hold when it takes too long, and not drained at all after a write that failed. A write that ran out of time is
not a pulled plug: Windows calls it a success with nothing written (`WriteZero`).

### A HID device

**One thread owns an open device and does everything that is done to it**, the closing too. No system lets a call
into a device that hangs be ended from outside: on Windows a feature report and the close wait without an end, on
macOS and Linux a write does as well. So a light's thread hands its report over and waits a second.

| After that second | The light |
|---|---|
| the system still lists the device | `NeedsUser(Replug)`, blocked until its plug or a press |
| it does not | `Gone`, unplugged |

- **Nothing more is written to a device that hangs**, by any light on it, and it is not opened again while a thread
  is still inside: a press a second would leave a thread each. The plug ends the call, that thread closes the device
  and goes, and the next opening is as the first.
- A write the system gave up by itself, as Windows does after a second, counts the same: half a picture is out.
- **The thread is the device's and not a light's.** The headers of a board share it, and with it whose turn it is and
  which of them are held, under the device's path.
- **It is heard by a second handle on a thread of its own**, because who writes cannot read meanwhile. That one runs
  for as long as the device is open and not only while something is asked: an answer nobody reads hangs Nanoleaf's
  dock. A brand that writes feature reports is answered in them, so it has none.
- **Any other failure is told by the list**: a device that is not in it is unplugged. One that is may be on its way
  out, so it is `Silent` and tried again.
- The list is read on a thread of its own too, one for each brand: the system asks each device for its name, and one
  that hangs there must not hold the others.

**Which device it is** follows the rule for a kit's port with the path in place of the port's name, and the card's
usage chooses the collection first. A path is no name to keep: Linux numbers them as they come, and macOS has new
ones after each start. So a device without a number is known by its socket, and on macOS, which does not say one, by
being the only one of its kind. A serial chip's id is on printers; these are on nothing but the brand's own devices.

`Finder::plugged` reads the list for whoever adds a light, and opens nothing.

**The system is asked by `hidapi`** (`hid/system.rs`), which is MIT; the C library in it, compiled on macOS and Linux,
is used under its BSD licence. On Windows it is Rust and Windows' own calls, and adds 91 kB to the program. Three of
its features are named:

- `linux-static-hidraw` and not libusb, which takes a device from its driver and says no usage, by which most of the
  brands choose. The build stops when none is named.
- `macos-shared-device`, or a device is taken from every other program.
- `windows-native`, whose write has an end of its own after a second. The C library's has none.

Turned down: `async-hid`, which fits if the host ever has an async runtime, and calls of our own for three systems,
which fit if hidapi is no longer looked after.

- **On macOS and Linux one thread lists and opens for all.** The C library keeps its last error for the whole
  process in one place, and on macOS the list belongs to the thread that read it first, which must not end.
- Making hidapi's list asks every HID device of the computer for its name, reading it for one brand asks only the
  devices of that brand. So on Windows the list is made once and kept. A brand that is known by a usage alone, as a
  `lamp_array` is, has no ids to go by: which devices have that usage is read from the hardware ids Windows keeps
  (`hid/hardware.rs`), and only those are asked, or a search would ask every keyboard and mouse every five seconds.
- Windows' list has the socket's name where a device has no serial number. It has a `&` in it and is dropped.

**Linux lets only its administrator open a HID device.** `udev/60-lumasync.rules` gives the devices of the lights
that are switched on to whoever sits at the computer, one line for each id, and the deb and the rpm bring it. A test
compares it with the brands, so one that is switched on cannot be forgotten. It counts from the next time the device
is plugged in, or for a board from the next start. **An AppImage cannot bring it**, and says `Refused(NO_PERMISSION)`,
which is tried again like any refusal. A light that is known by its usage alone (`lamp_array`) gets no line: that
would open every device to every program.

**Windows' Dynamic Lighting is read and never changed.** The switches are `AmbientLightingEnabled` under
`HKCU\Software\Microsoft\Lighting`, one for all devices and one for each below `Devices`, by the device's path. A
device Windows lights is not opened as a `lamp_array`, and the person is told where to turn it off. Once a light is
open the switch is looked at every two seconds, and while it waits for it too: goes on, and the light stops; goes
off, and it comes back without a press. Being told of a change by Windows would take a thread for each light to save
a read of two values. A Gigabyte board is told what the switch says and takes its lamps from Windows by itself.
The switch for each device was seen on one computer; that it wins over a common one that is on is read from its
name.

A device that another brand names by its ids is found as that brand's and never as a `lamp_array` too.

### The journal

`lights-before.json`, beside the settings, has an entry for each light that still shows something of ours: what
it was, whether it is dark for a pause, whether the last word was an Off, and when the app last knew it to be
its own. It is on disk before
`enter` changes anything. A lit light is noted again every ten minutes, because one that cannot say whose
picture it shows is believed to be ours for an hour after a crash.

- **An Off is noted before it is tried** (`Owed::ends_dark`). A lamp without power hears none, and the app may be gone by
  the time it answers: the next run then ends it dark and does not put it back. A file of an earlier build has no
  such field and reads as before.
- **No backup file.** It would be one write older and could put an old picture on a light that was given back
  since. A file that makes no sense is set aside as `.unread` and counts as empty. One that is there and cannot
  be read now, because a scanner or a backup has it, is asked for again at each use and never written over before
  that; what was noted meanwhile is added to it. One of a later version is left to the build that wrote it: neither set
  aside nor written over, and what this run notes is lost with it.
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
- **It reads where the room has it** (`placed_reads`), and is placed anew as the room changes, without a restart. The
  zones glide on from what they show.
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
- **A light that is unplugged or hangs opens again only when it is told `Found::Again`**, or by a press. Who tells it
  has to see the device come into the list: one that hangs stays in it.
- On Windows a brand that asks for a port's own product name (`Usb::product`) opens nothing. The listing has the
  driver's name for the port in its place.
- **A light that never answered in a session is not called silent**, because some are mute while they stream. Whose
  address changes in its first seconds is found by the next Off and on.

## How it is tested

`host/tests/clock.rs` is time for real threads: it stands still while any of them works and goes on to what is
due next once all of them wait. `finder::Air` is a network of made-up answers for the tests of whoever looks
for lights: it notes every question and whom it went to.

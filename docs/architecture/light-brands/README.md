# Light brands

The crate `src-tauri/crates/lights`: one driver per brand, the machinery they share, and the checks
each has to pass. The app's side of it, the threads and the connections, is
[`light-host.md`](../light-host.md). USB strips on Adalight or LumaSync firmware, WLED and Hue still run through the code
described in [`device-output.md`](../device-output.md) and [`hue.md`](../hue.md). Three things those take
from here already, so that they exist once: the rounding (`src/rounding.rs`), what a cable and a board need
for a frame, and the USB ids a serial port may have (`BOARDS`).

## How it is cut

| Part | Holds |
|---|---|
| `src/driver.rs` | What a brand writes: the `Driver` trait and everything it names |
| `src/drivers/mod.rs` | The list of brands, in one place, and whether the app offers each |
| `src/drivers/<brand>.rs` | One brand |
| `src/kit.rs` | The driver of every serial kit; a kit is constants and one packing function |
| `src/lane.rs` | Sending: pace, repeats, answers, silence |
| `src/life.rs` | Opening, trying again, leaving, and what is still owed |
| `src/light.rs`, `src/shape.rs` | Colours as they go on the wire; zones and where they are |
| `src/rounding.rs` | From light to bytes, for the brands and for the app's own strips |
| `src/framing.rs` | Cuts a TCP stream into messages |
| `src/bytes.rs` | What several protocols do to bytes |
| `src/sim.rs`, `src/checks.rs` | A light and its app in virtual time; what every driver has to do. Only in tests |

**A driver talks and packs. It owns nothing.** No socket, thread, clock, address or saved secret: a
script gets a `Link`, `frame` gets colours. So a slow light cannot hold another, a test needs no
hardware, and no brand can leak a token into a log. `clippy.toml` refuses the types, and the crate's
`Cargo.toml` names neither a serial nor a HID library.

**Why a crate.** A brand is written and tested without building the app, and the lint above can tell
drivers from the code that owns the sockets. The crate is a workspace member because clippy reads a
path dependency only then; its own tests need `-p lights`.

**`Lane` and `Life` are pure.** They are told the time and what arrived and say what to do. The thread
around them does it: `lights/host/light.rs` in the app. `sim::Host` is that thread in virtual time and shows
the order of the calls.

## The life of a light

```
off ── wanted ──► opening ── first picture ──► lit ── no answer for long ──────► silent ── answers ─► opening
                   │  ▲                         ├── session lost, said twice ──────────────────────► opening
                   │  └── try again             ├── a person or another app has it, said twice ──► taken
                   ▼                            ├── needs the user ──► blocked
                blocked                         └── cable out ──► unplugged ── plugged in ──► opening
                                                    not wanted: leave ──► off
                                                    paused: leave, dark ──► opening, when it is wanted again
```

| Rule | Why |
|---|---|
| Nothing is changed before there is a picture | A light is not switched on for nothing |
| Try again after 1, 2, 5, 10 s, then every 30 s, without an end | The app runs for days. A search that sees it, a wake or a press tries at once |
| What was saved of a light on a cable outlives the plug: plugged in again, it is lit or put back | A strip keeps a brightness it was given without power, and it would be read as the user's own |
| A serial port gets one more try after 2 s, then waits for its plug. A HID device is tried like a light in the network | Opening the port resets the board. Opening a HID device resets nothing, and a header on a mainboard has no plug: after a start of the computer the maker's program may still have it |
| A light that is blocked and still shows ours is tried again when it is no longer wanted, except one that hangs | A port that another program held a minute ago may be free, and the strip would stay lit over a locked screen |
| A session under a minute does not start that ladder again | A light that loses each one would blink every few seconds |
| Back from a silence it is opened again, once | A restarted lamp takes frames and shows nothing |
| Taken: no frame, nothing put back, until a press | It is somebody else's light now |
| Before that a last word: the driver gives back what the light keeps of ours unseen, a stored colour or a brightness. It never switches the light on and undoes nothing chosen since | A lamp switched off in our black would come on black. Read later, what is left of ours would be saved as the user's |
| The last word is tried again for 30 s, and a press waits for it | A lost packet. With a press waiting it is tried once |
| A script whose time is over counts like a silent light; only a changed wish (`Cancelled`) is tried again at once | A light without power lets a request hang for as long as the script has |
| A failed `leave` is repeated for 30 s, then only on a light that says it is still in our stream, for ten minutes | The usual reason is a wall switch, and whoever flips it wants light |
| After an opening that failed or was stopped half way, an end that is owed opens the light again first | `leave` alone sends no black, and would settle a light that is still lit |
| `Before` is what the light was before the app touched it; the app keeps it on disk until `leave` got through or somebody else has the light. Until then a run never reads it again | Else our own picture would be saved as the user's |
| After a crash the saved `Before` stands when the light says it is in our stream, and for an hour when it cannot say; else it is dropped and what the light shows now is the user's | A light that had no power, or was set since, is not ours any more |
| A light without a `Before` is owed its end however long ago the crash was, unless it says that it is in no stream | Nobody can have set it since, and an Art-Net node or Tasmota holds the last picture for good |
| **A pause is not an Off.** For a locked screen, a sleep or a display that is off the app says `Want::Paused`: the light goes dark, and what was saved of it still counts. Afterwards it stands as long as the light is dark (`Look::dark`); one that somebody has lit since is theirs | Read again it would say "off", and after the first lock of the day every light would be switched off at the end |
| **The first word to a light that an earlier life left something on is about that.** A pause is one: the light stays dark, or goes dark, and what was saved of it stands. Any later pause is only for a light that is lit | A row that changes while the screen is locked gives its light a new life. Without this it would be put back, and shine in a locked room |
| An Off that was never heard (`Life::ends_dark`) is still one in the next life, whatever its first word, unless that is to light it | The app says of every light nobody wants that it is as it was. Our own picture would then be followed by the light of before, after an Off |
| A light that ends in a pause is lit in black before it is put back | `leave` switches no light on, because whoever switched it off meant that. In a pause we did |
| For Off the app sends black first, as long as the last picture | A layout that changed while the strip was lit leaves no end alight |

`News::SessionLost` and `News::TakenOver` are believed only when a second question, asked after the
first answer, says the same. An answer can be late, and a light wrongly given up stays dark. The second
question goes out at once, but a light that says one thing and then the other is not asked faster than once
a second: a Yeelight lamp takes sixty questions a minute.

## Sending

- The newest picture wins. One that was replaced is gone, but a jump it carried is kept.
- A changed picture goes out twice more, a gap apart, then once per `refresh`. A repeat waits when a
  picture is due: sent just before it, it would make that one a whole gap late.
- **A gap is a floor or a rate.** A cable or a protocol limit is a floor. A Wi-Fi light has a rate: when
  the thread wakes late the next slot keeps its place, up to a quarter of the gap closer. With a floor
  every late wake would push all later ones.
- **A new picture may go ahead of the beat.** The app's worker sends one it has just got before its turn
  (`output-timing.md`), and says so in `Picture::ahead`. With `Pace::closest` it leaves that soon after the
  last frame, and the beat starts again from it. Held back to the gap instead, a WLED strip of 300 LEDs got 62
  packets a second instead of 67, and a new picture waited 21 ms instead of 10 in the 95th percentile. Only
  WLED names a `closest`; for every other light nobody has measured one, and `None` is the gap. A step of a
  glide is never marked, so an early frame comes at most as often as a picture does.
- **Behind such a worker the lane has no second beat.** It counts the worker's own (`SendBeat`) from when each
  picture came: a late turn brings the next one up to half a gap closer. Counted from when a picture left, or by
  the quarter above, one wake 6 ms late put every later packet of an effect 6 ms behind. Two frames are never
  closer than half a gap.
- A turn that brings nothing new carries the repeat, as the app repeats to WLED today. Without a turn the repeat
  waits for two gaps and 7 ms: a full processor ends the worker's wait up to 17 ms late (`output-timing.md`),
  and a repeat just before the picture would hold it back. After a longer stall one or two pictures wait up to
  half a gap, and the next ones are on the beat again.
- **A gap on a cable is the wire's time, and above 115,200 baud the board's too:** 30 µs an LED and 0.3 ms, in
  which a board that drives the strip by software hears nothing (`board_time`, `device-output.md`). The kit
  says the same time as `Out::rest`, because a write that took longer than the wire leaves the board that much
  later. `Kit::DEAF` is `false` for a firmware that listens meanwhile.
- `in_flight` is how many frames may wait for their answer. A newer answer settles the older ones, and
  the waiting picture leaves at once. Counts are eight bits and compared as a circle.
- **With one in flight a question counts too:** it waits for the answer to a frame, and the next frame for the
  answer to it. When both are due the question goes first, or a light that answers later than its next frame
  is due would never be asked.
- Silence is 12 s without any answer, or as long as it takes to lose one question and have the next one
  answered: 22 s for a light asked every 10 s, 28 s where the question is a request that may hang. Then
  one frame a second. Time and not misses: three misses are half a second for one brand and fifteen for
  another. A light that never answered is not silent; some are mute while they stream.
- A write that took two gaps is followed by a whole one, so a device that hung is not flooded. A shorter
  one keeps the slot: on a cable a write takes about its gap.
- `News::Acked` says that a frame arrived and not whose the light is. A bulb switched off in its own app
  says yes to every frame. `News::Present` is the same for an answer without a number. Only an answer about the
  light's state may be `Alive`, because that takes a doubt away.

## Colour

The driver names a wire colour (`Rgb8`, `Rgbx8`, `Hsbk`) and a `Profile`; the lane makes the values. A
driver cannot build one, so nothing is corrected twice. **It rounds as the app's own strips do, with the same
code:** eight neighbours share a step, a byte is held against noise, and a dark colour is one decision
([`picture-quality.md`](../picture-quality.md), "One rounding, at the end"). Whoever posts a picture says how:
`Shared` for a strip or a wall of panels, `Alone` for a bulb, `Drawn` for a test. A device with a curve is
rounded in the steps of its curve, and LIFX's 16 bits need none of it. `Profile::supply` dims a whole picture that would
draw more than the light's supply carries: headers on a motherboard, a USB dock.

`Rgbx8` has a fourth byte when the strip has white LEDs. **White is taken out of the light, before the
curve.** A device that corrects its colours corrects each of the four by itself, and there they add up.
`Setup::white` is the light that LED makes at full: `NEUTRAL`, or a warm or cool tone, and then it takes over as
much of its own colour as the light holds. A drawn picture on a linear device with a neutral one has it taken
out of the bytes, which adds up exactly.

## What the app's side has to keep

`Link` promises things the drivers rely on:

- Every call ends: by an answer, its limit, `TimedOut` when the script's 8 s are over, or `Cancelled`
  when the light is wanted differently. The last two are never mixed up: `Cancelled` is tried again at
  once.
- What arrived for this light before a script began is thrown away.
- `hear` hands over one datagram, one HID input report, one TCP message cut by the card's `Framing`, or
  on a cable everything until the line went quiet. A HID report has its id in front when it is written.
- A `Request` is HTTP, or with `Method::Line` one line of JSON each way over a TCP connection of its own.
  Beside the stream one is open at a time: while it is, the next one is left out. It is given up after
  8 s.
- `seek` sends the card's question to the light itself, twice and 400 ms apart, and only then to the group once
  (`SEEKS`). A brand found by mDNS has no question to one address, so there it is the group alone. It hands over the answer that came from this light. The simulator asks by the same list.
- `NeedsPairing` comes from the app for a path with `{token}` only when there is no key. While the keychain cannot be
  read the light is not opened at all.
- `{token}` in a path is replaced by the saved secret, and logs carry the path as written. A `Request`
  prints without its login; the answers to a login or to `pair` are not logged.
- Two writes are `Card::apart` from each other: over all lights of one cable or TCP connection, and on
  UDP over all lights of the brand. Inside a frame and in scripts too.
- Only addresses in the local network, no redirects. A path can hold the token, and `Before` goes to disk.
- An answer over 64 kB is not read: `Garbled`, or beside the stream a `Reply` without a body.
- **A UDP write that the system reports as refused is no fault.** Windows says it (10054) for a datagram whose
  port nobody listens to, as on a light that has just left its stream. The next question finds that out.
- `Look::checked` runs on whatever `look` returned: at most 4096 zones, at places that exist.
- `Setup::before` is what is saved and not yet put back. **It stays on disk for as long as `Life::owes`,** and
  with it whether `Life::is_darkened` and `Life::ends_dark`: a run that ended in a pause begins the next one with
  `Life::owing(…).darkened()`, and one whose last word was an Off with `Life::owing(End::Dark, …)`.
- What is owed is on disk for every light, also for one without a `Before`: from `enter` until `Life::owes`
  says no.
- Lock, sleep and display off are `Want::Paused`, an Off and "as it was" are `Want::Left`. The way back from a
  pause is `Want::Lit`, not a press: a light that a person took stays theirs. An app that starts while the
  screen is locked says first what is wanted and then `Paused`.
- A write that ends in "not connected" is `Gone`. A HID write that hangs while the device is still
  listed is `NeedsUser(Replug)`: only the plug helps, and writing on makes it worse.
- On a shared connection (a board, OpenRGB) each light hears everything; a driver answers `Noise` for
  what is not its own.
- **On a shared cable a script runs as a whole,** with no write of another light in between. What the headers
  of a board share is read, changed and written back: two scripts at once would undo each other. The test is
  two headers opened at the same moment.
- `Link::held` lists the parts of this connection that the app has taken and not put back, this light's own
  from `enter` on. One that is dark after an Off stays in the list with what was saved of it. It loses a part
  when `leave` put it back or somebody else took it. **The list is on disk until the computer restarts,** beside
  what is owed and not instead of it: an Off that got through is owed nothing, and still a Gigabyte board
  starts its own effect on a header nobody names. `Held::lit` is whether the part gets pictures now: one of the
  lit ones speaks for a whole board. `Lane::held` gets the same list before the first picture and at each
  change, also when a part goes dark or its cable or program stops it.
- `Out::rests` is how long the device is busy with what was just sent. No light of the connection writes
  before that is over, counted from the end of the last write; `Lane::wrote` tells the lane when that was.
- `Setup::usb` is the vendor id, product id and serial number of the port or HID device that was opened.
- `Usb::product` is the name the device itself gives over USB. On Windows that is the property
  `DEVPKEY_Device_BusReportedDeviceDesc`; the `product` of the `serialport` crate holds the friendly name
  there ("USB Serial Device (COM5)"). A port whose name cannot be read is not opened for a brand that asks
  for one.
- Everything written to a serial port has left before the port is closed: closing drops what is queued, a
  last black picture too.
- Where a card has `answers_on`, that port of this computer may be held by another program. The light is then
  opened all the same, and nothing is heard from it.
- `Look::hint` is shown beside a light that is lit. `Look::counts` are the counts to offer, and
  `Look::to_scale` says whether the places have a measure.
- One device is offered once. OpenRGB lists a mainboard that LumaSync may also drive itself. **The search for
  a LampArray takes any vendor,** so it finds a Gigabyte board whose own driver has to switch the LampArray
  off: a device whose vendor and product id another brand's `Seek::Hid` names is offered through that brand and
  not as a LampArray.
- **Windows' Dynamic Lighting switch is watched,** because `look` reads it once and no device tells it. When it
  goes on, each `lamp_array` light gets `Life::failed` with `SwitchOffDynamicLighting` and no more bytes. When
  it goes off, `Life::found` opens those that wait for it, without a press.
- `Look::met` says who answered. An app that expected another identity stops there, before `enter`.

### What the page for adding a light has to say

- **sACN and Art-Net:** the first universe. The driver takes 1 without a choice; many controllers start at 0.
- **Art-Net:** its credit, "Art-Net(TM) Designed by and Copyright Artistic Licence", there or in the README.
- **ESPHome:** it is `ddp` with `Variant::Drgb`. The `wled` effect has to be on and the light at 100 %.
- **Tasmota over DDP:** white LED stays off.
- **Twinkly:** the vendor's app and Home Assistant are signed out, and neither can share a string with us.
- **Each `UserStep`** in words of its own, and `Unheard`: "found, and its answers do not arrive". A driver never says
  `AllowInFirewall`: the host does, where Windows has said that it is so
  ([`light-host.md`](../light-host.md), "Kept out by the firewall").

## Adding a brand

Whoever maintains the core adds the brand's line to `src/drivers/mod.rs`, switched off. **Its author touches
only the files of that brand:**

| File | |
|---|---|
| `src/drivers/<brand>.rs` | The type the list names, and its `Driver` or `Kit` |
| `src/drivers/<brand>/…` | More modules, or a table such as `models.json` read with `include_str!`; optional |
| `tests/<brand>.rs` | The fake, `conform`, bytes from outside, the brand's own cases |
| `docs/architecture/light-brands/<brand>.md` | Why it does what it does, with sources |

1. Fill in the `Card`: how to find it, the wire, whether it answers. A serial kit implements `Kit` and is
   done after one packing function, with a `Hello` if it answers one: that can bring the model and the count.
   Anything else implements `Driver`.
2. `look` reads and changes nothing. It starts from `Look::new` and names what differs. A chain takes
   its count from `Setup::zones_or`, or `zones_by_hand` when the light cannot say it, and `frame` drops
   what the light does not have.
3. `enter` makes it take a stream, `frame` packs, `leave` ends it. A light with a state of its own
   returns it as `Before`, no more than `leave` puts back, and `leave` works from that alone: after a
   crash there is no session. `leave` says `Ok` only when the light has answered: then nothing is owed.
   One that remembers something of ours without power and cannot say what it was sets `KEEPS_OURS`.
   One that shows its last picture for as long as nothing comes, and that nothing brings back to its own, sets `HOLDS`: a
   serial kit, an ASUS header, Nanoleaf on USB. It is made dark when it leaves the list, when its row is given another
   device, and before a new count where it has nothing saved. At the end of the app it is not.
   A `look` that has to sign in and so ends somebody else's session sets `SIGNS_IN`: the light is then not looked at
   only to see how it is.
   Where several lights share a device, `Link::held` says which of them we hold: only the last one puts back
   what they share.
   `Look::dark` says whether it is off, or as dark as `End::Dark` leaves it: what is saved hangs on it after a
   locked screen.
4. `streaming` is `Some(true)` only when it can be nothing but ours, and `None` when it cannot be told.
   An Off or a `Before` still owed hangs on it.
5. `check` asks "still ours?" beside the stream and `heard` reads every answer. In doubt say `Alive`.
   **Ask for the state, and do not only listen for a change:** a notice that comes while a script runs is
   lost. A choice the light tells apart from a lost session is `TakenOver`; one it cannot tell shows our
   picture again. If the light then keeps something of ours, `last_word` gives the user's back.
6. What a light says only in its search reply is asked with `Link::seek`. It is not saved, because an
   update of the light changes it.
7. Write the fake from what the light is known to do, then call `conform`. Strict about bytes: a wrong
   order has no effect, or gets the error the real light gives. It does not panic over a value, because
   the checks also feed the driver damaged answers. `tells_a_person` has no default: say it for each
   choice.
8. Compare at least one frame with bytes that come from outside: a vendor's document, a capture, a test
   of another project. A driver and its fake by one author share their mistakes.

Whoever reviews the driver sets it to `true` in `src/drivers/mod.rs`, never its author.

**The interface is frozen.** A brand that does not fit brings the smallest failing test to whoever
maintains the core; the change is then made for all drivers at once. It is made when a light would otherwise
be left wrong, a wire disturbed, or a user not told what to do.

**Facts and code.** A protocol fact may come from anywhere. Code is taken only from MIT, BSD or Apache
projects, and their notice then stands at the top of the driver's file. GPL, EUPL and unlicensed sources
give facts only.

## The checks

`conform::<Driver, _>(Fake::new, &setup)` runs each driver against its fake in virtual time:

- its own answer is recognised and noise never is
- a light that answers when it is asked alone is opened without a question to everybody, and one that hears only
  the group is found all the same
- a light that is only asked how it is shows, remembers and is signed in to as before, and a login says so
- `look` changes nothing; what is asked is what is shown; the user's light comes back from what was on
  disk, whether it showed a colour, a scene or nothing; `streaming` is not wrong before, during or after
- a light that kept what the last session left in it is lit by the next one
- Off is dark and a put-back is complete, also with a fifth of the datagrams lost; a lost one leaves no
  wrong picture
- left in the middle of a film, with answers to the last frames still on their way, none of them stands for the
  end
- late and doubled answers are not believed, one lost answer changes nothing, a refusal is noticed
- never faster than its gap, a cable's gap is its wire time, no datagram is fragmented, a still picture
  rests, and an answer that takes three seconds holds no frame
- 5 or 30 s without power, or a cable pulled and plugged in again, and the picture is back without a press
- a person's choice in the brand's app is left alone where the light tells it, and the light is then as if
  we had never been there; `keeps_ours` names the choices after which it cannot be. A light is never called
  lit while it shows something else. All of it over a still picture and over a film, there with answers that
  take longer than the next frame
- a pause, twice, with and without a crash in it: the picture comes back, and at the end the user's light;
  `loses_in_a_pause` names what cannot. A light somebody has lit in the pause is theirs
- a crash, and `enter` stopped after each of its steps: the user's light comes back
- a layout longer than the light is cut, a shorter one leaves the rest dark
- `pair`, `parts`, `look`, `enter` and `leave` end on a light that has gone, within their time, and
  `leave` does not say it got through. The same scripts, the stream and a damaged `Before` survive
  answers that are cut, bent or lack a field

What it cannot show is what a real light displays, how late, and whether the document is right.

```
cargo test -p lights                                        (in src-tauri)
cargo clippy -p lights --all-targets -- -D warnings
```

WLED and the strips are also compared with what the app sends, bit for bit: three files in `tests/today` hold
light and the packets the app's encoders make of it, with every rounding, white tone and packet length, and
the pace of a cable at every speed. **The app is held to the same files** by
`the_drivers_are_held_to_what_the_app_sends` (`led_output/driver_frames_tests.rs`), so neither side changes a
byte alone. After a wanted change `cargo test --lib write_the_drivers_frames -- --ignored` writes them.

## The brands

| Brand | Way in | State |
|---|---|---|
| [`lumasync`](lumasync.md), [`adalight`](adalight.md) | serial | same bytes as the app |
| [`wled`](wled.md) | UDP, HTTP | same bytes as the app |
| [`ddp`](ddp.md) | UDP | also for ESPHome, with its white LED up to 367 LEDs |
| [`sacn`](sacn.md) | UDP | |
| [`artnet`](artnet.md) | UDP | found by search. Offered only once its credit is shown, see the note |
| [`skydimo`](skydimo.md) | serial | says its model, which brings the count |
| [`awa`](awa.md), [`tpm2`](tpm2.md) | serial | |
| [`sp616e`](sp616e.md) | serial | never answers, so the user says whether it lit |
| [`govee`](govee.md) | UDP | ten models in its table bring their count; another one asks for it |
| [`lifx`](lifx.md) | UDP | bulbs, strips and matrices |
| [`nanoleaf`](nanoleaf.md) | UDP, HTTP | panels, the 4D strip and Essentials |
| [`wiz`](wiz.md) | UDP | one colour for each bulb |
| [`robobloq`](robobloq.md) | HID | |
| [`robobloq_serial`](robobloq_serial.md) | serial | needs the USB name, see above |
| [`beelight`](beelight.md) | serial | |
| [`nanoleaf_usb`](nanoleaf_usb.md) | HID | the strip and the desk dock |
| [`twinkly`](twinkly.md) | UDP, HTTP | frame versions 1 to 3, places, white |
| [`yeelight`](yeelight.md) | UDP, JSON over TCP | lamps with a UDP session. The Cube is refused; the halves of the light bar are left out on purpose |
| [`asus`](asus.md) | HID | |
| [`gigabyte`](gigabyte.md) | HID | two headers, four on an IT5711 |
| [`msi`](msi.md) | HID | the boards of its list. Last to be switched on: its settings can reach flash |
| [`openrgb`](openrgb.md) | TCP | one light per controller |
| [`lamp_array`](lamp_array.md), [`lg_monitor`](lg_monitor.md) | HID | |

All of them are written and pass the checks. Which ones the app offers stands in `src/drivers/mod.rs`: all
but `lifx` and `artnet`, whose makers' conditions are open, and `robobloq`, `robobloq_serial`, `msi` and
`lg_monitor`.

No driver but the first three has been tried on a real light. The page does not say so, since nobody could act on it: a light
that does not do as its driver thinks is mended from the report its owner sends.

## Left out, and when it would fit

| Not built | It would fit when |
|---|---|
| Asking a light at once when the system reports a UDP write as refused | five seconds until a Nanoleaf is noticed as taken turn out to be too long |
| Telling a driver that a question stayed unanswered | somebody sees a light wake from a short power cut in an old scene. It would overwrite a choice made in the same seconds |
| A ceiling on messages for some lights of a brand only | somebody has more than eight LIFX lights and they slow down |
| Streaming to a LIFX bulb with firmware 1 all the same | an owner of one shows that it survives a stream |
| A supply measured on the encoded bytes | the owner of a Nanoleaf dock finds it too dark. Now it is darker than it has to be, never brighter |
| RTS beside DTR for a serial port of a brand (a strip of the app's own has it, `device-output.md`) | a Beelight strip or a Pico stays silent without it |
| A smallest gap for a serial kit | an AWA strip shows harm from frames its firmware drops |
| The outline of a cell | the room draws panels in their true shape |
| One OpenRGB light for each header of a board | somebody drives two strips through OpenRGB. `Link::held` is there for it |
| The two halves of the Yeelight light bar | the lamp shows that it takes a brightness with each colour |
| Another port than LIFX's own | a real light names one |

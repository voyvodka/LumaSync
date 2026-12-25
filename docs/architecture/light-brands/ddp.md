# DDP, and ESPHome

Any controller that takes DDP and is not WLED, and ESPHome, which has no DDP and takes WLED's realtime
format instead: `Setup::variant` is then `Drgb`. Both are set up by address and count. WLED itself has
[its own driver](wled.md), because it can be asked.

## DDP

From the [protocol](http://www.3waylabs.com/ddp/) (HTTP only), UDP 4048.

- 480 pixels to a packet, 360 with a white LED each, so 1440 bytes either way. The offset counts bytes.
- The type is `0B` for red, green and blue and `1B` with white, eight bits to a channel. The app sends WLED
  the older `01`; every receiver read so far takes `0B`, and `1B` is the only way to say white.
- The push flag stands on the last packet alone, so a long strip changes at once.
- 30 frames a second, a careful rate: nobody has measured one for these. A changed picture goes out three
  times, a still one once a second.
- **The end is black, also when the light is given back.** The protocol has no end. Tasmota holds the last
  picture for good; a controller with a picture of its own shows it after its timeout, as before.

## ESPHome

From its `wled` effect (`wled_light_effect.cpp`, e0154eee, GPL-3.0: read for what it does, nothing taken),
UDP 21324. The user writes that effect into the device's file and has it on.

- One datagram for up to 490 LEDs, 367 with white. Beyond that several with a start index; for those it has
  no format with white, so white is then mixed from the three colours.
- ESPHome corrects each of the four channels by itself. So white is taken out of the light before the curve
  and the four are encoded after that: taken out of the encoded values, a warm white came out dim and grey.
- **It goes dark by itself after the seconds in each packet, here five.** The still picture comes once a
  second, and its developers have seen Wi-Fi stall for up to three; two seconds, as WLED gets, would blink.
  A crash of the app leaves the last picture for those five.
- **The end is a packet without colours that ends the wait:** dark a second later.
- It corrects brightness itself, with a `gamma_correct` of 2.8 unless the file says otherwise. So it gets
  its colours through the opposite curve. With `gamma_correct: 1` the picture is too bright. The light's own
  brightness applies on top, so it should stand at 100 %.

Its other way in is sACN, which holds the last picture and shows a white LED in RGB mode: see
[`sacn.md`](sacn.md).

## Limits

- Neither can be found nor answers. The address is the identity, and a dead one looks like a working one.
  The protocol has a question for the status, with a MAC in the answer; no receiver read so far answers it,
  so it is not asked.
- **Tasmota** (`xlgt_01_ws2812.ino`, 898ae4b) keeps only the last packet that waits, reads no offset, and
  shows nothing when a packet holds fewer pixels than it has. So 480 LEDs at most, and the count has to be
  its own. A bulb takes the first pixel. The user chooses the DDP scheme there. **It reads three bytes to a
  pixel whatever the type says,** so "white LED" has to stay off, or the colours shift from the second pixel
  on.
- **Hyperk** takes both formats and goes dark 6.5 s after the last packet.
- A controller sold as DDP may want its colours in another order; the user says which.

Only a real one shows whether it takes more than 30 frames a second, what it does when the packets stop,
and how close the picture on ESPHome is.

The bytes in the tests: the example of [`ddp-rs`](https://crates.io/crates/ddp-rs) (MIT, c914cb9) with the
type worked out again from the protocol's table. No code was taken.

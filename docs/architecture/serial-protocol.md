# LumaSync serial protocol

The byte-level contract between the LumaSync host and a USB LED controller. It is the single
source for both sides: the host code in `src-tauri/` and any firmware written against it cite this
file, and neither restates it.

**No LumaSync firmware ships yet; an unpublished reference sketch for the ATmega328P implements
section 1 for hardware validation.** Section 1 describes what the host ships and sends today;
section 2 is planned for the first firmware release and nothing in it is implemented on either
side. Why the link is 115 200 baud, why the port is allowlisted, and the DTR reset trap are
decisions recorded in [`device-output.md`](device-output.md); this file only states the wire.

## 1. Shipped — protocol v1

**Neither framing changes under a flashed device.** Firmware in the field is the other half of this
contract and does not update with the app, so a wire change arrives as a profile the user selects
or a version the handshake gates (1.5), never in place.

### 1.1 Serial link

| Parameter | Value | Source |
|---|---|---|
| Baud rate | 115 200; with Adalight also the one picked for the strip | `DEFAULT_CONNECT_BAUD_RATE` `commands/device_connection.rs`; `DEFAULT_SERIAL_BAUD`, `SERIAL_BAUD_RATES`, `effective_serial_baud` `commands/led_output/wire.rs` |
| Framing | 8 data bits, no parity, 1 stop bit, no flow control | `serialport` builder defaults — `device_connection.rs` (connect and health check), `led_output/serial.rs` |
| Throughput | baud / 10 bytes/s (10 bit-times per byte), 11 520 at 115 200 | `wire_duration` `commands/led_output/wire.rs` |
| Settle after open | 2 000 ms before the first byte | `BOOTLOADER_SETTLE_DELAY_MS` `device_connection.rs`, `led_output/serial.rs` |

**DTR.** On macOS and Linux opening the port asserts DTR and RTS, which auto-resets Arduino-class boards. On Windows
both stay low, except for a chip with USB of its own, which reads nothing then (`device-output.md`). The host therefore
waits the settle delay after *every* open before writing (on the output path, the port's writer
thread waits it, not the caller), and keeps the output handle open across
mode changes so that streaming does not reboot the board. A device must assume it can be reset at
any time the host opens the port, and must be ready to parse within 2 s of reset.

**Host timeouts.**

| Operation | Timeout | Source |
|---|---|---|
| Handshake per-read poll | 50 ms | `HANDSHAKE_PORT_READ_TIMEOUT_MS` `device_connection.rs` |
| Handshake window, health check | 2 000 ms | `HANDSHAKE_ROUND_TRIP_TIMEOUT` `device_connection.rs` |
| Handshake window, connect | 250 ms | `CONNECT_HANDSHAKE_TIMEOUT` `device_connection.rs` |
| Handshake window, first connect of a new strip | 2 000 ms, a PING every 250 ms | `NEW_STRIP_HANDSHAKE_WINDOW` `device_connection.rs` |
| Output frame write | 500 ms | `OUTPUT_TIMEOUT_MS` `led_output/serial.rs` |

### 1.2 Data frame (host → device)

LumaSync's own framing, selected by `FirmwareProfile::LumaSyncV1` (`led_output/wire.rs`), which is also what a
strip with no saved profile reads as. A strip added now starts on what its controller answers
([`device-output.md`](device-output.md), "A new strip's firmware"). Encoded by
`encode_lumasync_v1_packet` (`led_output/encode.rs`) for 3-byte pixels and
`encode_sk6812_packet` (`led_output/encode.rs`) for 4-byte pixels; every write is dispatched through
`encode_packet_for_output` (`led_output/encode.rs`).

```text
Offset  Width      Field
0       2          magic         = AA 55
2       1          brightness    u8, 0..255
3       2          led_count     u16 little-endian — LEDs, not bytes
5       N × bpp    pixels        bpp = 3 or 4, see 1.3
5+N×bpp 1          checksum      XOR of every preceding byte, magic included
```

Total `6 + N × bpp` bytes (`LED_FRAME_HEADER_BYTES`, `led_output/wire.rs`).

- **brightness** is `floor(clamp(b, 0, 1) × 255)` (`led_output/encode.rs`). The host does **not**
  scale pixel values by it — applying it is the device's job.
- **led_count** is the length of the strip, not of its layout: LEDs that get no light are in the frame, black
  ([`device-output.md`](device-output.md), "Every frame has the length of the strip"). After a strip was given a shorter
  layout, a few frames still go to its old end. It saturates at 65 535 (`led_output/encode.rs`). A device may read and checksum a longer
  frame than it drives and show its first N LEDs. It should reject counts above a sanity bound, so
  that a false lock on `AA 55` inside pixel data cannot swallow the frames that follow while it
  waits for tens of kilobytes that never come.
- **checksum** covers the whole frame (`led_output/encode.rs`, in both encoders).

Worked example, one LED, brightness 0.5, colour `(255, 0, 128)` after the default 2.2 gamma
(pinned by `solid_payload_encodes_to_deterministic_packet`, `led_output/encode_tests.rs`):

```text
AA 55 7F 01 00 FF 00 38 46
```

### 1.3 Pixel layouts

`LedChipType` (`led_output/wire.rs`) chooses the pixel layout together with the framing (see below);
`WirePixelLayout::bytes_per_pixel` is at `led_output/wire.rs`.

| Chip type | bpp | Bytes per pixel, in order |
|---|---|---|
| `ws2812b-grb` (default) | 3 | `R G B` |
| `sk6812-rgbw` | 4 | `R' G' B' W` |

**Pixel bytes are logical R, G, B by default — never the chip's order.** Despite the `ws2812b-grb`
name, the host sends red first. The device reorders into its strip's colour order, which is
whatever its build compiled in. A strip that shows red and green swapped is a device build with the
wrong order, not a host bug.

**The host can correct that order without a reflash.** `LedColorOrder` (`led_output/wire.rs`, persisted
as the strip's `hardware.colorOrder`) permutes the three colour bytes after correction: wire slot `i` carries logical
channel `order[i]`, so `grb` sends G, R, B. It is *relative* — a correction applied on top of
whatever the firmware already does, not the strip's datasheet order — so the right value for a
strip with red and green swapped is `grb` whatever the chip's data sheet says. `rgb` is the
identity and every byte stays as it was before the setting existed. On RGBW only R'G'B' move; W
stays fourth, because it is taken out before the order is applied. Both framings honour it; the
firmware never sees anything but three (or four) bytes per pixel. The variant order matches the
proposed TLV `0x02` numbering in §2.1.

**Pixels arrive fully corrected.** For every encoder the host applies saturation, dark areas, gamma, then
white point and tint, all in floating point (`EncoderPlan`, `led_output/correction.rs`), and decides each
byte once at the end (`OutputStage`, `led_output/output_stage.rs`; `picture-quality.md`, "One rounding, at
the end"). The bytes are light, so a device must not apply gamma again.

**RGBW** is split after every correction and before the rounding (`take_white`, `crates/lights/src/rounding.rs`).
With a neutral white LED `W = min(R, G, B)`, then `R' = R − W`, `G' = G − W`, `B' = B − W`. A strip whose
white was set to warm or cool (`hardware.whiteTone`) has a white that is a colour `(r, g, b)` of its own:
`W = min(R/r, G/g, B/b)`, and W times that colour comes off the three. Pinned by
`a_white_led_takes_over_the_shared_light` and `a_white_led_of_its_own_colour_takes_over_what_it_can_make`.

**RGBW exists only under LumaSync v1.** Adalight has no four-byte pixel, so Adalight with an SK6812
chip type falls back to the three-byte Adalight frame rather than dropping output
(`WirePixelLayout::for_output`, `led_output/wire.rs`).

### 1.4 Adalight frame, for comparison

Selected by `FirmwareProfile::Adalight`, which a new strip starts on when its controller does not answer. Encoded by `PacketEncoder` (`led_output/encode.rs`), as every serial frame is.
It exists so LumaSync can drive firmware that already speaks Adalight; it is not LumaSync's own
format, and the two are not interchangeable.

```text
Offset  Width   Field
0       3       magic      = 41 64 61   ("Ada")
3       2       count − 1  u16 big-endian
5       1       header_chk = HIGH ^ LOW ^ 0x55   (header only)
6       N × 3   pixels     R G B, corrected as in 1.3 and dimmed by brightness
```

| | LumaSync v1 | Adalight |
|---|---|---|
| Magic | `AA 55` | `41 64 61` |
| Count | `N`, little-endian | `N − 1`, big-endian |
| Brightness byte | yes | **none** |
| Checksum | XOR of the whole frame, trailing | `HIGH ^ LOW ^ 0x55`, header only |
| RGBW | yes | no |
| Handshake | PING / PONG | none |

Adalight has no brightness field, so the host dims the corrected light before it is rounded to bytes,
the same way `CorrectedWledSink` does: bytes scaled afterwards lost most of a dark scene. Brightness 1.0
leaves every byte unchanged.
Before that the brightness setting never reached an Adalight device. Pinned by
`adalight_header_is_byte_exact` (`led_output/encode_tests.rs`), `adalight_has_no_brightness_byte`
(`led_output/encode_tests.rs`) and `adalight_scales_brightness_into_the_corrected_pixels`
(`led_output/sink_tests.rs`).

### 1.5 Handshake

Implemented in `commands/device_handshake.rs`. Both frames share the `AA 55` magic
(`FRAME_MAGIC`, `device_handshake.rs`) and a trailing XOR over every preceding byte.

**PING, host → device** (`encode_handshake_ping`, `device_handshake.rs`), 5 bytes, always
identical:

```text
AA 55 10 00 EF
      │  │  └ XOR of the four bytes before it
      │  └ payload length = 0
      └ opcode PING (HANDSHAKE_OPCODE_PING, device_handshake.rs)
```

**PONG, device → host** (`decode_handshake_pong`, `device_handshake.rs`), 7 bytes:

```text
Offset  Width  Field
0       2      magic             = AA 55
2       1      opcode            = 11   (HANDSHAKE_OPCODE_PONG)
3       2      firmware_version  u16 little-endian, (major << 8) | minor
5       1      firmware_format   low nibble:  framing       1 = LumaSync v1, 2 = Adalight
                                 high nibble: pixel layout  0 = RGB (3 bpp), 1 = RGBW (4 bpp)
6       1      checksum          XOR of bytes 0..6
```

Example, firmware 1.4 expecting LumaSync v1 frames with RGB pixels: `AA 55 11 04 01 01 EA`. With
RGBW pixels byte 5 is `11` and the checksum `FA`.

The PONG stays 7 bytes with the checksum at offset 6 — every shipped host decodes exactly that.
Byte 5 was a plain profile byte (`01`/`02`) before the layout nibble existed; those values still
read as RGB, so firmware built against the old table is unchanged. A nibble the host does not
know, or RGBW under Adalight framing (Adalight has no four-byte pixel), is rejected as
`SERIAL_HEALTH_PROTOCOL_ERROR`.

The format byte states what the device expects; the host compares it with the user's settings and
shows a mismatch — the framing on the firmware-profile picker, the layout on the chip-type picker —
rather than switching on its own. That comparison runs in the frontend only:
`SERIAL_HEALTH_FIRMWARE_MISMATCH` is declared in `device.ts`, but no Rust path emits it
(`scripts/verify/contract-phantom-baseline.txt`).

**Versions.** The host speaks to `MIN_FW_VERSION` (1.0) through `MAX_FW_MAJOR`.x (1.x)
(`device_handshake.rs`). Two rules keep that window safe to widen:

- **Minors are additive.** A 1.y firmware accepts everything a 1.x host sends for x ≤ y.
- **Every major keeps accepting v1 data frames under `AA 55`.** A future major may add frames; it
  may not stop understanding §1.2.

So a version outside the window gates features, never streaming: the host reports
`SERIAL_HEALTH_VERSION_MISMATCH` as a warning — on a HANDSHAKE step that still passes, and in the
connect status's `details` — and keeps sending v1 frames.

**When the host sends PING.**

- **On connect**, on the same handle, after the settle delay, with a 250 ms window
  (`CONNECT_HANDSHAKE_TIMEOUT`); a LumaSync firmware answers in about 12 ms. An answer populates
  the port's entry in the registry (`SerialOutputStatus.firmware`). Silence or garbage leaves it absent and connects exactly as a
  device that was never asked — Adalight and older sketches cost the 250 ms and nothing else.
  On a port no saved strip is on, the PING goes out again every 250 ms for up to 2 s
  (`probe_until_answered`): the answer picks the new strip's framing
  ([`device-output.md`](device-output.md), "A new strip's firmware"), a PING sent while the board
  still boots is lost, and a board that greets first must not pass for one that cannot answer.
  A saved strip's port that itself fails under the PING, as on an unplug, still connects, with the
  OS error in the status's `details`. On a port no saved strip is on, that connect fails instead, so
  no strip is made on a firmware nobody was asked about.
  Connect then closes the handle as before; the output path opens its own (§1.1, DTR).
- **In the serial health check**, on a freshly opened handle, after the settle delay, with a 2 s
  window — it replaced an open-and-close check that passed a board with nothing flashed. The PING
  goes out whatever profile is selected. A device that does not answer fails the `HANDSHAKE` step non-fatally with
  `SERIAL_HEALTH_HANDSHAKE_TIMEOUT`, and the user is told to try the Adalight profile; a malformed
  reply is `SERIAL_HEALTH_PROTOCOL_ERROR`. An I/O error on the port, as when the strip is pulled out
  mid-check, is `SERIAL_HEALTH_IO_ERROR`, with the OS error in the step's `details` and the log.

A firmware that parses `AA 55` as a data frame without the PING rule below, and without a count
bound (§1.2), reads a PING as the start of a 61 184-LED frame. Every connect now sends one.

**How the host reads the reply.** `perform_handshake` (`device_handshake.rs`) accumulates
reads across the 2 s window and resynchronises on `AA 55` (`ResponseReader`): bytes before the
magic are skipped, a PONG split across reads is reassembled, and a frame that fails validation is
stepped past in case a real PONG follows. It returns on the first valid PONG, so the reported
round-trip time is the time to that PONG. If the window closes without one, the last rejected
frame's error is reported, and noise with no frame in it counts as a protocol error rather than a
timeout.

**Telling a PING from a data frame.** Byte 2 is an opcode in a PING and a brightness in a data
frame, and `0x10` is a valid brightness, so the opcode alone cannot decide. A device treats the
five bytes `AA 55 10 00 EF` as a PING. Read as a data frame, those bytes would mean brightness 16
and `led_count = 0xEF00` (61 184 LEDs) — a count no device accepts — so the rule has no false
positive in practice. A data frame of brightness 16 and zero LEDs is `AA 55 10 00 00 EF`: its fifth
byte is `00`, not `EF`.

A device should answer a PING at any time, including between data frames, and resume parsing data
frames afterwards.

### 1.6 Link budget

The host paces frames to what the link can carry, twice, by the LEDs in the frame and not those of the layout. `frame_wire_bytes`, `frame_wire_time_ms`
and `link_max_fps` (`led_output/wire.rs`) compute it from the speed of the link;
`SerialSendBudget` (`commands/lighting_mode/pacing.rs`) clamps the worker's send interval to the
writer's pace below, rounded up to a millisecond, and flags a strip as link-constrained below 30 fps (`LINK_CONSTRAINED_FPS`). Only a serial sink gets this
budget; WLED does not (`resolve_quality_config`).

The serial writer thread then paces the bytes themselves: after starting a packet it takes no
other for `wire_duration` plus 2 %, and above 115 200 the time the board shows the frame as well (`link_pacing`, `led_output/wire.rs`, which the worker's interval comes from too), and a packet queued
meanwhile replaces the one waiting. The OS buffer therefore never holds more than the packet in
flight, so latency cannot grow behind a backlog, and nothing waits for the bytes to drain.

164 LEDs is 498 bytes in RGB — 23 fps — and 662 bytes in RGBW — 17 fps. At the ceiling the link is
continuously busy: there is no idle gap between frames. Pinned by
`a_164_led_strip_is_capped_by_the_link_at_23_fps` (`led_output/wire_tests.rs`).

## 2. Planned — firmware ≥ 2.0

> **Not yet shipped. No LumaSync firmware ships yet; an unpublished reference sketch for the
> ATmega328P implements section 1 for hardware validation.** Nothing in this section is
> implemented on the host or on any device. It is the agreed shape for the first companion firmware release, and details marked
> *proposed* may still change before that release. A 1.x device implements section 1 only and
> remains valid.

Every planned frame uses the handshake shape of 1.5: `AA 55`, opcode, payload length (u8), payload,
XOR of every preceding byte.

### 2.1 Device information — INFO_REQ `0x12` / INFO_RSP `0x13`

The host sends INFO_REQ only after a PONG whose `firmware_version` is `0x0200` or higher. A lower
version gets PING and data frames only.

```text
INFO_REQ  host → device   AA 55 12 00 ED
INFO_RSP  device → host   AA 55 13 <len> <TLV…> <xor>
```

`len` is the byte length of the TLV block. Each TLV is `type u8, length u8, value`. **The host skips
any TLV type it does not know, using its length** — new fields are added as new types, never by
changing an existing one.

| Type | Field | Value |
|---|---|---|
| `0x01` | chip | u8: `1` ws2812b, `2` sk6812-rgbw, `3` apa102, `4` sk9822 |
| `0x02` | compiled colour order | u8 — *proposed*: `0` RGB, `1` RBG, `2` GRB, `3` GBR, `4` BRG, `5` BGR; on RGBW, W is always last |
| `0x03` | led_count | u16 little-endian — LEDs the build drives |
| `0x04` | max_baud | u32 little-endian — highest rate the device accepts through SET_BAUD |
| `0x05` | capabilities | bitfield, *proposed* u32 little-endian: bit 0 RGBW frames, bit 1 hardware brightness, bit 2 SET_BAUD; unknown bits ignored |

What the host does with it: a `chip` that disagrees with the user's chip type, or a `led_count` that
disagrees with the calibration, is surfaced to the user the way a firmware-profile mismatch is —
never corrected silently. The compiled colour order is displayed. It does not become the host-side
colour-order value: that setting is relative to the firmware (§1.3), so knowing the compiled order
tells the user what the strip receives, and the host setting stays `rgb` unless the two disagree.

### 2.2 Baud negotiation — SET_BAUD `0x14` / ACK `0x15`

Ships in the first firmware release. Offered only when capabilities bit 2 is set, and only to a
rate no higher than `max_baud`.

```text
SET_BAUD  host → device   AA 55 14 04 <baud u32 LE> <xor>
ACK       device → host   AA 55 15 04 <baud u32 LE> <xor>    (proposed: echoes the accepted rate)
```

1. The host sends SET_BAUD while not streaming, at the current rate.
2. The device replies with ACK **at the old rate**, waits for its transmitter to drain, then switches.
3. The host, on the ACK, switches the rate **on the handle it already has** — reopening would assert
   DTR and reset the board — and sends a PING at the new rate within about 500 ms.
4. A PONG at the new rate completes the switch. With no ACK, or no PONG, the host stays at (or
   returns to) 115 200.
5. **Device watchdog:** if no valid PING arrives at the new rate within its window, the device falls
   back to 115 200 on its own. Its window must be longer than the host's 500 ms so a slow host does
   not strand it.

A refused rate gets no ACK. The host treats that as refusal, not as a fault.

Byte 2 of a SET_BAUD is a plausible brightness (20), and its length byte a plausible LED count, so a
data frame can collide with it. *Proposed:* the device honours SET_BAUD only as the first frame after
it has answered an INFO_REQ, and only with a verified checksum and a rate it advertised; anywhere
else the bytes parse as a data frame. INFO_REQ needs no such rule — like PING, its fixed bytes read
as an impossible LED count.

**Host consequence:** none for the link budget in 1.6, which already follows the speed of the
connection. Adalight has no handshake to negotiate with; there the user picks the speed the sketch was
built for ([`device-output.md`](device-output.md)).

**`max_baud` is per microcontroller, not per USB bridge.** Every bridge on the allowlist goes well
past 1 Mbps; the board's own UART is the limit. A 16 MHz ATmega328P divides exactly to 500 000 and
1 000 000 and misses the common rates between (460 800, 921 600) by several percent, so a device
advertises only rates its clock divides cleanly. A faster link also leaves a bit-banging board less
room: the same interrupt-free `show()` (section 3) loses more incoming bytes at a higher rate, so on
such a board a higher baud corrupts a long strip sooner rather than making it faster. Advertise a
high `max_baud` only from firmware that drives the strip by DMA or a peripheral.

### 2.3 APA102 and SK9822

Supported natively by the same first firmware release. The host protocol does not change for them:

- The host sends ordinary v1 data frames, **3 bytes per pixel**, logical R G B. The link budget is
  the same as WS2812B.
- The device generates the clocked framing itself: a start frame of four `00` bytes; per LED, a
  header byte `0xE0 | level` followed by the three colour bytes in the chip's order; then the end
  frame.
- `level` is the 5-bit global brightness, derived from the v1 brightness byte —
  *proposed* `(brightness × 31 + 127) / 255`. Under the Adalight profile, which has no brightness
  byte, `level` is 31.
- End frame, chip-specific: APA102 needs at least `ceil(N / 16)` extra bytes to clock the data
  through the chain. SK9822 additionally latches on a reset frame, so it gets four `00` bytes before
  those `ceil(N / 16)` bytes. Sending the SK9822 form to both chips is safe.

Until that firmware exists, APA102 and SK9822 go through WLED (section 4).

## 3. Guidance for firmware

- **Separate repository.** Firmware does not live in this repo. It cites this file by its path in
  the LumaSync repository.
- **Permissive licence, written from scratch.** Implement from this specification only. Do not copy,
  port or translate code from Adalight sketches, Hyperion, Prismatik, Boblight or WLED — whatever
  their licence. Protocol shapes are fine to match; implementations are not to be lifted.
- **Resynchronise on the magic.** Parse with a state machine that hunts for `AA 55`. On a bad
  checksum or an out-of-range count, drop the frame and go back to hunting. `AA 55` can occur inside
  pixel data, so a false lock is possible; the count and checksum checks reject it within a frame.
- **Never block on an unknown opcode, and never wait forever for bytes.** Reset the parser to
  hunting if the line goes idle mid-frame for much longer than a byte time (87 µs at 115 200). A
  control frame the build does not implement is not an error to wait on — see 1.5 for how PING is
  recognised and 2.2 for SET_BAUD.
- **Show only verified frames.** Latch pixels to the strip after the checksum passes — never a
  partial or corrupt frame. LEDs past `led_count` keep their last value: the host darkens what it no longer
  lights by sending it black (1.2).
- **Apply brightness; do not apply gamma.** The host sends a brightness byte and gamma-corrected
  pixels (1.2, 1.3).
- **Nothing on the UART but protocol.** No boot banner and no debug output. The host skips bytes
  before a PONG (1.5), but a reply window holding only noise fails the handshake as a protocol error.
- **Mind the LED output while receiving.** At the link ceiling there is no gap between frames
  (1.6). Bit-banged WS2812B output disables interrupts for roughly 30 µs per LED, long enough to
  overrun the UART, so frames arriving during `show()` are corrupted and dropped. Prefer
  microcontrollers that drive the strip by DMA or a peripheral (ESP32 RMT, RP2040 PIO, SAMD DMA);
  on a bit-banging board, expect the effective frame rate to fall below the link ceiling.

## 4. The WLED route

Anything the serial path cannot drive today goes through WLED, which LumaSync already supports as
a sink over UDP — DDP by default, or DRGB/DNRGB (`WledProtocol`, `commands/wled_sink.rs`).

- **APA102 and SK9822** — WLED drives clocked strips natively. Wire the strip to a WLED controller
  (ESP32 or ESP8266) and choose the WLED sink in LumaSync.
- **Colour order** — WLED has a per-output colour-order setting, so the order is set on the device.
  The host-side colour order (§1.3) is serial-only and never applied to WLED output; applying both
  would correct the order twice.

Over WLED the host sends RGB with the brightness in the pixel values, because DDP and DRGB have
no brightness field (`CorrectedWledSink`, `wled_sink.rs`). The serial link budget does not
apply. WLED is driven over its documented protocols only; no WLED code is used.

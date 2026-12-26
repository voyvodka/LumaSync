//! `WledUdpSink` -- `LedSink` implementation for WLED over DDP or WLED's own
//! realtime UDP family (DRGB, promoted to DNRGB once a frame outgrows one
//! datagram).
//!
//! DDP packet layout (header = 10 bytes, then RGB payload):
//!  Byte 0:    flags     -- 0x40 (version=1), | 0x01 push, set on the LAST chunk only
//!  Byte 1:    sequence  -- 1..=15 in the low four bits, then back to 1; 0 means "unused"
//!  Byte 2:    type      -- 0x01  (RGBRGB... data)
//!  Byte 3:    data-type -- 0x01  (8-bit RGB)
//!  Bytes 4-7: offset    -- big-endian u32, a BYTE offset into the frame
//!  Bytes 8-9: length    -- big-endian u16, payload bytes in THIS datagram
//!  Bytes 10+: payload   -- R G B per LED in strip order
//!
//! WLED realtime UDP (<https://kno.wled.ge/interfaces/udp-realtime/>): byte 0
//! selects the protocol and byte 1 is the timeout in seconds. DRGB (byte 0 = 2)
//! carries `[R,G,B]` per LED from byte 2 and updates every LED from index 0;
//! DNRGB (byte 0 = 4) inserts a big-endian **LED index** at bytes 2-3 so a
//! frame can be split across datagrams.
//!
//! Both offsets are easy to confuse and are not the same unit: DDP's is a byte
//! offset, DNRGB's is an LED index.
use std::net::{Ipv4Addr, SocketAddrV4, UdpSocket};
use std::sync::atomic::{AtomicU8, Ordering};

use super::led_output::correction::oklab::Oklab;
use super::led_output::output_stage::{OutputStage, Rounding};
use super::led_output::{ColorCorrectionConfig, EncoderPlan};
use super::led_sink::LedSink;
use crate::models::strip_tape::{StripRun, StripTape};

const DDP_FLAGS_VERSION_1: u8 = 0x40;
const DDP_FLAG_PUSH: u8 = 0x01;
const DDP_TYPE: u8 = 0x01;
const DDP_DATA_TYPE: u8 = 0x01;
const DDP_HEADER_LEN: usize = 10;

/// Payload bytes per DDP datagram. A multiple of 3 so a chunk never splits a
/// pixel, and 1440 + 10 header + 8 UDP + 20 IP = 1478 stays inside a 1500-byte
/// MTU. Above it the datagram IP-fragments, which wired LAN usually survives
/// and Wi-Fi -- what most WLED boards are on -- does not.
const DDP_MAX_PAYLOAD_BYTES: usize = 1440;
const DDP_LEDS_PER_PACKET: usize = DDP_MAX_PAYLOAD_BYTES / 3;

const REALTIME_PROTO_DRGB: u8 = 2;
const REALTIME_PROTO_DNRGB: u8 = 4;

/// Seconds WLED waits after the last realtime packet before reverting to its
/// own effects. The pipeline sends at 20 Hz, so 2 s absorbs 40 missed frames of
/// Wi-Fi jitter while still releasing the strip promptly if the host dies. The
/// docs recommend 1-2; 255 would mean "never revert" and would leave a frozen
/// frame on the strip after a crash.
const REALTIME_TIMEOUT_SEC: u8 = 2;

/// Per-packet LED ceilings from the WLED realtime docs. DRGB spends 2 header
/// bytes, DNRGB 4 -- hence one LED fewer.
const DRGB_MAX_LEDS: usize = 490;
const DNRGB_MAX_LEDS_PER_PACKET: usize = 489;

/// DNRGB addresses its start LED with a big-endian u16, so no realtime frame
/// can reach past index 65535.
const DNRGB_MAX_ADDRESSABLE_LEDS: usize = u16::MAX as usize + 1;

/// On-wire protocol used by `WledUdpSink`.
///
/// WARLS is deliberately absent. It spends 4 bytes per LED to carry an index
/// for sparse updates this pipeline never sends -- 33% more bandwidth for a
/// capability nothing uses -- and caps at 255 LEDs. DNRGB is absent for the
/// opposite reason: it is not a user-visible choice but the promotion
/// `Drgb` takes automatically once a frame outgrows one datagram.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub enum WledProtocol {
    /// DDP (Distributed Display Protocol), WLED DDP input port 4048.
    #[default]
    Ddp,
    /// WLED realtime UDP on the notifier port (default 21324): DRGB, or DNRGB
    /// once the frame needs more than one datagram.
    Drgb,
}

impl WledProtocol {
    /// How many LEDs the datagrams a frame of `leds` needs can hold.
    fn room_for(self, leds: usize) -> usize {
        let (first, each) = match self {
            Self::Ddp => (DDP_LEDS_PER_PACKET, DDP_LEDS_PER_PACKET),
            Self::Drgb => (DRGB_MAX_LEDS, DNRGB_MAX_LEDS_PER_PACKET),
        };
        if leds <= first {
            first
        } else {
            leds.div_ceil(each) * each
        }
    }
}

/// How many frames at the start of a run go to the end of a device that is longer than its layout by whole
/// datagrams: one that is lost is not sent again.
const FRAMES_TO_THE_END: u8 = 3;

pub struct WledUdpSink {
    ip: std::net::Ipv4Addr,
    port: u16,
    /// What the panel said it has, from discovery: `report_length_mismatch`.
    led_count: u16,
    protocol: WledProtocol,
    socket: Option<UdpSocket>,
    endpoint: Option<SocketAddrV4>,
    sequence: AtomicU8,
    /// One datagram at a time is written here and sent, so a frame reuses it.
    packet: Vec<u8>,
    /// One report per `start()`. A mismatch is a property of the pairing, not
    /// of a frame, so logging it per frame would be 20 identical lines a
    /// second and nobody would read any of them.
    length_checked: bool,
}

impl WledUdpSink {
    /// Build a sink targeting `ip:port`. The UDP socket is not opened until `start()`.
    pub fn new(ip: std::net::Ipv4Addr, port: u16, led_count: u16, protocol: WledProtocol) -> Self {
        Self {
            ip,
            port,
            led_count,
            protocol,
            socket: None,
            endpoint: None,
            sequence: AtomicU8::new(1),
            packet: Vec::new(),
            length_checked: false,
        }
    }

    /// The LEDs the user has said are there against the panel's own count, which nothing makes agree. Not
    /// the length of the frame, which can go on past them in black. The panel ignores what is past
    /// its end, so the tail of a layout that is too long never lights, and what a layout that is too short
    /// leaves over stays dark. Both without an error anywhere, which is why this is worth a line.
    fn report_length_mismatch(&mut self, said: usize) {
        if self.length_checked {
            return;
        }
        self.length_checked = true;
        if usize::from(self.led_count) == said || self.led_count == 0 {
            return;
        }
        log::warn!(
            "WLED_LENGTH_MISMATCH: {} reports {} LEDs but LED Setup has {}. The panel ignores what is \
             past its end, and LEDs no layout uses stay dark, so {} never light. Re-run LED Setup, or \
             correct the panel's length in WLED.",
            self.ip,
            self.led_count,
            said,
            said.abs_diff(usize::from(self.led_count)),
        );
    }

    /// `colors`, of which the first `lit` are the layout's and the rest is black.
    fn send_strip(&mut self, colors: &[[u8; 3]], lit: usize) -> Result<(), String> {
        let Self {
            socket,
            endpoint,
            sequence,
            packet,
            protocol,
            ..
        } = self;
        let (socket, endpoint) = match (socket.as_ref(), *endpoint) {
            (Some(s), Some(e)) => (s, e),
            _ => return Err("WLED_SINK_NOT_STARTED: send_frame called before start()".to_string()),
        };
        // Each datagram goes as soon as it is written. Stop at the first failed
        // chunk: pushing the rest adds partial state and still reports an error,
        // and the next frame lands in 50 ms.
        let send = |index: usize, total: usize, datagram: &[u8]| {
            socket.send_to(datagram, endpoint).map(|_| ()).map_err(|e| {
                format!(
                    "WLED_SEND_FAILED: UDP send_to {endpoint} failed on chunk {}/{total} -- {e}",
                    index + 1
                )
            })
        };
        match protocol {
            WledProtocol::Ddp => for_each_ddp_packet(colors, lit, sequence, packet, send),
            WledProtocol::Drgb => for_each_realtime_packet(colors, packet, send),
        }
    }
}

/// While a list is here every socket stays open in it, so that a test can tell the sinks apart by
/// their ports.
#[cfg(test)]
pub(crate) static KEPT_SOCKETS: std::sync::Mutex<Option<Vec<UdpSocket>>> =
    std::sync::Mutex::new(None);

impl LedSink for WledUdpSink {
    fn start(&mut self) -> Result<(), String> {
        if self.socket.is_some() {
            return Ok(());
        }
        // A loopback target (only tests have one; discovery refuses it) binds loopback too: an
        // all-interfaces bind asks Windows' firewall about every freshly hashed test binary.
        let local = if self.ip.is_loopback() {
            Ipv4Addr::LOCALHOST
        } else {
            Ipv4Addr::UNSPECIFIED
        };
        let socket = UdpSocket::bind(SocketAddrV4::new(local, 0))
            .map_err(|e| format!("WLED_SOCKET_BIND_FAILED: could not bind UDP socket -- {e}"))?;
        #[cfg(test)]
        if let Some(kept) = KEPT_SOCKETS.lock().unwrap().as_mut() {
            kept.push(socket.try_clone().expect("a second handle"));
        }
        let endpoint = SocketAddrV4::new(self.ip, self.port);
        self.socket = Some(socket);
        self.endpoint = Some(endpoint);
        Ok(())
    }

    fn send_frame(&mut self, colors: &[[u8; 3]]) -> Result<(), String> {
        self.send_strip(colors, colors.len())
    }

    fn stop(&mut self) -> Result<(), String> {
        // Re-armed so the next session reports again: the calibration or the
        // panel may have changed in between, and a stale "already told you"
        // would hide the new mismatch.
        self.length_checked = false;
        self.socket = None;
        self.endpoint = None;
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// WledSinkConfig — snapshot for rebuilding a fresh WledUdpSink on demand
// ---------------------------------------------------------------------------

/// Snapshot of the config needed to (re)build a `WledUdpSink`.
///
/// `SerialSink` is rebuilt fresh from `port_name` on every worker/Solid-write
/// start rather than kept alive across mode changes — a Solid hold keeps its
/// WLED sink only for as long as that Solid mode runs (sinks are cheap,
/// mostly-stateless per-frame constructs; only the transient resource, a
/// serial handle or a UDP socket, is short-lived).
/// `WledSinkConfig` gives the lighting runtime the same option for WLED:
/// `LocalOutputRegistry` holds this for the bound device (the connect proved its
/// socket binds, then let it go), so `lighting_mode.rs` can build a fresh `WledUdpSink` per
/// mode-change without sharing a live trait object across threads or
/// freezing the config to whatever was true at connect time.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct WledSinkConfig {
    pub ip: Ipv4Addr,
    pub port: u16,
    pub led_count: u16,
    pub protocol: WledProtocol,
}

impl WledSinkConfig {
    pub fn build(&self) -> WledUdpSink {
        WledUdpSink::new(self.ip, self.port, self.led_count, self.protocol)
    }
}

// ---------------------------------------------------------------------------
// CorrectedWledSink — LedSink adapter applying the shared correction pipeline
// ---------------------------------------------------------------------------

/// `LedSink` adapter that applies the shared gamma/Kelvin/saturation
/// correction pipeline, plus host-side brightness scaling, before forwarding
/// to a `WledUdpSink`.
///
/// `WledUdpSink` stays a pure DDP/DRGB transport with no correction concept,
/// unlike `SerialSink`, which folds correction AND brightness (a header byte,
/// or scaled pixels under Adalight) into its own `send_frame`
/// (`encode_packet_for_output`). WLED has no on-wire
/// brightness field — DDP/DRGB ship raw RGB and the firmware does not scale
/// it — so this adapter dims the light host-side, before it is rounded: a byte
/// already rounded and then dimmed had lost most of a dark scene's levels.
pub struct CorrectedWledSink {
    inner: WledUdpSink,
    stage: OutputStage,
    brightness: f32,
    /// The frame as it is sent, rewritten in place each frame.
    pixels: Vec<[u8; 3]>,
    tape: StripTape,
    /// Of the last frame.
    lit: usize,
    /// Frames that still go to the device's end, whatever that costs.
    to_the_end: u8,
    dark: bool,
}

impl CorrectedWledSink {
    /// Wrap a `WledUdpSink` with the shared correction pipeline, built
    /// from `corrections`.
    pub fn new(inner: WledUdpSink, corrections: ColorCorrectionConfig) -> Self {
        Self {
            inner,
            // WLED drives a white LED itself, from the RGB it is sent.
            stage: OutputStage::new(EncoderPlan::new(&corrections), Rounding::Shared, false),
            brightness: 1.0,
            pixels: Vec::new(),
            tape: StripTape::default(),
            lit: 0,
            to_the_end: FRAMES_TO_THE_END,
            dark: false,
        }
    }

    pub(crate) fn on_tape(mut self, tape: StripTape) -> Self {
        self.tape = tape;
        self
    }

    /// What it sends next goes on from a frame for as many LEDs, after which the rest of the device is dark.
    pub(crate) fn goes_on(&mut self, lit: usize) {
        self.lit = lit;
        self.to_the_end = 0;
        self.dark = true;
    }

    /// Sends what is in `pixels`, black from there on. To the end of the strip the user has, and on to the
    /// device's own while its datagrams have room: more of them go only with the first frames of a run and as
    /// it goes dark. docs/architecture/device-output.md, "What a WLED device keeps".
    fn send_pixels(&mut self) -> Result<(), String> {
        let lit = self.pixels.len();
        let run = StripRun::of(lit, self.tape, usize::from(self.inner.led_count));
        self.inner.report_length_mismatch(run.said);
        if lit != self.lit {
            self.lit = lit;
            self.to_the_end = FRAMES_TO_THE_END;
        }
        let dark = self.pixels.iter().all(|pixel| *pixel == [0; 3]);
        let goes_dark = dark && !self.dark;
        let length = if self.to_the_end > 0 || goes_dark {
            run.length
        } else {
            run.length.min(self.inner.protocol.room_for(run.said))
        };
        self.pixels.resize(length, [0; 3]);
        self.inner.send_strip(&self.pixels, lit)?;
        self.to_the_end = self.to_the_end.saturating_sub(1);
        self.dark = dark;
        Ok(())
    }

    /// How `send_light` settles what a byte cannot say. `Shared` unless told otherwise.
    pub(crate) fn rounding(mut self, rounding: Rounding) -> Self {
        self.stage.set_rounding(rounding);
        self
    }

    /// `OutputStage::set_uncounted`.
    pub(crate) fn uncounted(mut self, leds: Option<usize>) -> Self {
        self.stage.set_uncounted(leds);
        self
    }

    /// It shows what was drawn for it: an effect, a test. See `EncoderPlan::for_drawn`.
    pub(crate) fn drawn(mut self, drawn: bool) -> Self {
        let plan = self.stage.plan_mut();
        *plan = plan.clone().for_drawn(drawn);
        self
    }

    /// Update brightness without stopping the sink. Mirrors
    /// `SerialSink::set_brightness` so the ambilight worker can treat both
    /// sink kinds uniformly.
    pub fn set_brightness(&mut self, brightness: f32) {
        self.brightness = brightness.clamp(0.0, 1.0);
    }

    /// Corrects as `corrected` does from the next frame on.
    pub fn follow(&mut self, corrected: &EncoderPlan) {
        self.stage.plan_mut().follow(corrected);
    }

    /// One frame of light that `light` works out with this sink's correction, for a device in colours of its own.
    pub(crate) fn send_lights(
        &mut self,
        light: impl FnOnce(&EncoderPlan) -> Vec<[f32; 3]>,
    ) -> Result<(), String> {
        let lights = light(self.stage.plan());
        self.pixels.clear();
        let bytes = self.stage.render_lights(&lights, self.brightness);
        self.pixels
            .extend(bytes.iter().map(|&[r, g, b, _]| [r, g, b]));
        self.send_pixels()
    }

    /// One frame of a picture in strip order; `saturation` is the mode's.
    pub(crate) fn send_light(&mut self, colours: &[Oklab], saturation: f32) -> Result<(), String> {
        self.pixels.clear();
        let bytes = self.stage.render(colours, saturation, self.brightness);
        self.pixels
            .extend(bytes.iter().map(|&[r, g, b, _]| [r, g, b]));
        self.send_pixels()
    }
}

impl LedSink for CorrectedWledSink {
    fn start(&mut self) -> Result<(), String> {
        self.to_the_end = FRAMES_TO_THE_END;
        self.inner.start()
    }

    fn send_frame(&mut self, colors: &[[u8; 3]]) -> Result<(), String> {
        self.pixels.clear();
        let bytes = self.stage.render_drawn(colors, self.brightness);
        self.pixels
            .extend(bytes.iter().map(|&[r, g, b, _]| [r, g, b]));
        self.send_pixels()
    }

    fn stop(&mut self) -> Result<(), String> {
        self.inner.stop()
    }
}

/// The sequence to stamp on the next DDP datagram, advancing the counter. DDP
/// keeps it in the low four bits, 1–15 with 0 meaning "not used", and WLED
/// reads `seq & 0xF`: a u8 running on through 16..=255 and 0 read there as
/// jumps and an "unused" packet, which a receiver skipping out-of-order
/// datagrams drops.
fn next_ddp_sequence(counter: &AtomicU8) -> u8 {
    let into_range = |value: u8| value.wrapping_sub(1) % 15 + 1;
    let used = counter
        .try_update(Ordering::Relaxed, Ordering::Relaxed, |value| {
            Some(into_range(value) % 15 + 1)
        })
        .unwrap_or(1);
    into_range(used)
}

fn push_rgb(packet: &mut Vec<u8>, colors: &[[u8; 3]]) {
    for &[r, g, b] in colors {
        packet.extend_from_slice(&[r, g, b]);
    }
}

/// Writes one frame as DDP datagrams into `packet`, one at a time, handing each
/// to `emit` with its index and the count — chunked so none exceeds a 1500-byte
/// MTU. The buffer is reused, so a steady frame allocates nothing.
///
/// The push flag rides the LAST chunk only. Setting it on every chunk -- what
/// the single-packet encoder did by using a constant 0x41 -- makes WLED latch
/// each fragment as a complete frame and display partial updates.
///
/// The first `lit` colours are the layout's. Chunks with none of them go first, so that the one with the push
/// flag always carries light: a frame whose black tail is lost is shown all the same.
pub(crate) fn for_each_ddp_packet<E>(
    colors: &[[u8; 3]],
    lit: usize,
    sequence: &AtomicU8,
    packet: &mut Vec<u8>,
    mut emit: impl FnMut(usize, usize, &[u8]) -> Result<(), E>,
) -> Result<(), E> {
    let leds_per_chunk = DDP_LEDS_PER_PACKET;
    // An empty frame is still one (empty) datagram.
    let total = colors.len().div_ceil(leds_per_chunk).max(1);
    let with_light = lit.div_ceil(leds_per_chunk).clamp(1, total);
    for (sent, index) in (with_light..total).chain(0..with_light).enumerate() {
        let start = (index * leds_per_chunk).min(colors.len());
        let chunk = &colors[start..(start + leds_per_chunk).min(colors.len())];
        let payload_len = chunk.len() * 3;
        let byte_offset = (index * leds_per_chunk * 3) as u32;
        let flags = if sent == total - 1 {
            DDP_FLAGS_VERSION_1 | DDP_FLAG_PUSH
        } else {
            DDP_FLAGS_VERSION_1
        };
        packet.clear();
        packet.reserve(DDP_HEADER_LEN + payload_len);
        packet.extend_from_slice(&[flags, next_ddp_sequence(sequence), DDP_TYPE, DDP_DATA_TYPE]);
        packet.extend_from_slice(&byte_offset.to_be_bytes());
        // Chunking caps this at DDP_MAX_PAYLOAD_BYTES, so the u16 the old
        // encoder cast blindly can no longer wrap past 21 845 LEDs.
        packet.extend_from_slice(&(payload_len as u16).to_be_bytes());
        push_rgb(packet, chunk);
        emit(sent, total, packet)?;
    }
    Ok(())
}

/// Every DDP datagram of one frame, as owned buffers: what the wire tests read.
#[cfg(test)]
pub fn encode_ddp_packets(colors: &[[u8; 3]], sequence: &AtomicU8) -> Vec<Vec<u8>> {
    let mut packets = Vec::new();
    let mut packet = Vec::new();
    let _ = for_each_ddp_packet(
        colors,
        colors.len(),
        sequence,
        &mut packet,
        |_, _, datagram| {
            packets.push(datagram.to_vec());
            Ok::<(), ()>(())
        },
    );
    packets
}

/// Writes one frame for WLED's realtime UDP family into `packet`, one datagram
/// at a time, handing each to `emit`: a single DRGB datagram while the frame
/// fits, DNRGB chunks once it does not.
///
/// DNRGB's bytes 2-3 are a big-endian **LED index**, not the byte offset DDP
/// uses -- the two are a chunk apart in meaning and trivially swapped.
pub(crate) fn for_each_realtime_packet(
    colors: &[[u8; 3]],
    packet: &mut Vec<u8>,
    mut emit: impl FnMut(usize, usize, &[u8]) -> Result<(), String>,
) -> Result<(), String> {
    if colors.len() > DNRGB_MAX_ADDRESSABLE_LEDS {
        return Err(format!(
            "WLED_FRAME_TOO_LONG: {} LEDs exceeds the {DNRGB_MAX_ADDRESSABLE_LEDS}-LED DNRGB address space; use the ddp protocol",
            colors.len()
        ));
    }

    if colors.len() <= DRGB_MAX_LEDS {
        packet.clear();
        packet.extend_from_slice(&[REALTIME_PROTO_DRGB, REALTIME_TIMEOUT_SEC]);
        push_rgb(packet, colors);
        return emit(0, 1, packet);
    }

    let total = colors.len().div_ceil(DNRGB_MAX_LEDS_PER_PACKET);
    for (index, chunk) in colors.chunks(DNRGB_MAX_LEDS_PER_PACKET).enumerate() {
        let start_led = (index * DNRGB_MAX_LEDS_PER_PACKET) as u16;
        packet.clear();
        packet.extend_from_slice(&[REALTIME_PROTO_DNRGB, REALTIME_TIMEOUT_SEC]);
        packet.extend_from_slice(&start_led.to_be_bytes());
        push_rgb(packet, chunk);
        emit(index, total, packet)?;
    }
    Ok(())
}

/// Every realtime datagram of one frame, as owned buffers: what the wire tests read.
#[cfg(test)]
pub fn encode_realtime_packets(colors: &[[u8; 3]]) -> Result<Vec<Vec<u8>>, String> {
    let mut packets = Vec::new();
    let mut packet = Vec::new();
    for_each_realtime_packet(colors, &mut packet, |_, _, datagram| {
        packets.push(datagram.to_vec());
        Ok(())
    })?;
    Ok(packets)
}

#[cfg(test)]
mod tests {
    use std::net::Ipv4Addr;
    use std::sync::atomic::AtomicU8;

    use super::{encode_ddp_packets, encode_realtime_packets, WledProtocol, WledUdpSink};
    use crate::commands::led_sink::LedSink;

    /// 1440 payload bytes / 3 -- the LED count at which DDP starts a second
    /// datagram. Every boundary fixture below is anchored to it.
    const DDP_LEDS_PER_CHUNK: usize = 480;

    fn ramp(n: usize) -> Vec<[u8; 3]> {
        (0..n)
            .map(|i| [(i % 256) as u8, ((i / 256) % 256) as u8, 0])
            .collect()
    }

    #[test]
    fn ddp_packet_header_bytes_are_correct() {
        let seq = AtomicU8::new(7);
        let packets = encode_ddp_packets(&[[255, 0, 0]], &seq);
        assert_eq!(packets.len(), 1);
        assert_eq!(
            packets[0][0], 0x41,
            "a single-chunk frame is also the last, so push must be set"
        );
        assert_eq!(
            packets[0][1], 7,
            "sequence must match initial counter value"
        );
        assert_eq!(packets[0][2], 0x01, "type must be 0x01 (RGB data)");
        assert_eq!(packets[0][3], 0x01, "data-type must be 0x01 (8-bit RGB)");
    }

    #[test]
    fn ddp_packet_offset_is_zero_big_endian() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&[[0, 0, 0]], &seq);
        assert_eq!(&packets[0][4..8], &[0x00, 0x00, 0x00, 0x00]);
    }

    #[test]
    fn ddp_packet_length_field_is_big_endian_payload_bytes() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&[[1, 2, 3], [4, 5, 6], [7, 8, 9]], &seq);
        assert_eq!(packets[0][8], 0x00);
        assert_eq!(packets[0][9], 9, "length low byte must be 9 for 3 LEDs");
    }

    #[test]
    fn ddp_packet_payload_matches_input_colors() {
        let seq = AtomicU8::new(0);
        let colors: &[[u8; 3]] = &[[255, 128, 0], [0, 64, 255]];
        let packets = encode_ddp_packets(colors, &seq);
        assert_eq!(&packets[0][10..], &[255, 128, 0, 0, 64, 255]);
    }

    #[test]
    fn ddp_sequence_increments_per_packet() {
        let seq = AtomicU8::new(1);
        let p1 = encode_ddp_packets(&[[0, 0, 0]], &seq);
        let p2 = encode_ddp_packets(&[[0, 0, 0]], &seq);
        assert_eq!(p1[0][1], 1);
        assert_eq!(p2[0][1], 2);
    }

    #[test]
    fn ddp_sequence_runs_1_to_15_and_never_stamps_unused() {
        let seq = AtomicU8::new(1);
        let stamped: Vec<u8> = (0..40)
            .map(|_| encode_ddp_packets(&[[0, 0, 0]], &seq)[0][1])
            .collect();
        assert_eq!(
            &stamped[..16],
            &[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 1]
        );
        assert!(stamped.iter().all(|s| (1..=15).contains(s)), "{stamped:?}");
        // A counter left anywhere else — a fresh 0, a stray 200 — is brought into range.
        for start in [0u8, 16, 200, 255] {
            let seq = AtomicU8::new(start);
            let first = encode_ddp_packets(&[[0, 0, 0]], &seq)[0][1];
            assert!((1..=15).contains(&first), "start {start} stamped {first}");
        }
    }

    #[test]
    fn ddp_480_leds_is_exactly_one_chunk() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&ramp(DDP_LEDS_PER_CHUNK), &seq);
        assert_eq!(packets.len(), 1, "480 LEDs must still be a single datagram");
        assert_eq!(&packets[0][8..10], &1440u16.to_be_bytes());
        assert_eq!(packets[0].len(), 10 + 1440);
        assert!(
            packets[0].len() <= 1472,
            "the largest single chunk ({} bytes) must fit a 1500-byte MTU",
            packets[0].len()
        );
    }

    #[test]
    fn ddp_481_leds_splits_and_pushes_only_the_last_chunk() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&ramp(DDP_LEDS_PER_CHUNK + 1), &seq);
        assert_eq!(
            packets.len(),
            2,
            "one LED past the chunk must add a datagram"
        );
        assert_eq!(packets[0][0], 0x40, "the non-final chunk must NOT push");
        assert_eq!(packets[1][0], 0x41, "the final chunk must push");
        assert_eq!(&packets[0][4..8], &0u32.to_be_bytes());
        assert_eq!(
            &packets[1][4..8],
            &1440u32.to_be_bytes(),
            "offset is a BYTE offset, so chunk 2 starts at 1440, not 480"
        );
        assert_eq!(&packets[1][8..10], &3u16.to_be_bytes());
    }

    #[test]
    fn ddp_487_leds_still_splits_at_the_same_boundary() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&ramp(487), &seq);
        assert_eq!(packets.len(), 2);
        assert_eq!(&packets[1][8..10], &21u16.to_be_bytes(), "7 LEDs remain");
    }

    #[test]
    fn ddp_490_leds_carries_the_drgb_ceiling_without_fragmenting() {
        let seq = AtomicU8::new(0);
        let packets = encode_ddp_packets(&ramp(490), &seq);
        assert_eq!(packets.len(), 2);
        for packet in &packets {
            assert!(packet.len() <= 1472, "no chunk may exceed the MTU");
        }
    }

    #[test]
    fn ddp_large_strip_chunks_contiguously_and_losslessly() {
        let seq = AtomicU8::new(0);
        let colors = ramp(1500);
        let packets = encode_ddp_packets(&colors, &seq);
        assert_eq!(packets.len(), 4, "1500 LEDs at 480/chunk is 4 datagrams");

        let mut expected_offset = 0u32;
        let mut reassembled: Vec<u8> = Vec::new();
        for (i, packet) in packets.iter().enumerate() {
            assert_eq!(&packet[4..8], &expected_offset.to_be_bytes());
            let len = u16::from_be_bytes([packet[8], packet[9]]) as usize;
            assert_eq!(packet.len(), 10 + len, "length field must match the body");
            assert_eq!(
                packet[0] & 0x01,
                u8::from(i == packets.len() - 1),
                "push must be set on the last chunk and nowhere else"
            );
            reassembled.extend_from_slice(&packet[10..]);
            expected_offset += len as u32;
        }
        let flat: Vec<u8> = colors.iter().flat_map(|c| c.to_vec()).collect();
        assert_eq!(reassembled, flat, "chunks must reassemble to the frame");
    }

    #[test]
    fn drgb_frame_is_protocol_two_then_timeout() {
        let packets = encode_realtime_packets(&[[10, 20, 30], [40, 50, 60]])
            .expect("a 2-LED frame must encode");
        assert_eq!(packets.len(), 1);
        assert_eq!(packets[0][0], 2, "byte 0 selects DRGB");
        assert_eq!(packets[0][1], 2, "byte 1 is the timeout in seconds");
        assert_eq!(&packets[0][2..], &[10, 20, 30, 40, 50, 60]);
    }

    #[test]
    fn drgb_490_leds_is_the_last_single_packet_frame() {
        let packets = encode_realtime_packets(&ramp(490)).expect("490 LEDs must encode");
        assert_eq!(packets.len(), 1, "490 is the documented DRGB ceiling");
        assert_eq!(packets[0][0], 2);
        assert_eq!(packets[0].len(), 2 + 490 * 3);
    }

    #[test]
    fn drgb_491_leds_promotes_to_dnrgb_with_big_endian_led_indices() {
        let packets = encode_realtime_packets(&ramp(491)).expect("491 LEDs must encode");
        assert_eq!(packets.len(), 2, "past 490 the frame is chunked as DNRGB");
        assert_eq!(packets[0][0], 4, "byte 0 must switch to DNRGB");
        assert_eq!(packets[0][1], 2, "byte 1 stays the timeout");
        assert_eq!(&packets[0][2..4], &0u16.to_be_bytes());
        assert_eq!(
            &packets[1][2..4],
            &489u16.to_be_bytes(),
            "the start field is an LED INDEX (489), not a byte offset (1467)"
        );
        assert_eq!(packets[0].len(), 4 + 489 * 3);
        assert_eq!(packets[1].len(), 4 + 2 * 3);
    }

    #[test]
    fn dnrgb_rejects_a_frame_past_the_u16_address_space() {
        let err = encode_realtime_packets(&ramp(65_537))
            .expect_err("65 537 LEDs cannot be addressed by a u16 start index");
        assert!(err.starts_with("WLED_FRAME_TOO_LONG"), "got: {err}");
    }

    #[test]
    fn wled_sink_stop_before_start_is_idempotent() {
        let mut sink = WledUdpSink::new("127.0.0.1".parse().unwrap(), 4048, 30, WledProtocol::Ddp);
        sink.stop().expect("stop before start must not error");
        sink.stop().expect("second stop must also be idempotent");
    }

    #[test]
    fn wled_sink_send_before_start_returns_coded_error() {
        let mut sink = WledUdpSink::new("127.0.0.1".parse().unwrap(), 4048, 10, WledProtocol::Ddp);
        let err = sink
            .send_frame(&[[1, 2, 3]])
            .expect_err("send before start must return Err");
        assert!(
            err.starts_with("WLED_SINK_NOT_STARTED"),
            "error code must be WLED_SINK_NOT_STARTED, got: {err}"
        );
    }

    #[test]
    fn wled_sink_to_loopback_binds_loopback() {
        let mut sink = WledUdpSink::new(Ipv4Addr::LOCALHOST, 4048, 10, WledProtocol::Ddp);
        sink.start().expect("start must succeed");
        let local = sink.socket.as_ref().unwrap().local_addr().unwrap();
        assert!(
            local.ip().is_loopback(),
            "an all-interfaces bind prompts the Windows firewall per test binary, got {local}"
        );
    }

    #[test]
    fn wled_sink_start_is_idempotent() {
        let mut sink = WledUdpSink::new("127.0.0.1".parse().unwrap(), 4048, 10, WledProtocol::Ddp);
        sink.start().expect("first start must succeed");
        sink.start().expect("second start must be idempotent");
    }

    /// One output stage for every strip: what a WLED device is sent is what an Adalight one is.
    #[test]
    fn light_reaches_wled_as_it_reaches_a_dimmed_serial_strip() {
        use super::{
            ColorCorrectionConfig, CorrectedWledSink, EncoderPlan, Oklab, OutputStage, Rounding,
            UdpSocket,
        };
        use crate::commands::led_output::{FirmwareProfile, LedChipType};

        let device = UdpSocket::bind("127.0.0.1:0").expect("bind");
        device
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .expect("timeout");
        let port = device.local_addr().expect("address").port();
        let correction = ColorCorrectionConfig {
            gamma_b: 1.8,
            kelvin: 4000,
            ..ColorCorrectionConfig::default()
        };
        let target = WledUdpSink::new(Ipv4Addr::LOCALHOST, port, 24, WledProtocol::Drgb);
        let mut sink = CorrectedWledSink::new(target, correction.clone());
        sink.start().expect("start");
        sink.set_brightness(0.3);
        let received = || {
            let mut datagram = [0u8; 256];
            let (len, _) = device.recv_from(&mut datagram).expect("a frame");
            datagram[2..len].to_vec()
        };

        let codes = [[200u8, 90, 14]; 24];
        sink.send_frame(&codes).expect("send");
        let drawn = crate::commands::led_output::encode_packet_for_output(
            FirmwareProfile::Adalight,
            LedChipType::Ws2812bGrb,
            0.3,
            &codes,
            &EncoderPlan::new(&correction),
            codes.len(),
        );
        assert_eq!(received(), drawn[6..]);

        let light = [Oklab::of_light([0.02, 0.01, 0.015]); 24];
        sink.send_light(&light, 1.2).expect("send");
        let mut stage = OutputStage::new(EncoderPlan::new(&correction), Rounding::Shared, false);
        // The stage has shown the picture before it, as the sink's has.
        stage.render_drawn(&codes, 0.3);
        let expected: Vec<u8> = stage
            .render(&light, 1.2, 0.3)
            .iter()
            .flat_map(|&[r, g, b, _]| [r, g, b])
            .collect();
        assert_eq!(received(), expected);
    }

    /// What each frame of a run is sent as to a device of `device` LEDs, in the order its datagrams went out:
    /// where each begins, its LEDs and whether it is the one that shows the frame.
    fn datagrams(
        protocol: WledProtocol,
        device: u16,
        lit: usize,
        tape: Option<u16>,
        frames: &[u8],
    ) -> Vec<Vec<(usize, usize, bool)>> {
        use super::{ColorCorrectionConfig, CorrectedWledSink, StripTape, UdpSocket};

        let socket = UdpSocket::bind("127.0.0.1:0").expect("bind");
        socket
            .set_read_timeout(Some(std::time::Duration::from_secs(5)))
            .expect("timeout");
        let port = socket.local_addr().expect("address").port();
        let target = WledUdpSink::new(Ipv4Addr::LOCALHOST, port, device, protocol);
        let tape = StripTape {
            leds: tape,
            ..StripTape::default()
        };
        let mut sink =
            CorrectedWledSink::new(target, ColorCorrectionConfig::default()).on_tape(tape);
        sink.start().expect("start");
        let end = UdpSocket::bind("127.0.0.1:0").expect("bind");
        let mut buffer = [0u8; 2048];
        let read = |frame: u8| {
            sink.send_frame(&vec![[frame; 3]; lit]).expect("send");
            end.send_to(&[], ("127.0.0.1", port)).expect("the mark");
            let mut sent = Vec::new();
            loop {
                let length = socket.recv(&mut buffer).expect("a datagram");
                let big = |at: usize| usize::from(buffer[at]) << 8 | usize::from(buffer[at + 1]);
                sent.push(match (protocol, buffer[0]) {
                    _ if length == 0 => return sent,
                    (WledProtocol::Ddp, flags) => (
                        (big(4) << 16 | big(6)) / 3,
                        (length - 10) / 3,
                        flags == 0x41,
                    ),
                    (WledProtocol::Drgb, 2) => (0, (length - 2) / 3, true),
                    (WledProtocol::Drgb, _) => (big(2), (length - 4) / 3, true),
                });
            }
        };
        frames.iter().copied().map(read).collect()
    }

    /// A longer device costs a frame no datagram of its own, and is dark past the layout from the first one.
    #[test]
    fn a_device_is_dark_to_its_end_while_that_costs_no_datagram() {
        for (protocol, device, filled) in [
            (WledProtocol::Ddp, 180, 180),
            (WledProtocol::Ddp, 480, 480),
            (WledProtocol::Drgb, 490, 490),
        ] {
            let sent = datagrams(protocol, device, 104, None, &[200; 5]);
            let whole = vec![(0, filled, true)];
            assert_eq!(sent, vec![whole; 5], "{protocol:?} {device}");
        }
    }

    #[test]
    fn past_that_only_the_first_frames_of_a_run_and_the_one_that_goes_dark_reach_the_end() {
        let frames = [200, 200, 200, 200, 200, 0, 0, 200];
        let whole = [true, true, true, false, false, true, false, false];
        for (protocol, device, long, short) in [
            (
                WledProtocol::Ddp,
                481,
                vec![(480, 1, false), (0, 480, true)],
                480,
            ),
            (
                WledProtocol::Ddp,
                1000,
                vec![(480, 480, false), (960, 40, false), (0, 480, true)],
                480,
            ),
            (
                WledProtocol::Drgb,
                491,
                vec![(0, 489, true), (489, 2, true)],
                490,
            ),
        ] {
            let sent = datagrams(protocol, device, 104, None, &frames);
            let short = vec![(0, short, true)];
            let expected: Vec<_> = whole
                .iter()
                .map(|whole| if *whole { long.clone() } else { short.clone() })
                .collect();
            assert_eq!(sent, expected, "{protocol:?} {device}");
        }
        // 8,192 LEDs behind a layout of 104.
        let sent = datagrams(WledProtocol::Ddp, 8192, 104, None, &frames);
        let counts: Vec<_> = sent.iter().map(Vec::len).collect();
        assert_eq!(counts, [18, 18, 18, 1, 1, 18, 1, 1]);
    }

    /// What shows the frame carries light, however much black goes with it.
    #[test]
    fn a_strip_the_user_measured_is_sent_whole_and_shown_by_a_datagram_with_light() {
        let sent = datagrams(WledProtocol::Ddp, 1500, 500, Some(1000), &[200; 5]);
        let rest = |leds| vec![(960, leds, false), (0, 480, false), (480, 480, true)];
        assert_eq!(sent[3], rest(480));
        assert_eq!(sent[4], rest(480));
        assert_eq!(sent[0].len(), 4);
        assert_eq!(sent[0].last(), Some(&(480, 480, true)));
    }

    #[test]
    fn wled_sink_implements_led_sink_trait_object() {
        let _sink: Box<dyn LedSink> = Box::new(WledUdpSink::new(
            "127.0.0.1".parse().unwrap(),
            4048,
            30,
            WledProtocol::Ddp,
        ));
    }

    #[test]
    fn wled_sink_start_stop_clears_socket() {
        let mut sink = WledUdpSink::new("127.0.0.1".parse().unwrap(), 4048, 10, WledProtocol::Ddp);
        sink.start().expect("start must succeed");
        assert!(sink.socket.is_some(), "socket must be Some after start");
        sink.stop().expect("stop must succeed");
        assert!(sink.socket.is_none(), "socket must be None after stop");
    }

    /// The mismatch is reported once per session, not once per frame. At 20 Hz
    /// the per-frame version would be 1 200 identical lines a minute, which is
    /// the same as not reporting it.
    #[test]
    fn length_mismatch_is_reported_once_per_session() {
        let mut sink = WledUdpSink::new(Ipv4Addr::new(127, 0, 0, 1), 4048, 120, WledProtocol::Ddp);

        sink.report_length_mismatch(164);
        assert!(sink.length_checked, "the first frame must arm the guard");

        // Re-armed on stop, because the calibration or the panel may change
        // between sessions and a stale flag would hide the new mismatch.
        sink.stop().expect("stop must succeed");
        assert!(!sink.length_checked, "stop must re-arm the check");
    }

    #[test]
    fn a_matching_length_still_marks_the_check_done() {
        let mut sink = WledUdpSink::new(Ipv4Addr::new(127, 0, 0, 1), 4048, 164, WledProtocol::Ddp);
        sink.report_length_mismatch(164);
        // Agreement is the common case and must not leave the guard armed,
        // or every frame pays for the comparison forever.
        assert!(sink.length_checked);
    }

    /// A panel that reports zero is reporting "unknown", not "no LEDs", so it
    /// must not be read as a mismatch against every frame we send.
    #[test]
    fn an_unknown_panel_length_is_not_a_mismatch() {
        let mut sink = WledUdpSink::new(Ipv4Addr::new(127, 0, 0, 1), 4048, 0, WledProtocol::Ddp);
        sink.report_length_mismatch(164);
        assert!(sink.length_checked);
    }
}

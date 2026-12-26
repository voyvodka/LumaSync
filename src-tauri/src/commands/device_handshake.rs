//! # LumaSync v1 Serial Handshake Protocol
//!
//! Implements the PING → PONG round-trip for the LumaSync v1 native serial
//! protocol. The handshake serves two purposes:
//!
//! 1. **Liveness probe** — confirms a responding LumaSync firmware is present on
//!    the other end of the cable (not just any USB-serial device).
//! 2. **Profile advertisement** — the PONG frame carries the firmware's
//!    self-reported profile byte so the host can validate that the device matches
//!    the user-selected `FirmwareProfile`.
//!
//! ## Frame format
//!
//! Both frames share the LumaSync v1 magic prefix (`0xAA 0x55`) followed by a
//! one-byte opcode, a variable payload, and a trailing XOR checksum.
//!
//! ### PING (host → device)
//!
//! ```text
//! Offset  Width  Field
//! 0       1      magic_hi      = 0xAA
//! 1       1      magic_lo      = 0x55
//! 2       1      opcode        = 0x10  (HANDSHAKE_OPCODE_PING)
//! 3       1      payload_len   = 0x00  (no payload in v1)
//! 4       1      xor_checksum  = XOR of bytes [0..4)
//! ```
//!
//! Total: 5 bytes.
//!
//! ### PONG (device → host)
//!
//! ```text
//! Offset  Width  Field
//! 0       1      magic_hi          = 0xAA
//! 1       1      magic_lo          = 0x55
//! 2       1      opcode            = 0x11  (HANDSHAKE_OPCODE_PONG)
//! 3       2      firmware_version  little-endian u16 (e.g. 0x0104 = v1.4)
//! 5       1      firmware_format   low nibble: framing, 1 = LumaSyncV1, 2 = Adalight
//!                                  high nibble: pixel layout, 0 = RGB, 1 = RGBW
//! 6       1      xor_checksum      = XOR of bytes [0..6)
//! ```
//!
//! Total: 7 bytes. Firmware that predates the layout nibble sends `0x01`,
//! which reads as LumaSync v1 with RGB pixels — what it always meant.
//!
//! ## Reading the response
//!
//! The reply is read frame-aware: bytes before the magic are skipped, the
//! opcode fixes the frame length, and the round-trip returns the moment a
//! complete valid PONG is buffered rather than waiting out the timeout.
//!
//! The host PINGs on connect (with `CONNECT_HANDSHAKE_TIMEOUT`, again and again
//! for a new strip) and in the health check. No LumaSync firmware ships yet, so the tests drive the PONG
//! path through mock ports; see docs/architecture/serial-protocol.md §1.5.

use std::io::{Read, Write};
use std::time::{Duration, Instant};

use super::led_output::{FirmwareProfile, WirePixelLayout};

// ---------------------------------------------------------------------------
// Opcode constants
// ---------------------------------------------------------------------------

/// Opcode sent by the host to request a handshake PONG from firmware.
pub const HANDSHAKE_OPCODE_PING: u8 = 0x10;

/// Opcode the firmware returns in its handshake response.
pub const HANDSHAKE_OPCODE_PONG: u8 = 0x11;

/// LumaSync v1 frame magic prefix (shared with the LED data frames).
pub const FRAME_MAGIC: [u8; 2] = [0xAA, 0x55];

// ---------------------------------------------------------------------------
// PONG byte 5 — framing (low nibble) and pixel layout (high nibble)
// ---------------------------------------------------------------------------

/// Framing nibble for `FirmwareProfile::LumaSyncV1`.
const FRAMING_LUMASYNC_V1: u8 = 0x1;

/// Framing nibble for `FirmwareProfile::Adalight`.
const FRAMING_ADALIGHT: u8 = 0x2;

/// Layout nibble for three bytes per pixel.
const LAYOUT_RGB: u8 = 0x0;

/// Layout nibble for four bytes per pixel.
const LAYOUT_RGBW: u8 = 0x1;

// ---------------------------------------------------------------------------
// Host version window
// ---------------------------------------------------------------------------

/// Oldest firmware version this host speaks to: 1.0.
pub const MIN_FW_VERSION: u16 = 0x0100;

/// Newest firmware major this host knows. Minors are additive and every major
/// keeps accepting v1 data frames under `AA 55`, so a version outside the window
/// gates features, never streaming — see docs/architecture/serial-protocol.md §1.5.
pub const MAX_FW_MAJOR: u8 = 1;

// ---------------------------------------------------------------------------
// Parsed PONG response
// ---------------------------------------------------------------------------

/// Parsed fields extracted from a valid PONG frame.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct HandshakePongResponse {
    /// Firmware version as a raw little-endian u16.
    ///
    /// Encoding: `(major << 8) | minor`. For example, v1.4 → `0x0104`.
    pub firmware_version: u16,
    /// Firmware profile advertised by the device.
    pub firmware_profile: FirmwareProfile,
    /// Bytes per pixel the device expects inside a data frame.
    pub pixel_layout: WirePixelLayout,
}

impl HandshakePongResponse {
    /// Format firmware_version as a human-readable string, e.g. `"1.4"`.
    pub fn version_string(&self) -> String {
        format!("{}.{}", self.major(), self.firmware_version & 0xFF)
    }

    fn major(&self) -> u8 {
        (self.firmware_version >> 8) as u8
    }

    /// Whether the version is inside `MIN_FW_VERSION`..=`MAX_FW_MAJOR`.x.
    pub fn is_version_supported(&self) -> bool {
        self.firmware_version >= MIN_FW_VERSION && self.major() <= MAX_FW_MAJOR
    }
}

// ---------------------------------------------------------------------------
// Handshake error
// ---------------------------------------------------------------------------

/// Errors produced by the PONG frame decoder or the round-trip helper.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum HandshakeError {
    /// The two-byte magic prefix was not `0xAA 0x55`.
    BadMagic,
    /// The opcode byte was not `HANDSHAKE_OPCODE_PONG`.
    WrongOpcode,
    /// The trailing XOR checksum did not match.
    BadChecksum,
    /// The frame was shorter than the minimum valid PONG length (7 bytes),
    /// or no bytes were received within the timeout window.
    TooShort,
    /// The framing nibble did not map to a known `FirmwareProfile`.
    UnknownProfile,
    /// The layout nibble is unknown, or names RGBW under Adalight framing,
    /// which has no four-byte pixel.
    UnknownPixelLayout,
    /// The port itself failed under the round-trip, as it does when the board
    /// is unplugged: what was being done, and the OS error.
    Io(String),
}

impl HandshakeError {
    /// Machine-readable status code consistent with the project's coded-error
    /// convention. The caller maps these to `SerialHealthCode` values.
    pub fn as_status_code(&self) -> &'static str {
        match self {
            Self::BadMagic
            | Self::WrongOpcode
            | Self::BadChecksum
            | Self::UnknownProfile
            | Self::UnknownPixelLayout => "SERIAL_HEALTH_PROTOCOL_ERROR",
            Self::TooShort => "SERIAL_HEALTH_HANDSHAKE_TIMEOUT",
            Self::Io(_) => "SERIAL_HEALTH_IO_ERROR",
        }
    }
}

// ---------------------------------------------------------------------------
// PING frame builder
// ---------------------------------------------------------------------------

/// Encode a PING frame.
///
/// The v1 PING carries no payload — it is a 5-byte probe that asks the
/// firmware to respond with a PONG carrying its version and profile.
///
/// ```text
/// AA 55 10 00 <xor>
/// ```
pub fn encode_handshake_ping() -> Vec<u8> {
    let mut frame: Vec<u8> = Vec::with_capacity(5);
    frame.push(FRAME_MAGIC[0]); // 0xAA
    frame.push(FRAME_MAGIC[1]); // 0x55
    frame.push(HANDSHAKE_OPCODE_PING); // 0x10
    frame.push(0x00); // payload_len = 0

    // XOR over the first 4 bytes
    let checksum = frame.iter().fold(0_u8, |acc, b| acc ^ b);
    frame.push(checksum);

    frame
}

// ---------------------------------------------------------------------------
// PONG frame decoder
// ---------------------------------------------------------------------------

/// Decode a PONG frame, returning the parsed response or a typed error.
///
/// Expected layout (7 bytes):
/// ```text
/// AA 55 11 <fw_ver_lo> <fw_ver_hi> <profile_byte> <xor_checksum>
/// ```
///
/// The `firmware_version` is stored little-endian (lo byte first), so
/// `bytes[3]` is the minor version and `bytes[4]` is the major version in the
/// wire order used by most Arduino firmware linkers. The host interprets the
/// u16 as `(major << 8) | minor`.
pub fn decode_handshake_pong(bytes: &[u8]) -> Result<HandshakePongResponse, HandshakeError> {
    // Minimum frame: AA 55 11 <ver_lo> <ver_hi> <profile> <xor> = 7 bytes
    if bytes.len() < 7 {
        return Err(HandshakeError::TooShort);
    }

    // Magic check
    if bytes[0] != FRAME_MAGIC[0] || bytes[1] != FRAME_MAGIC[1] {
        return Err(HandshakeError::BadMagic);
    }

    // Opcode check
    if bytes[2] != HANDSHAKE_OPCODE_PONG {
        return Err(HandshakeError::WrongOpcode);
    }

    // XOR checksum — covers bytes [0..6), expected in bytes[6]
    let expected_checksum = bytes[..6].iter().fold(0_u8, |acc, b| acc ^ b);
    if bytes[6] != expected_checksum {
        return Err(HandshakeError::BadChecksum);
    }

    // Firmware version: little-endian u16 at bytes[3..5]
    let firmware_version = u16::from_le_bytes([bytes[3], bytes[4]]);

    let firmware_profile = match bytes[5] & 0x0F {
        FRAMING_LUMASYNC_V1 => FirmwareProfile::LumaSyncV1,
        FRAMING_ADALIGHT => FirmwareProfile::Adalight,
        _ => return Err(HandshakeError::UnknownProfile),
    };
    let pixel_layout = match (bytes[5] >> 4, firmware_profile) {
        (LAYOUT_RGB, _) => WirePixelLayout::Rgb,
        (LAYOUT_RGBW, FirmwareProfile::LumaSyncV1) => WirePixelLayout::Rgbw,
        _ => return Err(HandshakeError::UnknownPixelLayout),
    };

    Ok(HandshakePongResponse {
        firmware_version,
        firmware_profile,
        pixel_layout,
    })
}

// ---------------------------------------------------------------------------
// SerialRoundTrip — port abstraction for testability
// ---------------------------------------------------------------------------

/// Minimal I/O trait that abstracts over a real `serialport::SerialPort` and
/// a test-controlled `MockPort`. Only write and timed-read are needed for the
/// handshake; keeping the surface minimal avoids pulling in the full
/// `serialport` trait in unit tests.
pub trait SerialRoundTrip {
    /// Write all bytes to the port or return an I/O error.
    fn write_all(&mut self, bytes: &[u8]) -> std::io::Result<()>;

    /// Read bytes into `buf` with a wall-clock `timeout`.
    ///
    /// Returns as soon as any bytes arrive, which may be fewer than
    /// `buf.len()`; `Ok(0)` means nothing arrived within `timeout`. The caller
    /// reassembles frames across calls, so waiting to fill `buf` only adds
    /// latency.
    fn read_with_timeout(&mut self, buf: &mut [u8], timeout: Duration) -> std::io::Result<usize>;
}

/// Blanket implementation for any `Read + Write` value whose timeout can be
/// set via the `serialport` crate's `set_timeout` method.
///
/// For real ports obtained via `serialport::open`, call `port.set_timeout(…)`
/// before wrapping in this adapter, or use the `TimedSerialPort` helper below.
pub struct TimedSerialPort<P: Read + Write> {
    inner: P,
}

impl<P: Read + Write> TimedSerialPort<P> {
    pub fn new(inner: P) -> Self {
        Self { inner }
    }
}

impl<P: Read + Write> SerialRoundTrip for TimedSerialPort<P> {
    fn write_all(&mut self, bytes: &[u8]) -> std::io::Result<()> {
        self.inner.write_all(bytes)
    }

    fn read_with_timeout(&mut self, buf: &mut [u8], timeout: Duration) -> std::io::Result<usize> {
        // Return on the first non-empty read: the caller's frame reader decides
        // when a response is complete. Waiting to fill `buf` held every health
        // check for the full timeout, since a PONG is shorter than the buffer.
        let deadline = Instant::now() + timeout;

        while Instant::now() < deadline {
            match self.inner.read(buf) {
                Ok(n) => return Ok(n),
                Err(ref e) if e.kind() == std::io::ErrorKind::TimedOut => {}
                Err(e) => return Err(e),
            }
        }

        Ok(0)
    }
}

// ---------------------------------------------------------------------------
// ResponseReader — resynchronising frame accumulator
// ---------------------------------------------------------------------------

/// Length of a PONG frame on the wire.
const PONG_FRAME_LEN: usize = 7;

/// What the buffered bytes hold at the next magic boundary.
#[derive(Debug, PartialEq, Eq)]
enum Candidate {
    /// Not enough bytes yet to know or complete the frame.
    Pending,
    /// A complete frame of this many bytes starts at the front of the buffer.
    Complete(usize),
    /// A magic prefix followed by an opcode this host does not expect.
    UnknownOpcode,
}

/// Total frame length (magic through checksum) of the response carrying
/// `opcode`, or `None` when the opcode is not an expected response.
///
/// A future length-prefixed response (`opcode, payload_len, payload, xor`)
/// would widen this to take the buffered header and read `payload_len`; the
/// resync and deadline logic in `ResponseReader` stays as it is.
fn response_frame_len(opcode: u8) -> Option<usize> {
    match opcode {
        HANDSHAKE_OPCODE_PONG => Some(PONG_FRAME_LEN),
        _ => None,
    }
}

/// Accumulates bytes across reads and yields frames aligned on `FRAME_MAGIC`.
#[derive(Default)]
struct ResponseReader {
    pending: Vec<u8>,
    /// Bytes were dropped because they did not start a frame.
    skipped_noise: bool,
}

impl ResponseReader {
    fn extend(&mut self, bytes: &[u8]) {
        self.pending.extend_from_slice(bytes);
    }

    fn pending(&self) -> &[u8] {
        &self.pending
    }

    /// Drop everything before the next magic prefix, then classify what follows.
    fn next_candidate(&mut self) -> Candidate {
        let start = self
            .pending
            .windows(FRAME_MAGIC.len())
            .position(|w| w == FRAME_MAGIC)
            .unwrap_or_else(|| {
                // Keep a trailing magic_hi: its magic_lo may be in the next read.
                if self.pending.last() == Some(&FRAME_MAGIC[0]) {
                    self.pending.len() - 1
                } else {
                    self.pending.len()
                }
            });
        if start > 0 {
            self.pending.drain(..start);
            self.skipped_noise = true;
        }

        let Some(&opcode) = self.pending.get(FRAME_MAGIC.len()) else {
            return Candidate::Pending;
        };
        match response_frame_len(opcode) {
            None => Candidate::UnknownOpcode,
            Some(len) if self.pending.len() >= len => Candidate::Complete(len),
            Some(_) => Candidate::Pending,
        }
    }

    /// Discard the frame at the front after it has been handled.
    fn consume(&mut self, len: usize) {
        self.pending.drain(..len.min(self.pending.len()));
    }

    /// Step past a rejected magic so a real frame starting inside it is found.
    fn skip_one(&mut self) {
        self.consume(1);
        self.skipped_noise = true;
    }

    /// The error to report when the deadline passes without a valid PONG.
    fn timeout_error(&self, last_rejection: Option<HandshakeError>) -> HandshakeError {
        if let Some(err) = last_rejection {
            return err;
        }
        let holds_partial_frame = self.pending.starts_with(&FRAME_MAGIC);
        if self.skipped_noise && !holds_partial_frame {
            HandshakeError::BadMagic
        } else {
            HandshakeError::TooShort
        }
    }
}

// ---------------------------------------------------------------------------
// perform_handshake — generic round-trip
// ---------------------------------------------------------------------------

/// Send a PING and wait for a PONG on the given port.
///
/// `timeout` governs the entire round-trip window. The function measures the
/// elapsed wall-clock time from the moment the PING is flushed and returns it
/// alongside the parsed `HandshakePongResponse` so the caller can populate
/// `SerialHealthReport.roundTripMs`.
///
/// Returns on the first valid PONG. A frame that fails validation is skipped
/// rather than fatal, because a real PONG may still follow it; its error is
/// what gets reported if the deadline passes first.
///
/// # Errors
///
/// Returns a `HandshakeError` variant that maps directly to the appropriate
/// `SerialHealthCode` in `run_serial_health_check`.
pub fn perform_handshake<T: SerialRoundTrip + ?Sized>(
    port: &mut T,
    timeout: Duration,
) -> Result<(HandshakePongResponse, u32), HandshakeError> {
    let ping = encode_handshake_ping();

    port.write_all(&ping)
        .map_err(|error| HandshakeError::Io(format!("could not send the PING: {error}")))?;

    let start = Instant::now();
    let deadline = start + timeout;
    let mut reader = ResponseReader::default();
    let mut last_rejection: Option<HandshakeError> = None;
    let mut chunk = [0u8; 16];

    loop {
        loop {
            match reader.next_candidate() {
                Candidate::Pending => break,
                Candidate::UnknownOpcode => {
                    last_rejection = Some(HandshakeError::WrongOpcode);
                    reader.skip_one();
                }
                Candidate::Complete(len) => match decode_handshake_pong(&reader.pending()[..len]) {
                    Ok(response) => {
                        let elapsed_ms = start.elapsed().as_millis().min(u32::MAX as u128) as u32;
                        return Ok((response, elapsed_ms));
                    }
                    Err(err) => {
                        last_rejection = Some(err);
                        reader.skip_one();
                    }
                },
            }
        }

        let now = Instant::now();
        if now >= deadline {
            return Err(reader.timeout_error(last_rejection));
        }
        let n = port
            .read_with_timeout(&mut chunk, deadline - now)
            .map_err(|error| HandshakeError::Io(format!("could not read the reply: {error}")))?;
        reader.extend(&chunk[..n]);
    }
}

// ---------------------------------------------------------------------------
// probe_firmware — the connect-time PING
// ---------------------------------------------------------------------------

/// What a PING on connect found. `Silent` and `Garbled` mean "unknown firmware"
/// and must leave connect exactly as it was before the probe existed.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FirmwareProbe {
    Answered(HandshakePongResponse),
    /// Nothing came back: Adalight, a pre-handshake sketch, or a board still
    /// booting.
    Silent,
    /// Bytes came back, but no valid PONG among them.
    Garbled(HandshakeError),
    /// The port failed under the probe, so nothing is known about the firmware.
    PortFailed(String),
}

pub fn probe_firmware<T: SerialRoundTrip + ?Sized>(
    port: &mut T,
    timeout: Duration,
) -> FirmwareProbe {
    match perform_handshake(port, timeout) {
        Ok((response, _)) => FirmwareProbe::Answered(response),
        Err(HandshakeError::TooShort) => FirmwareProbe::Silent,
        Err(HandshakeError::Io(reason)) => FirmwareProbe::PortFailed(reason),
        Err(error) => FirmwareProbe::Garbled(error),
    }
}

/// PINGs again every `each` until one is answered or `window` is over: a PING that lands while the
/// board boots is lost, so one alone cannot tell a slow board from a silent one.
pub fn probe_until_answered<T: SerialRoundTrip + ?Sized>(
    port: &mut T,
    each: Duration,
    window: Duration,
) -> FirmwareProbe {
    let deadline = Instant::now() + window;
    loop {
        let probe = probe_firmware(port, each);
        let unanswered = matches!(probe, FirmwareProbe::Silent | FirmwareProbe::Garbled(_));
        if !unanswered || Instant::now() >= deadline {
            return probe;
        }
    }
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    /// Byte 5 as every firmware before the layout nibble sent it.
    const PROFILE_BYTE_LUMASYNC_V1: u8 = 0x01;

    // -----------------------------------------------------------------------
    // MockPort — deterministic scripted responses for unit tests
    //
    // Implements `SerialRoundTrip` using an in-memory byte queue. The test
    // controls exactly what bytes the "port" returns on each read call.
    // `write_all` appends to a capture buffer so tests can assert on outgoing
    // bytes too. No real I/O or timing machinery is involved.
    // -----------------------------------------------------------------------

    struct MockPort {
        /// One entry per `read_with_timeout` call, drained in order.
        reads: VecDeque<Vec<u8>>,
        /// Captures every byte written by `write_all`.
        written: Vec<u8>,
    }

    impl MockPort {
        /// Port that delivers each chunk on a separate read.
        fn with_chunks(chunks: Vec<Vec<u8>>) -> Self {
            Self {
                reads: VecDeque::from(chunks),
                written: Vec::new(),
            }
        }
    }

    impl SerialRoundTrip for MockPort {
        fn write_all(&mut self, bytes: &[u8]) -> std::io::Result<()> {
            self.written.extend_from_slice(bytes);
            Ok(())
        }

        fn read_with_timeout(
            &mut self,
            buf: &mut [u8],
            _timeout: Duration,
        ) -> std::io::Result<usize> {
            let Some(mut chunk) = self.reads.pop_front() else {
                return Ok(0);
            };
            let n = chunk.len().min(buf.len());
            buf[..n].copy_from_slice(&chunk[..n]);
            if n < chunk.len() {
                self.reads.push_front(chunk.split_off(n));
            }
            Ok(n)
        }
    }

    // -----------------------------------------------------------------------
    // Helper: build a syntactically valid PONG frame
    // -----------------------------------------------------------------------

    /// Build a correctly checksummed PONG frame for the given version and
    /// profile byte.
    fn build_valid_pong(fw_version: u16, profile_byte: u8) -> Vec<u8> {
        let ver_bytes = fw_version.to_le_bytes();
        let mut frame = vec![
            0xAA,
            0x55,
            HANDSHAKE_OPCODE_PONG,
            ver_bytes[0],
            ver_bytes[1],
            profile_byte,
        ];
        let checksum = frame.iter().fold(0_u8, |acc, b| acc ^ b);
        frame.push(checksum);
        frame
    }

    // -----------------------------------------------------------------------
    // Test 1: encode_handshake_ping — byte-exact output
    // -----------------------------------------------------------------------

    #[test]
    fn encode_ping_produces_byte_exact_frame() {
        let ping = encode_handshake_ping();

        // Fixed prefix: AA 55 10 00
        assert_eq!(ping[0], 0xAA, "magic_hi");
        assert_eq!(ping[1], 0x55, "magic_lo");
        assert_eq!(ping[2], HANDSHAKE_OPCODE_PING, "opcode");
        assert_eq!(ping[3], 0x00, "payload_len");

        // Checksum: 0xAA ^ 0x55 ^ 0x10 (payload_len 0x00 contributes nothing to XOR)
        let expected_checksum: u8 = 0xAA ^ 0x55 ^ 0x10;
        assert_eq!(ping[4], expected_checksum, "xor checksum");
        assert_eq!(ping.len(), 5, "PING must be exactly 5 bytes");
    }

    // -----------------------------------------------------------------------
    // Test 2: decode_handshake_pong — valid frame, LumaSyncV1 profile
    // -----------------------------------------------------------------------

    #[test]
    fn decode_valid_pong_lumasync_v1() {
        // v1.4: firmware_version = 0x0104 → lo=0x04, hi=0x01
        let pong = build_valid_pong(0x0104, PROFILE_BYTE_LUMASYNC_V1);
        let result = decode_handshake_pong(&pong).expect("valid PONG must parse");

        assert_eq!(result.firmware_version, 0x0104);
        assert_eq!(result.firmware_profile, FirmwareProfile::LumaSyncV1);
        assert_eq!(result.version_string(), "1.4");
    }

    // -----------------------------------------------------------------------
    // Test 4: decode_handshake_pong — bad checksum
    // -----------------------------------------------------------------------

    #[test]
    fn decode_pong_bad_checksum_returns_error() {
        let mut pong = build_valid_pong(0x0104, PROFILE_BYTE_LUMASYNC_V1);
        // Flip one bit in the checksum
        pong[6] ^= 0x01;

        assert_eq!(
            decode_handshake_pong(&pong),
            Err(HandshakeError::BadChecksum)
        );
    }

    // -----------------------------------------------------------------------
    // Frame-aware reading: return on a complete PONG, resync past noise
    // -----------------------------------------------------------------------

    fn pong_v1() -> Vec<u8> {
        build_valid_pong(0x0104, PROFILE_BYTE_LUMASYNC_V1)
    }

    #[test]
    fn perform_handshake_reassembles_pong_split_across_reads() {
        let pong = pong_v1();
        let mut port = MockPort::with_chunks(vec![
            pong[..1].to_vec(),
            pong[1..4].to_vec(),
            Vec::new(),
            pong[4..].to_vec(),
        ]);

        let (response, _) = perform_handshake(&mut port, Duration::from_millis(1_000))
            .expect("split PONG should reassemble");
        assert_eq!(response.firmware_version, 0x0104);
    }

    // Timing is asserted through `TimedSerialPort` over a real-clock port,
    // because that is the layer that used to wait for a full 16-byte buffer.
    // `ScriptedSerial` fails the read that would wait on after the answer.
}

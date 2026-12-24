//! What a serial frame looks like on the wire: the framing profile, the
//! chip's pixel layout, the host-side colour order, and what the link can carry.

use std::time::Duration;

use serde::{Deserialize, Serialize};

// ---------------------------------------------------------------------------
// FirmwareProfile — user-selectable serial encoding profile
//
// IMPORTANT: changing the on-wire format is a breaking change for any
// user-flashed firmware. New profiles are additive only. The active profile
// is stored in `shell.ts` `firmwareProfile` and must be surfaced as a
// user-visible "Firmware profile" setting — never switched silently.
// ---------------------------------------------------------------------------

/// Serial encoding profile — selects the on-wire frame format sent to the
/// LED controller firmware.
///
/// `LumaSyncV1` is the default. `Adalight` enables compatibility with
/// Prismatik, Hyperion, Boblight, and most DIY Arduino Adalight sketches.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum FirmwareProfile {
    /// LumaSync v1 native protocol:
    /// `[0xAA 0x55] [brightness_u8] [led_count_u16_le] [R G B ...] [xor_checksum]`
    #[default]
    #[serde(rename = "lumasync-v1")]
    LumaSyncV1,
    /// Adalight-compatible protocol (no brightness byte — the host scales the
    /// pixels instead — and big-endian count-1):
    /// `[0x41 0x64 0x61] [HIGH(count-1)] [LOW(count-1)] [HIGH^LOW^0x55] [R G B ...]`
    Adalight,
}

// ---------------------------------------------------------------------------
// LedChipType — host-side chip encoding variant
//
// Orthogonal axis to FirmwareProfile: FirmwareProfile selects the wire
// framing family (LumaSync v1 vs Adalight); LedChipType selects the
// per-pixel byte layout within the payload.
//
// WS2812B_GRB is the default and produces 3-byte RGB pixels (the existing
// path). SK6812_RGBW produces 4-byte RGBW pixels using W = min(R,G,B)
// extraction; colour corrections (saturation, Kelvin, gamma) are applied to
// R/G/B before extraction — the W channel bypasses the LUT so that the
// firmware-side native white temperature is preserved.
//
// APA102 is deferred to v2.0 (it waits on the companion firmware repo
// decision). Do not add it here until that milestone lands.
// ---------------------------------------------------------------------------

/// LED chip type — controls the per-pixel byte layout in the encoded payload.
///
/// Stored under `ShellState.selectedChipType` (optional, default
/// `WS2812B_GRB`). Changing this at runtime does NOT change the on-wire
/// framing header; it only affects the pixel bytes.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum LedChipType {
    /// WS2812B in GRB order (3 bytes per pixel: R, G, B after correction).
    /// Default — backward-compatible with all v1.x firmware.
    #[default]
    #[serde(rename = "ws2812b-grb")]
    Ws2812bGrb,
    /// SK6812 in RGBW order (4 bytes per pixel: R', G', B', W).
    ///
    /// White channel extraction: `W = min(R, G, B)` after colour corrections.
    /// Then `R' = R - W`, `G' = G - W`, `B' = B - W`.
    /// The W channel bypasses the gamma/Kelvin/saturation LUTs; firmware
    /// applies its own native white temperature on the W channel.
    #[serde(rename = "sk6812-rgbw")]
    Sk6812Rgbw,
}

/// The colour of an SK6812's white LED. Saved per strip; no encoder reads it yet.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum LedWhiteTone {
    #[default]
    Neutral,
    Warm,
    Cool,
}

/// `SERIAL_BAUD_RATES` in `src/shared/contracts/device.ts`.
pub const SERIAL_BAUD_RATES: [u32; 7] = [
    115_200, 230_400, 460_800, 500_000, 921_600, 1_000_000, 2_000_000,
];

pub const DEFAULT_SERIAL_BAUD: u32 = 115_200;

/// The speed a strip is sent at. A speed stays saved whatever the profile, and is used with Adalight
/// alone: a LumaSync v1 firmware listens at the default, and would stay dark at any other. So nothing
/// may send at the saved speed as it stands. `profile` is the one the frames are encoded for; none
/// is LumaSync v1. `serialBaudOf` in `stripSelectors.ts` is the same rule.
pub fn effective_serial_baud(profile: Option<FirmwareProfile>, saved: Option<u32>) -> u32 {
    match profile.unwrap_or_default() {
        FirmwareProfile::Adalight => saved.unwrap_or(DEFAULT_SERIAL_BAUD),
        FirmwareProfile::LumaSyncV1 => DEFAULT_SERIAL_BAUD,
    }
}

/// Host-side colour-order correction, applied on top of whatever order the
/// firmware already reorders into — not the strip's datasheet order. `Rgb` is
/// the identity and leaves every byte as it was before the setting existed.
///
/// Wire slot `i` carries logical channel `order[i]`, after the correction
/// LUTs. On SK6812 RGBW it permutes R'G'B' only; W stays in the fourth slot.
/// Serial only: WLED owns its colour order on the device.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
#[repr(u8)]
pub enum LedColorOrder {
    #[default]
    Rgb,
    Rbg,
    Grb,
    Gbr,
    Brg,
    Bgr,
}

impl LedColorOrder {
    /// Which logical channel (0 R, 1 G, 2 B) each wire slot carries.
    pub fn source_slots(self) -> [usize; 3] {
        match self {
            Self::Rgb => [0, 1, 2],
            Self::Rbg => [0, 2, 1],
            Self::Grb => [1, 0, 2],
            Self::Gbr => [1, 2, 0],
            Self::Brg => [2, 0, 1],
            Self::Bgr => [2, 1, 0],
        }
    }

    /// Inverse of `self as u8`, for the worker's live atomic. Unknown ⇒ `Rgb`.
    pub fn from_u8(value: u8) -> Self {
        match value {
            1 => Self::Rbg,
            2 => Self::Grb,
            3 => Self::Gbr,
            4 => Self::Brg,
            5 => Self::Bgr,
            _ => Self::Rgb,
        }
    }

    #[inline(always)]
    pub(super) fn permute(self, channels: [u8; 3]) -> [u8; 3] {
        let [x, y, z] = self.source_slots();
        [channels[x], channels[y], channels[z]]
    }
}

/// The pixel layout a profile + chip pair actually puts on the wire.
///
/// SK6812 RGBW is only encodable under LumaSync v1: Adalight has no provision
/// for 4-byte pixels, so Adalight + SK6812 falls back to 3-byte pixels rather
/// than dropping output silently. `encode_packet_for_output` dispatches on this
/// and the serial frame budget sizes frames from it, so the two cannot
/// disagree — the budget once charged that fallback 4 bytes a pixel and
/// capped its frame rate a quarter below what the link carries.
///
/// It is also what a LumaSync firmware advertises it expects, in the PONG's
/// high nibble (`device_handshake.rs`), serialised as `"rgb"` / `"rgbw"`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum WirePixelLayout {
    Rgb,
    Rgbw,
}

impl WirePixelLayout {
    pub fn for_output(profile: FirmwareProfile, chip_type: LedChipType) -> Self {
        match (chip_type, profile) {
            (LedChipType::Sk6812Rgbw, FirmwareProfile::LumaSyncV1) => Self::Rgbw,
            _ => Self::Rgb,
        }
    }

    pub fn bytes_per_pixel(self) -> usize {
        match self {
            Self::Rgb => 3,
            Self::Rgbw => 4,
        }
    }
}

// ---------------------------------------------------------------------------
// baud-budget helper
// ---------------------------------------------------------------------------

/// 8N1: ten bits on the wire for each byte.
const BITS_PER_BYTE: u64 = 10;

fn link_bytes_per_sec(baud: u32) -> u64 {
    (u64::from(baud) / BITS_PER_BYTE).max(1)
}

/// Fixed framing overhead of a LumaSync v1 packet, in bytes: 2-byte magic,
/// 1 brightness, 2-byte count LE, 1-byte XOR checksum. Adalight's 6-byte
/// header carries no trailing checksum, so its total matches exactly.
pub const LED_FRAME_HEADER_BYTES: usize = 6;

/// Total on-wire size of one LED frame.
///
/// `bytes_per_pixel` is 3 for WS2812B GRB and 4 for SK6812 RGBW — the chip
/// type changes the budget by a third, so it must never be assumed.
pub fn frame_wire_bytes(total_leds: u16, bytes_per_pixel: usize) -> usize {
    (total_leds as usize) * bytes_per_pixel.max(1) + LED_FRAME_HEADER_BYTES
}

/// Time the link needs to shift `bytes`, unrounded.
pub fn wire_duration(bytes: usize, baud: u32) -> Duration {
    Duration::from_nanos((bytes as u64).saturating_mul(1_000_000_000) / link_bytes_per_sec(baud))
}

/// One WS2812B or SK6812 LED takes this long to be told its colour, and a controller hands them over
/// one by one.
pub const SHOWS_A_LED_IN: Duration = Duration::from_micros(30);
/// How long the strip's line rests before the LEDs take the colours over.
const LATCH: Duration = Duration::from_micros(300);

/// How long a board shows a frame of `bytes`. One that drives the strip by software hears nothing
/// meanwhile, and what arrives is lost. Counted above the default speed alone, whose frames always
/// went back to back; there every frame is Adalight's, three bytes a pixel.
fn deaf_for(bytes: usize, baud: u32) -> Duration {
    if baud <= DEFAULT_SERIAL_BAUD {
        return Duration::ZERO;
    }
    let leds = bytes.saturating_sub(LED_FRAME_HEADER_BYTES) / 3;
    SHOWS_A_LED_IN * u32::try_from(leds).unwrap_or(u32::MAX) + LATCH
}

/// How long one frame keeps the link and the board behind it.
fn busy_for(bytes: usize, baud: u32) -> Duration {
    wire_duration(bytes, baud) + deaf_for(bytes, baud)
}

/// Paces a little under the nominal speed, so an adapter that clocks slightly slow never lets a
/// backlog build in the OS buffer.
const WRITER_PACING_MARGIN_PERCENT: u32 = 2;

/// How long the serial writer waits, after starting a packet of `bytes`, before it starts the next
/// one. The worker's send interval follows it.
pub fn link_pacing(bytes: usize, baud: u32) -> Duration {
    wire_duration(bytes, baud) * (100 + WRITER_PACING_MARGIN_PERCENT) / 100 + deaf_for(bytes, baud)
}

/// Time in ms one frame keeps the link and its board busy, rounded up, for the capture rate.
///
/// This is a hard floor: sending faster than this queues frames against the
/// 500 ms write timeout in `serial.rs` rather than making the strip
/// brighter or smoother.
pub fn frame_wire_time_ms(total_leds: u16, bytes_per_pixel: usize, baud: u32) -> u64 {
    let busy = busy_for(frame_wire_bytes(total_leds, bytes_per_pixel), baud);
    busy.as_nanos().div_ceil(1_000_000).max(1) as u64
}

/// Frames per second this strip can take.
pub fn link_max_fps(total_leds: u16, bytes_per_pixel: usize, baud: u32) -> f32 {
    let busy = busy_for(frame_wire_bytes(total_leds, bytes_per_pixel), baud);
    1.0 / busy.as_secs_f32()
}

/// Derive a frame interval (ms) that fits within the serial budget.
///
/// Target FPS is clamped to [10, 60]; minimum interval is 16 ms. The 10 fps
/// floor means the result alone does NOT guarantee the budget is met on very
/// long strips — callers must also clamp against `link_pacing`.
pub fn derive_base_interval_ms_for(total_leds: u16, bytes_per_pixel: usize, baud: u32) -> u32 {
    let busy = busy_for(frame_wire_bytes(total_leds, bytes_per_pixel), baud);
    let target_fps = (1_000_000_000 / busy.as_nanos().max(1)).clamp(10, 60) as u32;
    (1000 / target_fps).max(16)
}

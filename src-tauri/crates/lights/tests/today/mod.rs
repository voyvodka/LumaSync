//! The app's own encoders as they stand, to compare bytes with: WLED from `wled_sink.rs`, the strips
//! from `led_output/`. `the_reference_is_what_the_app_sends` holds every function here to the app's
//! source, so a change there shows up here.
#![allow(dead_code)]
use std::sync::atomic::{AtomicU8, Ordering};
use std::time::Duration;

/// Stands in for the app's colour corrections, which come before the bytes: only the order is left.
pub struct EncoderPlan {
    pub order: [usize; 3],
}

impl EncoderPlan {
    fn wire_rgb(&self, rgb: [u8; 3]) -> [u8; 3] {
        self.order.map(|channel| rgb[channel])
    }
}

/// Every function below, word for word.
pub fn is_what_the_app_sends() {
    let own = include_str!("mod.rs").replace("\r\n", "\n");
    let app = [
        include_str!("../../../../src/commands/wled_sink.rs"),
        include_str!("../../../../src/commands/led_output/encode.rs"),
        include_str!("../../../../src/commands/led_output/correction.rs"),
        include_str!("../../../../src/commands/led_output/wire.rs"),
        include_str!("../../../../src/commands/led_output/serial.rs"),
    ];
    let app = app.join("\n").replace("\r\n", "\n");
    let (_, copied) = own.split_once("// ---- copied\n").unwrap();
    // The app keeps some of them to itself, so what stands before `fn` may differ.
    let functions = copied
        .split("\nfn ")
        .flat_map(|part| part.split("\npub fn "));
    for function in functions.skip(1) {
        let whole = function.split_inclusive("\n}\n").next().unwrap();
        assert!(
            app.contains(&format!("fn {whole}")),
            "changed in the app: fn {whole}"
        );
    }
}

// ---- copied
const DDP_FLAGS_VERSION_1: u8 = 0x40;
const DDP_FLAG_PUSH: u8 = 0x01;
const DDP_TYPE: u8 = 0x01;
const DDP_DATA_TYPE: u8 = 0x01;
const DDP_HEADER_LEN: usize = 10;
const DDP_MAX_PAYLOAD_BYTES: usize = 1440;
const REALTIME_PROTO_DRGB: u8 = 2;
const REALTIME_PROTO_DNRGB: u8 = 4;
const REALTIME_TIMEOUT_SEC: u8 = 2;
const DRGB_MAX_LEDS: usize = 490;
const DNRGB_MAX_LEDS_PER_PACKET: usize = 489;
const DNRGB_MAX_ADDRESSABLE_LEDS: usize = u16::MAX as usize + 1;
const WRITER_PACING_MARGIN_PERCENT: u32 = 2;
const SERIAL_LINK_BYTES_PER_SEC: usize = 11_520;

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

pub fn for_each_ddp_packet<E>(
    colors: &[[u8; 3]],
    sequence: &AtomicU8,
    packet: &mut Vec<u8>,
    mut emit: impl FnMut(usize, usize, &[u8]) -> Result<(), E>,
) -> Result<(), E> {
    let leds_per_chunk = DDP_MAX_PAYLOAD_BYTES / 3;
    // An empty frame is still one (empty) datagram.
    let total = colors.len().div_ceil(leds_per_chunk).max(1);
    for index in 0..total {
        let start = (index * leds_per_chunk).min(colors.len());
        let chunk = &colors[start..(start + leds_per_chunk).min(colors.len())];
        let payload_len = chunk.len() * 3;
        let byte_offset = (index * leds_per_chunk * 3) as u32;
        let flags = if index == total - 1 {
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
        emit(index, total, packet)?;
    }
    Ok(())
}

pub fn for_each_realtime_packet(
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

pub fn lumasync_v1_frame<const N: usize>(
    brightness: f32,
    rgb_triplets: &[[u8; 3]],
    wire_pixel: impl Fn([u8; 3]) -> [u8; N],
) -> Vec<u8> {
    let clamped_brightness = (brightness.clamp(0.0, 1.0) * 255.0).floor() as u8;
    let led_count = u16::try_from(rgb_triplets.len()).unwrap_or(u16::MAX);

    let mut packet = Vec::with_capacity(2 + 1 + 2 + (rgb_triplets.len() * N) + 1);
    packet.push(0xAA);
    packet.push(0x55);
    packet.push(clamped_brightness);
    packet.extend_from_slice(&led_count.to_le_bytes());

    for &pixel in rgb_triplets {
        packet.extend_from_slice(&wire_pixel(pixel));
    }

    let checksum = packet.iter().fold(0_u8, |acc, byte| acc ^ byte);
    packet.push(checksum);
    packet
}

pub fn extract_rgbw(corrected_rgb: [u8; 3]) -> [u8; 4] {
    let [r, g, b] = corrected_rgb;
    let w = r.min(g).min(b);
    [r - w, g - w, b - w, w]
}

pub fn encode_adalight_packet(
    brightness: f32,
    rgb_triplets: &[[u8; 3]],
    plan: &EncoderPlan,
) -> Vec<u8> {
    let brightness = brightness.clamp(0.0, 1.0);
    let count = rgb_triplets.len();
    let count_minus_one = u16::try_from(count.saturating_sub(1)).unwrap_or(u16::MAX);
    let hi = (count_minus_one >> 8) as u8;
    let lo = (count_minus_one & 0xFF) as u8;
    let header_checksum = hi ^ lo ^ 0x55;

    let mut packet = Vec::with_capacity(6 + count * 3);
    // "Ada" magic
    packet.push(0x41);
    packet.push(0x64);
    packet.push(0x61);
    packet.push(hi);
    packet.push(lo);
    packet.push(header_checksum);

    for &pixel in rgb_triplets {
        packet.extend_from_slice(&scale_brightness(plan.wire_rgb(pixel), brightness));
    }

    packet
}

fn scale_brightness(pixel: [u8; 3], brightness: f32) -> [u8; 3] {
    pixel.map(|v| (v as f32 * brightness).round().clamp(0.0, 255.0) as u8)
}

fn wire_duration(bytes: usize) -> std::time::Duration {
    std::time::Duration::from_nanos(
        (bytes as u64).saturating_mul(1_000_000_000) / SERIAL_LINK_BYTES_PER_SEC as u64,
    )
}

pub fn link_pacing(packet_len: usize) -> Duration {
    wire_duration(packet_len) * (100 + WRITER_PACING_MARGIN_PERCENT) / 100
}

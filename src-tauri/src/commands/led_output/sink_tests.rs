//! `SerialSink` over a recording sender: what it writes for each profile and
//! chip, that its plan is built once, and the colour order it patches live.

use std::sync::Arc;

use super::correction::ColorCorrectionConfig;
use super::encode::by_name::encode_led_packet;
use super::serial::LedOutputBridge;
use super::sink::SerialSink;
use super::strip_wire::StripWire;
use super::test_support::FakeSender;
use super::wire::{FirmwareProfile, LedChipType};
use crate::commands::led_sink::LedSink;

// ---------------------------------------------------------------------------
// SerialSink tests
// ---------------------------------------------------------------------------

#[test]
fn serial_sink_send_frame_writes_encoded_packet() {
    let sender = Arc::new(FakeSender::successful());
    let bridge = LedOutputBridge::from_sender(sender.clone());
    let mut sink = SerialSink::new(bridge, Some("COM3".to_string()), 1.0);

    sink.start().expect("start should succeed");
    let frame = [[255_u8, 0, 0], [0, 255, 0]];
    sink.send_frame(&frame).expect("send_frame should succeed");

    let writes = sender.writes();
    assert_eq!(writes.len(), 1);
    assert_eq!(writes[0].0, "COM3");
    assert_eq!(writes[0].1, encode_led_packet(1.0, &frame));
}

// ---------------------------------------------------------------------------
// EncoderPlan — one plan feeds every serial encoder
// ---------------------------------------------------------------------------

const GOLDEN_FRAME: [[u8; 3]; 4] = [[200, 100, 50], [128, 64, 32], [255, 255, 255], [0, 7, 250]];

fn custom_corrections() -> ColorCorrectionConfig {
    ColorCorrectionConfig {
        gamma_r: 1.8,
        gamma_g: 2.0,
        gamma_b: 2.6,
        kelvin: 4000,
        saturation: 1.3,
        ..ColorCorrectionConfig::default()
    }
}

const ENCODERS: [(FirmwareProfile, LedChipType); 3] = [
    (FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb),
    (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb),
    (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw),
];

// Brightness 0.8 on v1 frames exercises the header byte. Adalight is written
// at 1.0: it ignored brightness before, so only its full-brightness bytes
// are comparable with the captured ones.
fn golden_brightness(profile: FirmwareProfile) -> f32 {
    match profile {
        FirmwareProfile::LumaSyncV1 => 0.8,
        FirmwareProfile::Adalight => 1.0,
    }
}

fn sink_writes(
    profile: FirmwareProfile,
    chip: LedChipType,
    corrections: ColorCorrectionConfig,
    frame: &[[u8; 3]],
) -> Vec<u8> {
    sink_writes_at(
        golden_brightness(profile),
        profile,
        chip,
        corrections,
        frame,
    )
}

fn sink_writes_at(
    brightness: f32,
    profile: FirmwareProfile,
    chip: LedChipType,
    corrections: ColorCorrectionConfig,
    frame: &[[u8; 3]],
) -> Vec<u8> {
    let sender = Arc::new(FakeSender::successful());
    let bridge = LedOutputBridge::from_sender(sender.clone());
    let mut sink = SerialSink::on_wire(
        bridge,
        Some("COM9".into()),
        brightness,
        StripWire::of(profile, chip),
        &corrections,
    );
    sink.send_frame(frame).expect("send should succeed");
    sender.writes().remove(0).1
}

/// Bytes captured from the pre-plan encoders; the plan must not move one.
#[test]
fn default_corrections_are_byte_identical_to_the_pre_plan_encoders() {
    let expected: [&[u8]; 3] = [
        &[
            170, 85, 204, 4, 0, 149, 33, 7, 56, 12, 3, 255, 255, 255, 0, 0, 244, 184,
        ],
        &[
            65, 100, 97, 0, 3, 86, 149, 33, 7, 56, 12, 3, 255, 255, 255, 0, 0, 244,
        ],
        &[
            170, 85, 204, 4, 0, 142, 26, 0, 7, 53, 9, 0, 3, 0, 0, 0, 255, 0, 0, 244, 0, 144,
        ],
    ];
    for ((profile, chip), bytes) in ENCODERS.into_iter().zip(expected) {
        let written = sink_writes(
            profile,
            chip,
            ColorCorrectionConfig::default(),
            &GOLDEN_FRAME,
        );
        assert_eq!(written, bytes, "{profile:?} + {chip:?} drifted at defaults");
    }
}

/// Bytes that move only on purpose: last when saturation came to keep lightness and hue.
#[test]
fn custom_corrections_on_adalight_and_sk6812_are_pinned() {
    let adalight = sink_writes(
        FirmwareProfile::Adalight,
        LedChipType::Ws2812bGrb,
        custom_corrections(),
        &GOLDEN_FRAME,
    );
    assert_eq!(
        adalight,
        [65, 100, 97, 0, 3, 86, 182, 21, 0, 82, 9, 0, 255, 166, 84, 0, 0, 80]
    );
    let rgbw = sink_writes(
        FirmwareProfile::LumaSyncV1,
        LedChipType::Sk6812Rgbw,
        custom_corrections(),
        &GOLDEN_FRAME,
    );
    assert_eq!(
        rgbw,
        [170, 85, 204, 4, 0, 182, 21, 0, 0, 82, 9, 0, 0, 171, 82, 0, 84, 0, 0, 80, 0, 50]
    );
}

/// A LumaSync v1 frame carries its brightness and the firmware applies it, so its pixels are those of
/// full brightness, for light as for a picture we drew. Adalight's are dimmed.
#[test]
fn v1_light_is_not_dimmed_by_the_host() {
    let light = [super::correction::oklab::Oklab::of_light([0.6, 0.2, 0.01]); 8];
    let packet = |profile, brightness| {
        let sender = Arc::new(FakeSender::successful());
        let mut sink = SerialSink::on_wire(
            LedOutputBridge::from_sender(sender.clone()),
            Some("COM9".into()),
            brightness,
            StripWire::of(profile, LedChipType::Ws2812bGrb),
            &ColorCorrectionConfig::default(),
        );
        sink.send_light(&light, 1.0).expect("send should succeed");
        sender.writes().remove(0).1
    };
    let (full, dim) = (
        packet(FirmwareProfile::LumaSyncV1, 1.0),
        packet(FirmwareProfile::LumaSyncV1, 0.3),
    );
    assert_eq!(dim[..5], [0xAA, 0x55, 76, 8, 0]);
    assert_eq!(dim[5..dim.len() - 1], full[5..full.len() - 1]);
    let adalight = packet(FirmwareProfile::Adalight, 0.3);
    assert_eq!(adalight[6], 45);
}

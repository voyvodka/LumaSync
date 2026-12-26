//! Byte-exact packets from every encoder, the SK6812 white extraction, and the
//! colour order's slot permutation.

use super::correction::{ColorCorrectionConfig, EncoderPlan};
use super::encode::by_name::{
    encode_adalight_packet, encode_led_packet, encode_lumasync_v1_packet, encode_sk6812_packet,
};
use super::encode::encode_packet_for_output;
use super::wire::{FirmwareProfile, LedChipType, LedColorOrder, WirePixelLayout};

// ---------------------------------------------------------------------------
// LumaSync v1 regression
// ---------------------------------------------------------------------------

#[test]
fn solid_payload_encodes_to_deterministic_packet() {
    // Gamma 2.2: gamma(128) = 56, gamma(255) = 255, gamma(0) = 0.
    let packet = encode_led_packet(0.5, &[[255, 0, 128]]);
    assert_eq!(packet, vec![0xAA, 0x55, 127, 1, 0, 255, 0, 56, 70]);
}

#[test]
fn default_corrections_produce_byte_exact_output() {
    let frame = &[[255_u8, 0, 128], [64, 200, 10]];
    let default_packet = encode_led_packet(0.75, frame);
    let corrections_packet = encode_lumasync_v1_packet(0.75, frame, &EncoderPlan::default());
    assert_eq!(
        default_packet, corrections_packet,
        "default corrections must be byte-exact with encode_led_packet"
    );
}

// ---------------------------------------------------------------------------
// Adalight encoder — byte-exact header verification
// ---------------------------------------------------------------------------

#[test]
fn adalight_header_is_byte_exact() {
    // 1 LED → count-1 = 0 → hi=0, lo=0, checksum = 0^0^0x55 = 0x55
    let packet = encode_adalight_packet(1.0, &[[255, 0, 0]], &EncoderPlan::default());
    assert_eq!(
        &packet[..6],
        &[0x41, 0x64, 0x61, 0x00, 0x00, 0x55],
        "Adalight 1-LED header must be [Ada, 0x00, 0x00, 0x55]"
    );
    // Gamma 2.2: 255→255, 0→0
    assert_eq!(&packet[6..], &[255, 0, 0]);
}

#[test]
fn adalight_header_count_is_big_endian_count_minus_one() {
    // 300 LEDs → count-1 = 299 = 0x012B → hi=0x01, lo=0x2B
    // checksum = 0x01 ^ 0x2B ^ 0x55 = 0x7F
    let colors: Vec<[u8; 3]> = vec![[0u8; 3]; 300];
    let packet = encode_adalight_packet(1.0, &colors, &EncoderPlan::default());
    assert_eq!(packet[3], 0x01, "HIGH byte of count-1 for 300 LEDs");
    assert_eq!(packet[4], 0x2B, "LOW byte of count-1 for 300 LEDs");
    assert_eq!(
        packet[5],
        0x01 ^ 0x2B ^ 0x55,
        "Adalight header checksum mismatch"
    );
}

// ---------------------------------------------------------------------------
// SK6812 RGBW encoder
// ---------------------------------------------------------------------------

/// The white LED takes what the three have in common: W = min(R, G, B), taken off each.
#[test]
fn the_white_led_takes_over_what_red_green_and_blue_share() {
    for (rgb, rgbw) in [
        ([200, 100, 50], [150, 50, 0, 50]),
        ([255, 255, 255], [0, 0, 0, 255]),
        ([255, 0, 0], [255, 0, 0, 0]),
    ] {
        let packet = encode_sk6812_packet(1.0, &[rgb], &linear_plan());
        assert_eq!(packet[5..9], rgbw, "{rgb:?}");
    }
}

#[test]
fn sk6812_packet_has_correct_framing_and_4_bytes_per_pixel() {
    let corrections = ColorCorrectionConfig::default();
    let frame = &[[255_u8, 0, 0], [0, 255, 0], [0, 0, 255]];
    let packet = encode_sk6812_packet(1.0, frame, &EncoderPlan::new(&corrections));

    // Header: [0xAA, 0x55, brightness, count_lo, count_hi]
    assert_eq!(packet[0], 0xAA, "magic byte 0");
    assert_eq!(packet[1], 0x55, "magic byte 1");
    assert_eq!(packet[2], 255, "brightness=1.0 → 255");
    assert_eq!(packet[3], 3, "count_lo for 3 LEDs");
    assert_eq!(packet[4], 0, "count_hi for 3 LEDs");

    // Payload: 3 pixels × 4 bytes = 12 bytes + header(5) + checksum(1) = 18
    assert_eq!(
        packet.len(),
        5 + 3 * 4 + 1,
        "SK6812 packet: 5 header + 3*4 RGBW + 1 checksum"
    );
}

#[test]
fn sk6812_packet_checksum_is_xor_of_all_preceding_bytes() {
    let corrections = ColorCorrectionConfig::default();
    let frame = &[[100_u8, 50, 25]];
    let packet = encode_sk6812_packet(0.5, frame, &EncoderPlan::new(&corrections));

    let expected_checksum = packet[..packet.len() - 1]
        .iter()
        .fold(0_u8, |acc, &b| acc ^ b);
    assert_eq!(
        *packet.last().unwrap(),
        expected_checksum,
        "SK6812 packet checksum must be XOR of all preceding bytes"
    );
}

// ---------------------------------------------------------------------------
// Colour order
// ---------------------------------------------------------------------------

fn linear_plan() -> EncoderPlan {
    EncoderPlan::new(&ColorCorrectionConfig {
        gamma_r: 1.0,
        gamma_g: 1.0,
        gamma_b: 1.0,
        kelvin: 6500,
        saturation: 1.0,
        ..ColorCorrectionConfig::default()
    })
}

#[test]
fn every_color_order_permutes_the_wire_slots() {
    let cases = [
        (LedColorOrder::Rgb, [1, 2, 3]),
        (LedColorOrder::Rbg, [1, 3, 2]),
        (LedColorOrder::Grb, [2, 1, 3]),
        (LedColorOrder::Gbr, [2, 3, 1]),
        (LedColorOrder::Brg, [3, 1, 2]),
        (LedColorOrder::Bgr, [3, 2, 1]),
    ];
    for (order, wire) in cases {
        let plan = linear_plan().with_color_order(order);
        let v1 = encode_lumasync_v1_packet(1.0, &[[1, 2, 3]], &plan);
        assert_eq!(&v1[5..8], &wire, "{order:?} on LumaSync v1");
        assert_eq!(
            *v1.last().unwrap(),
            v1[..v1.len() - 1].iter().fold(0, |acc, b| acc ^ b),
            "{order:?}: the checksum covers the reordered bytes"
        );
        let ada = encode_adalight_packet(1.0, &[[1, 2, 3]], &plan);
        assert_eq!(&ada[6..9], &wire, "{order:?} on Adalight");
    }
}

#[test]
fn rgbw_reorders_rgb_and_keeps_w_in_the_fourth_slot() {
    // Linear: corrected == input, so W = min(200, 100, 50) = 50 and
    // R'G'B' = 150, 50, 0 before the order is applied.
    let cases = [
        (LedColorOrder::Rgb, [150, 50, 0, 50]),
        (LedColorOrder::Grb, [50, 150, 0, 50]),
        (LedColorOrder::Bgr, [0, 50, 150, 50]),
        (LedColorOrder::Brg, [0, 150, 50, 50]),
    ];
    for (order, wire) in cases {
        let plan = linear_plan().with_color_order(order);
        let packet = encode_sk6812_packet(1.0, &[[200, 100, 50]], &plan);
        assert_eq!(&packet[5..9], &wire, "{order:?} on SK6812");
    }
}

/// Every framing: the picture is the same bytes as in a short packet, and the rest is black.
#[test]
fn a_packet_goes_on_in_black_past_the_picture() {
    let picture = [[255_u8, 0, 128], [64, 200, 10], [90, 90, 90]];
    for (profile, chip, header) in [
        (FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb, 5),
        (FirmwareProfile::LumaSyncV1, LedChipType::Sk6812Rgbw, 5),
        (FirmwareProfile::Adalight, LedChipType::Ws2812bGrb, 6),
    ] {
        let packet = |length| {
            encode_packet_for_output(
                profile,
                chip,
                0.5,
                &picture,
                &EncoderPlan::default(),
                length,
            )
        };
        let short = packet(0);
        assert_eq!(packet(3), short, "{profile:?} {chip:?}");
        assert_eq!(packet(2), short, "a picture is never cut");

        let long = packet(300);
        let bytes = WirePixelLayout::for_output(profile, chip).bytes_per_pixel();
        let (lit, end) = (header + 3 * bytes, header + 300 * bytes);
        assert_eq!(long[header..lit], short[header..lit]);
        assert!(long[lit..end].iter().all(|byte| *byte == 0));
        let (count, checksum) = match profile {
            FirmwareProfile::LumaSyncV1 => (
                300_u16.to_le_bytes(),
                long[..end].iter().fold(0, |x, byte| x ^ byte),
            ),
            FirmwareProfile::Adalight => (299_u16.to_be_bytes(), long[3] ^ long[4] ^ 0x55),
        };
        assert_eq!(long[3..5], count);
        match profile {
            FirmwareProfile::LumaSyncV1 => assert_eq!(long[end..], [checksum]),
            FirmwareProfile::Adalight => {
                assert_eq!((long[5], long.len()), (checksum, end));
            }
        }
    }
}

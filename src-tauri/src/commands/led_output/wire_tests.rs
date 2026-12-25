//! The serial budget: what a frame costs on the wire and how fast the
//! link can carry it.

use std::time::Duration;

use super::wire::{
    derive_base_interval_ms_for, frame_wire_bytes, frame_wire_time_ms, link_max_fps, link_pacing,
    wire_duration, DEFAULT_SERIAL_BAUD, LED_FRAME_HEADER_BYTES, SERIAL_BAUD_RATES,
};

#[test]
fn derive_base_interval_ms_60_leds() {
    // 60 × 3 + 6 = 186 bytes; max_fps = 11520 / 186 = 61 → clamp 60 → 16ms
    assert_eq!(derive_base_interval_ms_for(60, 3, DEFAULT_SERIAL_BAUD), 16);
}

#[test]
fn derive_base_interval_ms_100_leds() {
    // 100 × 3 + 6 = 306; max_fps = 11520 / 306 = 37; 1000/37 = 27ms
    assert_eq!(derive_base_interval_ms_for(100, 3, DEFAULT_SERIAL_BAUD), 27);
}

#[test]
fn derive_base_interval_ms_200_leds() {
    // 200 × 3 + 6 = 606; max_fps = 11520 / 606 = 19; 1000/19 = 52ms
    assert_eq!(derive_base_interval_ms_for(200, 3, DEFAULT_SERIAL_BAUD), 52);
}

#[test]
fn derive_base_interval_ms_clamps_slow_strips() {
    // very many LEDs → would be < 10 fps → min 10 fps → 100ms
    let interval = derive_base_interval_ms_for(4000, 3, DEFAULT_SERIAL_BAUD);
    assert_eq!(interval, 100); // 1000 / 10 = 100
}

#[test]
fn frame_wire_bytes_counts_header_for_both_chip_widths() {
    // LumaSync v1: 2 magic + 1 brightness + 2 count LE + payload + 1 XOR.
    assert_eq!(frame_wire_bytes(60, 3), 186);
    assert_eq!(frame_wire_bytes(60, 4), 246);
    assert_eq!(frame_wire_bytes(0, 3), LED_FRAME_HEADER_BYTES);
}

#[test]
fn frame_wire_time_rounds_up_never_under_reporting_the_link() {
    // 186 bytes / 11520 B/s = 16.15 ms → 17 ms. Rounding DOWN to 16 would
    // reintroduce the exact overrun this helper exists to prevent.
    assert_eq!(frame_wire_time_ms(60, 3, DEFAULT_SERIAL_BAUD), 17);
    // 606 / 11520 = 52.6 ms → 53 ms
    assert_eq!(frame_wire_time_ms(200, 3, DEFAULT_SERIAL_BAUD), 53);
    // A zero-LED strip still costs the header; never returns 0.
    assert_eq!(frame_wire_time_ms(0, 3, DEFAULT_SERIAL_BAUD), 1);
}

/// A 164-LED strip runs at 23 fps and that is the wire, not the software.
///
/// This number has been read as a pipeline shortfall more than once, and
/// the proposed fixes — moving the sink write off the capture thread,
/// splitting the frame across two channels — were aimed at a bottleneck
/// that is not there. `164 * 3 + 6 = 498` bytes against 11 520 B/s is
/// 23.1 fps exactly. The link is full. Nothing above it is slow.
///
/// Raising it means raising the baud rate, which the board's firmware decides:
/// an Adalight sketch can be built for another one and picked for it, and a
/// LumaSync v1 firmware listens at this one alone.
#[test]
fn a_164_led_strip_is_capped_by_the_link_at_23_fps() {
    assert_eq!(frame_wire_bytes(164, 3), 498);
    let ceiling = link_max_fps(164, 3, DEFAULT_SERIAL_BAUD);
    assert!(
        (23.0..24.0).contains(&ceiling),
        "expected the 115 200-baud ceiling near 23 fps, got {ceiling}"
    );
}

#[test]
fn rgbw_costs_a_third_more_wire_time_than_grb() {
    let grb = frame_wire_time_ms(100, 3, DEFAULT_SERIAL_BAUD);
    let rgbw = frame_wire_time_ms(100, 4, DEFAULT_SERIAL_BAUD);
    assert_eq!(grb, 27); // 306 / 11520 = 26.6 → 27
    assert_eq!(rgbw, 36); // 406 / 11520 = 35.2 → 36
    assert!(rgbw > grb, "RGBW must never be budgeted as if it were GRB");
}

#[test]
fn derive_base_interval_is_chip_aware() {
    // SK6812 RGBW at the same LED count must ask for a slower rate.
    assert!(
        derive_base_interval_ms_for(100, 4, DEFAULT_SERIAL_BAUD)
            > derive_base_interval_ms_for(100, 3, DEFAULT_SERIAL_BAUD)
    );
}

#[test]
fn derive_base_interval_alone_understates_long_strips() {
    // Documents WHY the worker clamps against frame_wire_time_ms: the
    // 10 fps floor caps the derived interval at 100 ms while a 4000-LED
    // strip physically needs ~1.04 s per frame.
    assert_eq!(
        derive_base_interval_ms_for(4000, 3, DEFAULT_SERIAL_BAUD),
        100
    );
    assert_eq!(frame_wire_time_ms(4000, 3, DEFAULT_SERIAL_BAUD), 1043);
}

#[test]
fn link_max_fps_matches_the_wire_budget() {
    // 11520 / 186 = 61.9 fps for a 60-LED GRB strip.
    let fps = link_max_fps(60, 3, DEFAULT_SERIAL_BAUD);
    assert!((fps - 61.94).abs() < 0.05, "unexpected fps ceiling: {fps}");
    // RGBW at the same count drops the ceiling below 50 fps.
    assert!(link_max_fps(60, 4, DEFAULT_SERIAL_BAUD) < 50.0);
}

/// The arithmetic as it was while there was one speed, for every strip.
#[test]
fn at_the_default_speed_every_number_is_the_one_it_always_was() {
    for leds in 0..=4000_u16 {
        for bytes_per_pixel in [3, 4] {
            let bytes = usize::from(leds) * bytes_per_pixel + 6;
            let of = |helper: fn(u16, usize, u32) -> u64| {
                helper(leds, bytes_per_pixel, DEFAULT_SERIAL_BAUD)
            };
            let wire = Duration::from_nanos(bytes as u64 * 1_000_000_000 / 11_520);
            assert_eq!(wire_duration(bytes, DEFAULT_SERIAL_BAUD), wire);
            assert_eq!(link_pacing(bytes, DEFAULT_SERIAL_BAUD), wire * 102 / 100);
            assert_eq!(
                of(frame_wire_time_ms),
                (bytes as u64 * 1000).div_ceil(11_520),
                "{leds} LEDs"
            );
            assert_eq!(
                of(|leds, pixel, baud| derive_base_interval_ms_for(leds, pixel, baud).into()),
                (1000 / (11_520 / bytes as u64).clamp(10, 60)).max(16),
                "{leds} LEDs"
            );
        }
    }
}

/// 164 LEDs: the time on the cable, and the frames the strip can show once its board, which may hear
/// nothing while it hands the LEDs their colours, has time for that.
#[test]
fn a_faster_link_shortens_the_wire_and_leaves_the_board_time_to_show() {
    let expected = [
        (115_200, 43.2, 22.7),
        (230_400, 21.6, 36.7),
        (460_800, 10.8, 61.6),
        (500_000, 10.0, 65.0),
        (921_600, 5.4, 93.2),
        (1_000_000, 5.0, 97.1),
        (2_000_000, 2.5, 128.9),
    ];
    assert_eq!(expected.map(|(baud, ..)| baud), SERIAL_BAUD_RATES);
    for (baud, on_wire, shown) in expected {
        let wire_ms = wire_duration(498, baud).as_secs_f64() * 1000.0;
        assert!((wire_ms - on_wire).abs() < 0.05, "{baud}: {wire_ms:.2} ms");
        let a_second = 1.0 / link_pacing(498, baud).as_secs_f64();
        assert!((a_second - shown).abs() < 0.05, "{baud}: {a_second:.2}/s");
        assert!(link_max_fps(164, 3, baud) >= a_second as f32);
    }
}

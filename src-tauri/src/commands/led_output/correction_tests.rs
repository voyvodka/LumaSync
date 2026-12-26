//! The correction stages one at a time — Kelvin, saturation, per-channel
//! gamma — and the single-pixel helper Hue and Solid use.

use super::correction::oklab::Oklab;
use super::correction::{
    apply_color_correction_rgb, kelvin_to_rgb_multipliers, ColorCorrectionConfig, EncoderPlan,
};
use super::encode::by_name::{encode_led_packet, encode_lumasync_v1_packet};

// ---------------------------------------------------------------------------
// Kelvin white-balance
// ---------------------------------------------------------------------------

#[test]
fn kelvin_3200_produces_warm_tint() {
    let muls = kelvin_to_rgb_multipliers(3200);
    assert_eq!(muls[0], 1.0_f32, "R must be 1.0 below 6600 K");
    assert!(
        muls[2] < 0.7_f32,
        "B multiplier must be <0.7 at 3200 K, got {}",
        muls[2]
    );
}

#[test]
fn kelvin_6500_packet_is_byte_exact_with_default_encode() {
    let frame = &[[255_u8, 128, 64]];
    let default_packet = encode_led_packet(1.0, frame);
    let plan = EncoderPlan::new(&ColorCorrectionConfig {
        kelvin: 6500,
        ..ColorCorrectionConfig::default()
    });
    let kelvin_packet = encode_lumasync_v1_packet(1.0, frame, &plan);
    assert_eq!(
        default_packet, kelvin_packet,
        "6500 K must be byte-exact identity"
    );
}

// ---------------------------------------------------------------------------
// Dark areas
// ---------------------------------------------------------------------------

fn dark_at(dark_threshold: f32) -> EncoderPlan {
    EncoderPlan::new(&ColorCorrectionConfig {
        dark_threshold,
        ..ColorCorrectionConfig::default()
    })
}

/// 4 % is code 10: noise goes to nothing, a colour a fifth over it is whole, and between them it fades
/// at the hue it has.
#[test]
fn dark_areas_fade_to_off_below_the_threshold() {
    let (plan, plain) = (dark_at(4.0), dark_at(0.0));
    let of = |plan: &EncoderPlan, codes: [f32; 3]| {
        plan.light(
            Oklab::of_light(super::correction::light_of_codes(codes)),
            1.0,
        )
    };
    for code in 0..=7 {
        assert_eq!(of(&plan, [code as f32; 3]), [0.0; 3], "code {code}");
    }
    for codes in [[13.0; 3], [0.0, 0.0, 14.0], [40.0, 3.0, 2.0], [255.0; 3]] {
        assert_eq!(of(&plan, codes), of(&plain, codes), "{codes:?}");
    }
    let mut last = 0.0;
    for step in 0..=60 {
        let code = 7.0 + step as f32 / 10.0;
        let (is, was) = (
            of(&plan, [code, code / 2.0, 0.0]),
            of(&plain, [code, code / 2.0, 0.0]),
        );
        assert!(is[0] >= last && is[0] <= was[0]);
        assert!(
            (is[1] * was[0] - is[0] * was[1]).abs() < 1e-7,
            "its hue at code {code}"
        );
        last = is[0];
    }
    let faint = Oklab::of_light([1e-5; 3]);
    assert!(plain.light(faint, 1.0)[1] > 0.9e-5, "at 0 nothing goes out");
}

// ---------------------------------------------------------------------------
// Per-channel gamma
// ---------------------------------------------------------------------------

fn at_gamma(gamma_r: f32, gamma_g: f32, gamma_b: f32) -> EncoderPlan {
    EncoderPlan::new(&ColorCorrectionConfig {
        gamma_r,
        gamma_g,
        gamma_b,
        ..ColorCorrectionConfig::default()
    })
}

#[test]
fn gamma_2_2_is_the_table_that_always_shipped() {
    // `(i/255)^2.2 * 255` to the nearest byte: what the wire has carried since the first release.
    let plan = at_gamma(2.2, 2.2, 2.2);
    for (code, byte) in [
        (0, 0),
        (1, 0),
        (10, 0),
        (64, 12),
        (128, 56),
        (200, 149),
        (254, 253),
        (255, 255),
    ] {
        assert_eq!(plan.correct([code; 3]), [byte; 3], "code {code}");
    }
}

// ---------------------------------------------------------------------------
// apply_color_correction_rgb — Hue single-pixel helper
// ---------------------------------------------------------------------------

#[test]
fn color_correction_rgb_pipeline_order_matches_usb_encoder() {
    // Non-trivial config: saturation boost + warm Kelvin + default gamma.
    // Expected golden output is computed from the USB batch encoder so both
    // sides are proven identical rather than just separately plausible.
    let cfg = ColorCorrectionConfig {
        gamma_r: 2.2,
        gamma_g: 2.2,
        gamma_b: 2.2,
        kelvin: 3200,
        saturation: 1.5,
        ..ColorCorrectionConfig::default()
    };
    let pixel = [200_u8, 100, 50];
    let (r_out, g_out, b_out) = apply_color_correction_rgb((pixel[0], pixel[1], pixel[2]), &cfg);

    // The USB encoder applies the same pipeline via EncoderPlan.
    let packet = encode_lumasync_v1_packet(1.0, &[pixel], &EncoderPlan::new(&cfg));
    // RGB payload starts at index 5 (after 0xAA 0x55 brightness count_lo count_hi).
    let (batch_r, batch_g, batch_b) = (packet[5], packet[6], packet[7]);

    assert_eq!(
        (r_out, g_out, b_out),
        (batch_r, batch_g, batch_b),
        "Hue single-pixel helper must be byte-identical with USB batch encoder"
    );
}

//! The correction stages one at a time — Kelvin, saturation, per-channel
//! gamma — and the single-pixel helper Hue and Solid use.

use super::correction::oklab::Oklab;
use super::correction::{
    apply_color_correction_rgb, gamma_lut_builds_on_this_thread, kelvin_to_rgb_multipliers,
    light_of_code, saturate_light, ColorCorrectionConfig, EncoderPlan,
};
use super::encode::by_name::{encode_led_packet, encode_lumasync_v1_packet};

// ---------------------------------------------------------------------------
// Kelvin white-balance
// ---------------------------------------------------------------------------

#[test]
fn kelvin_6500_returns_identity_multipliers() {
    let muls = kelvin_to_rgb_multipliers(6500);
    assert_eq!(muls, [1.0_f32, 1.0_f32, 1.0_f32]);
}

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
fn kelvin_9000_produces_cool_tint() {
    let muls = kelvin_to_rgb_multipliers(9000);
    assert_eq!(muls[2], 1.0_f32, "B must be 1.0 above 6600 K");
    assert!(
        muls[0] < 0.9_f32,
        "R multiplier must be <0.9 at 9000 K, got {}",
        muls[0]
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

#[test]
fn kelvin_warm_tint_changes_blue_channel() {
    let warm = ColorCorrectionConfig {
        kelvin: 2700,
        ..ColorCorrectionConfig::default()
    };
    let out = EncoderPlan::new(&warm).correct([255, 255, 255]);
    assert!(
        out[2] < 200,
        "Blue channel should be reduced at 2700 K, got {}",
        out[2]
    );
}

// ---------------------------------------------------------------------------
// Saturation correction
// ---------------------------------------------------------------------------

fn oklab([r, g, b]: [f32; 3]) -> [f32; 3] {
    let l = (0.412_221_46 * r + 0.536_332_55 * g + 0.051_445_995 * b).cbrt();
    let m = (0.211_903_5 * r + 0.680_699_5 * g + 0.107_396_96 * b).cbrt();
    let s = (0.088_302_46 * r + 0.281_718_85 * g + 0.629_978_7 * b).cbrt();
    [
        0.210_454_26 * l + 0.793_617_8 * m - 0.004_072_047 * s,
        1.977_998_5 * l - 2.428_592_2 * m + 0.450_593_7 * s,
        0.025_904_037 * l + 0.782_771_77 * m - 0.808_675_77 * s,
    ]
}

/// Every colour a cube of `steps` a side has.
fn colours(steps: u8) -> impl Iterator<Item = [f32; 3]> {
    let at = move |i: u8| light_of_code(f32::from(i) * 255.0 / f32::from(steps - 1));
    (0..steps).flat_map(move |r| {
        (0..steps).flat_map(move |g| (0..steps).map(move |b| [at(r), at(g), at(b)]))
    })
}

#[test]
fn saturation_1_changes_nothing() {
    let plan = EncoderPlan::default();
    for light in colours(6) {
        for (is, was) in plan
            .light(Oklab::of_light(light), 1.0)
            .into_iter()
            .zip(light)
        {
            assert!((is - was).abs() < 1e-4, "{light:?}: {is} for {was}");
        }
    }
}

#[test]
fn no_saturation_is_a_grey_as_light_to_the_eye() {
    for light in colours(6) {
        let [r, g, b] = saturate_light(light, 0.0);
        assert!((r - g).abs() < 2e-5 && (g - b).abs() < 2e-5, "{light:?}");
        assert!((0.0..=1.0).contains(&g));
    }
}

/// The mode's saturation and the strip's own are one factor, so half of one and twice the other is
/// the picture as it was.
#[test]
fn the_two_saturations_are_one_factor() {
    let plan = EncoderPlan::new(&ColorCorrectionConfig {
        saturation: 2.0,
        ..ColorCorrectionConfig::default()
    });
    let light = [0.4, 0.2, 0.1];
    let colour = Oklab::of_light(light);
    assert_eq!(plan.light(colour, 0.5), colour.light());
    assert_eq!(plan.light(colour, 1.0), saturate_light(light, 2.0));
}

/// A colour that cannot be made more vivid stops at the edge of what the LEDs can show, at the
/// lightness and hue it had. A clamp of each channel moved both.
#[test]
fn a_colour_at_the_edge_keeps_its_lightness_and_hue() {
    let [r, g, b] = saturate_light([0.0, 0.0, 0.5], 1.5);
    assert!(
        r < 1e-4 && g < 1e-4 && (b - 0.5).abs() < 1e-4,
        "blue is as blue as it gets"
    );
    let (mut off, mut n) = ([0.0f32; 2], 0.0);
    for factor in [1.2, 1.5, 2.0] {
        for light in colours(9) {
            let (is, was) = (oklab(saturate_light(light, factor)), oklab(light));
            // Hue as a distance across: next to grey an angle says nothing.
            let across = (is[1] * was[2] - is[2] * was[1]).abs() / was[1].hypot(was[2]).max(1e-3);
            assert!(
                (is[0] - was[0]).abs() < 0.003,
                "{light:?}: {is:?} for {was:?}"
            );
            assert!(across < 0.006, "{light:?}: {is:?} for {was:?}");
            assert!(is[1].hypot(is[2]) + 1e-3 >= was[1].hypot(was[2]));
            off[0] += (is[0] - was[0]).abs();
            off[1] += across;
            n += 1.0;
        }
    }
    assert!(off[0] / n < 2e-5 && off[1] / n < 5e-5, "{off:?} over {n}");
}

// ---------------------------------------------------------------------------
// Tint
// ---------------------------------------------------------------------------

/// White goes across the Kelvin line, as far at every gamma, and no channel past full.
#[test]
fn tint_moves_white_between_green_and_magenta() {
    let white = |tint: f32, gamma: f32, kelvin: u16| {
        EncoderPlan::new(&ColorCorrectionConfig {
            tint,
            kelvin,
            gamma_r: gamma,
            gamma_g: gamma,
            gamma_b: gamma,
            ..ColorCorrectionConfig::default()
        })
        .correct_precise([255.0; 3])
    };
    assert_eq!(white(0.0, 2.2, 6500), [1.0; 3]);
    for gamma in [1.0, 2.2, 3.0] {
        let [r, g, b] = white(1.0, gamma, 6500);
        assert!((r - 1.0).abs() < 1e-5 && (g - 0.707).abs() < 1e-3 && (b - 1.0).abs() < 1e-5);
        let [r, g, b] = white(-1.0, gamma, 6500);
        assert!((r - 0.707).abs() < 1e-3 && (g - 1.0).abs() < 1e-5 && (b - 0.707).abs() < 1e-3);
        // Beside a white point it leaves red and blue to that.
        let (warm, tinted) = (white(0.0, gamma, 3000), white(0.5, gamma, 3000));
        assert!((warm[2] / warm[0] - tinted[2] / tinted[0]).abs() < 1e-5);
        assert!((tinted[1] / warm[1] / tinted[0] * warm[0] - 0.841).abs() < 1e-3);
    }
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

/// A colour somebody chose, an effect and a test are meant as they are, however dark.
#[test]
fn what_was_drawn_keeps_its_dark_colours() {
    let (plan, dim) = (dark_at(20.0), Oklab::of_light([0.004; 3]));
    assert_eq!(plan.light(dim, 1.0), [0.0; 3]);
    let mut drawn = EncoderPlan::default().for_drawn(true);
    drawn.follow(&plan);
    assert!(drawn.light(dim, 1.0)[0] > 0.0039);
    assert_eq!(
        plan.correct_precise([20.0; 3]),
        EncoderPlan::default().correct_precise([20.0; 3])
    );
}

#[test]
fn a_default_plan_packet_is_byte_exact_with_encode_led_packet() {
    let frame = &[[200_u8, 100, 50], [10, 20, 30]];
    let default_packet = encode_led_packet(0.8, frame);
    let corrections_packet = encode_lumasync_v1_packet(0.8, frame, &EncoderPlan::default());
    assert_eq!(default_packet, corrections_packet);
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
fn each_channel_has_its_own_gamma() {
    assert_eq!(at_gamma(1.0, 2.2, 2.2).correct([128; 3]), [128, 56, 56]);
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
fn color_correction_rgb_identity_at_defaults() {
    // Default config (gamma 2.2 / 6500 K / sat 1.0): saturation identity,
    // Kelvin identity, but gamma 2.2 maps 128 → 56 and 255 → 255.
    let cfg = ColorCorrectionConfig::default();
    let out = apply_color_correction_rgb((255, 0, 128), &cfg);
    // Compare with what the USB batch encoder produces for the same pixel.
    let batch_out = encode_led_packet(1.0, &[[255, 0, 128]]);
    // Batch packet: [0xAA 0x55 brightness(255) count_lo count_hi R G B checksum]
    // RGB bytes are at index 5..8.
    assert_eq!(
        out,
        (batch_out[5], batch_out[6], batch_out[7]),
        "apply_color_correction_rgb must match the USB batch encoder pixel output"
    );
}

#[test]
fn color_correction_rgb_kelvin_3200_produces_warm_tint() {
    // At 3200 K the blue multiplier is <0.7. After gamma 2.2 the blue
    // channel of a pure white pixel must be significantly reduced.
    let cfg = ColorCorrectionConfig {
        kelvin: 3200,
        ..ColorCorrectionConfig::default()
    };
    let (r, _g, b) = apply_color_correction_rgb((255, 255, 255), &cfg);
    assert_eq!(
        r, 255,
        "red must be full at 3200 K (below 6600 K threshold)"
    );
    assert!(
        b < 180,
        "blue must be substantially reduced at 3200 K, got {b}"
    );
}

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

#[test]
fn color_correction_rgb_saturation_zero_produces_greyscale() {
    let cfg = ColorCorrectionConfig {
        saturation: 0.0,
        kelvin: 6500, // identity Kelvin so only saturation changes the result
        gamma_r: 1.0, // linear gamma so luma is not distorted
        gamma_g: 1.0,
        gamma_b: 1.0,
        ..ColorCorrectionConfig::default()
    };
    let (r, g, b) = apply_color_correction_rgb((200, 100, 50), &cfg);
    assert_eq!(r, g, "R and G must be equal at saturation 0.0");
    assert_eq!(g, b, "G and B must be equal at saturation 0.0");
}

#[test]
fn a_default_plan_builds_no_curves() {
    let before = gamma_lut_builds_on_this_thread();
    let _ = EncoderPlan::default();
    let plan = EncoderPlan::new(&ColorCorrectionConfig::default());
    assert_eq!(gamma_lut_builds_on_this_thread(), before);
    assert_eq!(plan.curves_ptr(), None);
}

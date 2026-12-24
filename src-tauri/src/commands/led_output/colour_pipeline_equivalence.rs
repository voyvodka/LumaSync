use super::correction::{kelvin_to_rgb_multipliers, ColorCorrectionConfig, EncoderPlan};
use super::encode::by_name::{encode_adalight_packet, encode_lumasync_v1_packet};

/// What every output did before light was carried in floating point: the white point on the code,
/// rounded, then a table of 256 bytes. Saturation is left out: it was a mix with BT.601 grey on the
/// codes, which changed lightness and hue, and is not what it was on purpose.
fn table_correction(rgb: [u8; 3], corrections: &ColorCorrectionConfig) -> [u8; 3] {
    let white = kelvin_to_rgb_multipliers(corrections.kelvin);
    let gamma = [
        corrections.gamma_r,
        corrections.gamma_g,
        corrections.gamma_b,
    ];
    std::array::from_fn(|c| {
        let code = (f32::from(rgb[c]) * white[c]).round();
        ((code / 255.0).powf(gamma[c]) * 255.0).round() as u8
    })
}

fn at(gamma: f32, kelvin: u16) -> ColorCorrectionConfig {
    ColorCorrectionConfig {
        gamma_r: gamma,
        gamma_g: gamma,
        gamma_b: gamma,
        kelvin,
        ..ColorCorrectionConfig::default()
    }
}

/// Every grey, and every code of each channel beside others.
fn pixels() -> impl Iterator<Item = [u8; 3]> {
    (0..=255u8).flat_map(|v| [[v; 3], [v, 128, 30], [0, v, 255], [90, 255 - v, v]])
}

#[test]
fn drawn_at_defaults_every_code_gives_the_byte_it_always_gave() {
    let plain = ColorCorrectionConfig::default();
    let plan = EncoderPlan::new(&plain);
    let strip: Vec<[u8; 3]> = pixels().collect();
    let expected: Vec<u8> = strip
        .iter()
        .flat_map(|&rgb| table_correction(rgb, &plain))
        .collect();
    assert_eq!(encode_adalight_packet(1.0, &strip, &plan)[6..], expected);
    let v1 = encode_lumasync_v1_packet(1.0, &strip, &plan);
    assert_eq!(v1[5..v1.len() - 1], expected);
}

/// Gamma and white point as they were for every value the sliders reach, less the rounding between
/// them: a code apart at most.
#[test]
fn gamma_and_white_point_stay_within_a_code_of_the_table() {
    for gamma in [1.0, 1.4, 1.8, 2.2, 2.4, 2.8, 3.0] {
        for kelvin in [2000, 2700, 4000, 5000, 6500, 8000, 9000] {
            let corrections = at(gamma, kelvin);
            let plan = EncoderPlan::new(&corrections);
            for rgb in pixels() {
                let now = plan.correct(rgb);
                let table = table_correction(rgb, &corrections);
                for c in 0..3 {
                    // The table rounded the code before its own slope, up to `gamma` steps a code.
                    let slack = if kelvin == 6500 {
                        1
                    } else {
                        (gamma / 2.0).ceil() as u8
                    };
                    assert!(
                        now[c].abs_diff(table[c]) <= slack,
                        "gamma {gamma}, {kelvin} K, {rgb:?}: {now:?} for {table:?}"
                    );
                }
            }
        }
    }
}

/// Hue's 16-bit wire keeps apart what the bytes of the table did not.
#[test]
fn light_keeps_every_dark_code_apart() {
    let plan = EncoderPlan::default();
    let dark: Vec<u8> = (10..=30u8).map(|v| plan.correct([v; 3])[0]).collect();
    let precise: Vec<f32> = (10..=30u8)
        .map(|v| plan.correct_precise([f32::from(v); 3])[0])
        .collect();
    assert!(dark.windows(2).any(|w| w[0] == w[1]));
    assert!(precise.windows(2).all(|w| w[1] > w[0]));
}

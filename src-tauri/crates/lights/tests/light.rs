use lights::light::{Curve, Hsbk, Light, Profile, Rgb8, Rgbx8};

fn linear(rgb: [u8; 3]) -> [f32; 3] {
    rgb.map(|v| f32::from(v) / 255.0)
}

#[test]
fn order_and_top_reach_every_byte_colour() {
    let profile = Profile {
        order: [1, 0, 2],
        top: 254,
        ..Profile::LINEAR
    };
    let light = linear([10, 255, 30]);
    assert_eq!(Rgb8::of(light, &profile).bytes(), [254, 10, 30]);
    assert_eq!(Rgbx8::of(light, &profile).bytes(), [254, 10, 30]);
}

#[test]
fn a_white_led_takes_what_the_three_share() {
    let profile = Profile {
        white_led: true,
        ..Profile::LINEAR
    };
    let light = Rgbx8::of(linear([200, 100, 50]), &profile);
    assert_eq!(light.bytes(), [150, 50, 0, 50]);
}

/// Such a light turns each of the four values into light by itself, and there they add up.
#[test]
fn white_is_taken_out_of_the_light_and_not_out_of_the_values() {
    let profile = Profile {
        white_led: true,
        order: [1, 0, 2],
        ..Profile::SRGB
    };
    let light = Rgbx8::of([1.0, 0.6, 0.3], &profile);
    assert_eq!(light.bytes(), [149, 218, 0, 149]);
    assert_eq!(Rgbx8::of([1.0; 3], &profile).bytes(), [0, 0, 0, 255]);
}

#[test]
fn light_outside_the_range_is_cut() {
    for curve in [Curve::Linear, Curve::Srgb] {
        let profile = Profile {
            curve,
            ..Profile::LINEAR
        };
        let light = Rgb8::of([-1.0, 2.0, f32::INFINITY], &profile);
        assert_eq!(light.bytes(), [0, 255, 255]);
    }
}

#[test]
fn the_srgb_curve_is_the_standard_one() {
    let half = Rgb8::of([0.5, 0.002, 0.215_861], &Profile::SRGB);
    assert_eq!(half.bytes(), [188, 7, 128]);
}

#[test]
fn a_colour_turns_into_hue_saturation_and_brightness() {
    // Rows published with LIFX's protocol, computed with exact fractions.
    for (rgb, hsbk) in [
        ([255, 0, 0], [0, 65535, 65535, 6500]),
        ([0, 0, 255], [43691, 65535, 65535, 6500]),
        ([200, 180, 160], [5461, 13107, 51400, 6500]),
        ([16, 32, 64], [40050, 49151, 16448, 6500]),
        ([0, 0, 0], [0, 0, 0, 6500]),
    ] {
        assert_eq!(Hsbk::of(linear(rgb), &Profile::LINEAR).values(), hsbk);
    }
}

use lights::light::{Light, Profile, Rgb8, Rgbx8, Row};
use lights::rounding::{Rounding, NEUTRAL};

fn linear(rgb: [u8; 3]) -> [f32; 3] {
    rgb.map(|v| f32::from(v) / 255.0)
}

/// One light by itself, as drawn.
fn of<L: Light>(light: [f32; 3], profile: &Profile) -> L {
    let mut row = Row::new(1, profile);
    row.settle(&[light], 1.0, profile, Rounding::Drawn);
    row.values()[0]
}

#[test]
fn order_and_top_reach_every_byte_colour() {
    let profile = Profile {
        order: [1, 0, 2],
        top: 254,
        ..Profile::LINEAR
    };
    let light = linear([10, 255, 30]);
    assert_eq!(of::<Rgb8>(light, &profile).bytes(), [254, 10, 30]);
    assert_eq!(of::<Rgbx8>(light, &profile).bytes(), [254, 10, 30]);
}

#[test]
fn a_white_led_takes_what_the_three_share() {
    let profile = Profile {
        white_led: Some(NEUTRAL),
        ..Profile::LINEAR
    };
    let light = of::<Rgbx8>(linear([200, 100, 50]), &profile);
    assert_eq!(light.bytes(), [150, 50, 0, 50]);
}

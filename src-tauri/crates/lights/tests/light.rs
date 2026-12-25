use lights::light::{Curve, Hsbk, Light, Profile, Rgb8, Rgbx8, Row};
use lights::rounding::{Rounding, HOLD, NEUTRAL, SHARES};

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

/// Such a light turns each of the four values into light by itself, and there they add up.
#[test]
fn white_is_taken_out_of_the_light_and_not_out_of_the_values() {
    let profile = Profile {
        white_led: Some(NEUTRAL),
        order: [1, 0, 2],
        ..Profile::SRGB
    };
    let light = of::<Rgbx8>([1.0, 0.6, 0.3], &profile);
    assert_eq!(light.bytes(), [149, 218, 0, 149]);
    assert_eq!(of::<Rgbx8>([1.0; 3], &profile).bytes(), [0, 0, 0, 255]);
}

/// On such a light a measured colour gets the same white as a drawn one.
#[test]
fn a_measured_colour_gives_the_same_white() {
    for tone in [NEUTRAL, [1.0, 0.477, 0.154]] {
        let profile = Profile {
            white_led: Some(tone),
            ..Profile::SRGB
        };
        let mut row: Row<Rgbx8> = Row::new(1, &profile);
        let light = [1.0, 0.6, 0.3];
        row.settle(&[light], 1.0, &profile, Rounding::Alone);
        let drawn: Rgbx8 = of(light, &profile);
        assert_eq!(row.values(), [drawn], "{tone:?}");
    }
}

#[test]
fn light_outside_the_range_is_cut() {
    for curve in [Curve::Linear, Curve::Srgb] {
        let profile = Profile {
            curve,
            ..Profile::LINEAR
        };
        let light = of::<Rgb8>([-1.0, 2.0, f32::INFINITY], &profile);
        assert_eq!(light.bytes(), [0, 255, 255]);
    }
}

#[test]
fn the_srgb_curve_is_the_standard_one() {
    let half = of::<Rgb8>([0.5, 0.002, 0.215_861], &Profile::SRGB);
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
        assert_eq!(of::<Hsbk>(linear(rgb), &Profile::LINEAR).values(), hsbk);
    }
}

/// What eight lights in a row show of a light of this many steps, one picture after the other.
fn shown(
    row: &mut Row<Rgb8>,
    steps: [f32; 3],
    profile: &Profile,
    rounding: Rounding,
) -> [[u8; 3]; 8] {
    let light = steps.map(|v| v / 255.0);
    row.settle(&[light; 8], 1.0, profile, rounding);
    std::array::from_fn(|i| row.values()[i].bytes())
}

fn eight(profile: &Profile) -> Row<Rgb8> {
    Row::new(8, profile)
}

/// Each brand's bytes are shared among neighbours as a strip's are, whatever its curve.
#[test]
fn eight_neighbours_mix_the_light_between_two_values() {
    for eighths in 0..=80 {
        let wanted = eighths as f32 / 8.0;
        let bytes = shown(
            &mut eight(&Profile::LINEAR),
            [wanted; 3],
            &Profile::LINEAR,
            Rounding::Shared,
        );
        let mixed: f32 = bytes.iter().map(|rgb| f32::from(rgb[0])).sum::<f32>() / 8.0;
        assert_eq!(mixed, wanted);
    }
    // 0.21 of the light is value 126.4 on the curve.
    let bytes = shown(
        &mut eight(&Profile::SRGB),
        [53.55; 3],
        &Profile::SRGB,
        Rounding::Shared,
    );
    let up = bytes.iter().filter(|rgb| **rgb == [127; 3]).count();
    let down = bytes.iter().filter(|rgb| **rgb == [126; 3]).count();
    assert_eq!((up, down), (3, 5), "{bytes:?}");
}

#[test]
fn noise_flips_no_byte_and_a_step_past_it_does() {
    let edge = 5.0 - SHARES[0];
    let mut row = eight(&Profile::LINEAR);
    let mut show = |steps: f32| shown(&mut row, [steps; 3], &Profile::LINEAR, Rounding::Shared);
    let first = show(edge + 0.001);
    assert_eq!(first[0], [5; 3]);
    for off in [HOLD - 0.01, 0.01 - HOLD] {
        assert_eq!(show(edge + off), first);
    }
    assert_eq!(show(edge - HOLD - 0.01)[0], [4; 3]);
}

/// 1 mA an LED that is dark and 60 more at full white, out of 2.5 A. Each LED in turn is a little brighter and
/// then falls back to where its byte is only just held, until all of them hold one.
#[test]
fn a_header_has_room_for_what_is_held() {
    for leds in 1..=1024_u16 {
        let Some(supply) = Profile::header_supply(leds) else {
            continue;
        };
        for rounding in [Rounding::Alone, Rounding::Shared] {
            let share = |led: usize| match rounding {
                Rounding::Shared => SHARES[led % 8],
                _ => 0.5,
            };
            let count = usize::from(leds);
            let mean = (0..count).map(share).sum::<f32>() / f32::from(leds);
            let mut row: Row<Rgb8> = Row::new(count, &Profile::LINEAR);
            const TURNS: usize = 8;
            for turn in 0..=TURNS {
                let brighter = |led: usize| led % TURNS == turn;
                let up = (0..count).filter(|led| brighter(*led)).count() as f32;
                // As bright as the limit lets the whole picture be.
                let most = supply * 255.0 - 0.001 - 0.06 * up / f32::from(leds);
                let light: Vec<_> = (0..count)
                    .map(|led| most + mean - share(led) + if brighter(led) { 0.06 } else { 0.0 })
                    .map(|steps| [steps / 255.0; 3])
                    .collect();
                let total = light.iter().flatten().sum::<f32>();
                assert!(total / (3.0 * f32::from(leds)) <= supply, "{leds} LEDs");
                row.settle(&light, 1.0, &Profile::LINEAR, rounding);
                let bytes = row.values().iter().flat_map(|led| led.bytes());
                let milliamps = bytes.map(f64::from).sum::<f64>() * 20.0 / 255.0 + f64::from(leds);
                assert!(
                    milliamps <= 2500.0,
                    "{leds} LEDs, {rounding:?}: {milliamps} mA"
                );
            }
        }
    }
}

/// Black comes at once, and nothing of the picture before is held in it.
#[test]
fn a_row_goes_dark_whatever_it_held() {
    let mut row = eight(&Profile::LINEAR);
    for rounding in [Rounding::Shared, Rounding::Alone, Rounding::Drawn] {
        shown(&mut row, [255.0; 3], &Profile::LINEAR, Rounding::Shared);
        assert_eq!(
            shown(&mut row, [0.0; 3], &Profile::LINEAR, rounding),
            [[0; 3]; 8]
        );
    }
}

/// A dark grey is lit in all three or in none, on a light with no neighbour too.
#[test]
fn a_dark_colour_is_one_decision() {
    for rounding in [Rounding::Shared, Rounding::Alone] {
        let bytes = shown(
            &mut eight(&Profile::LINEAR),
            [0.84, 1.05, 0.84],
            &Profile::LINEAR,
            rounding,
        );
        for [r, g, b] in bytes {
            assert!(r == g && g == b, "{bytes:?}");
        }
    }
    let drawn = shown(
        &mut eight(&Profile::LINEAR),
        [0.4, 1.05, 0.4],
        &Profile::LINEAR,
        Rounding::Drawn,
    );
    assert_eq!(drawn, [[0, 1, 0]; 8], "a drawn one is what it is");
}

/// A warm white LED shows its own white by itself, and what the four make is the light asked for.
#[test]
fn a_toned_white_led_takes_its_own_colour() {
    let warm = [1.0, 0.477, 0.154];
    for curve in [Curve::Linear, Curve::Srgb] {
        let profile = Profile {
            curve,
            white_led: Some(warm),
            ..Profile::LINEAR
        };
        let white = |light| of::<Rgbx8>(light, &profile);
        assert_eq!(white(warm).bytes(), [0, 0, 0, 255], "{curve:?}");
        let [r, g, b, w] = white([1.0; 3]).bytes()[..] else {
            panic!("four bytes");
        };
        assert!(r == 0 && w == 255 && b > g && g > 100, "{r} {g} {b} {w}");
    }
}

//! A small picture of a display in HDR as the codes the rest of the app reads.
//! docs/architecture/picture-quality.md, "A display in HDR reads as the same desktop
//! without it".

use std::sync::LazyLock;

use super::card::Rows;

/// Four half floats.
pub(super) const WIDE_PIXEL: usize = 8;

/// Up to this share of white the codes are those of the same desktop without HDR.
const AS_IT_IS: f32 = 0.75;

const LEVELS: usize = 1 << 16;

/// The sRGB code of each level of light, fine enough for the steepest part of the curve.
static CODE_OF: LazyLock<[u8; LEVELS]> = LazyLock::new(|| {
    std::array::from_fn(|level| {
        let light = level as f32 / (LEVELS - 1) as f32;
        let code = if light <= 0.003_130_8 {
            light * 12.92
        } else {
            1.055 * light.powf(1.0 / 2.4) - 0.055
        };
        (code * 255.0).round() as u8
    })
});

/// The light of a half float. A colour outside sRGB has a channel below zero, which no light can
/// give, and a program can leave infinity or no number at all in the picture.
fn light_of(half: u16) -> f32 {
    const INFINITY: u16 = 0x7c00;
    /// Half floats and single ones count their exponents from 15 and from 127.
    const REBIASED: f32 = f32::from_bits((127 + 112) << 23);
    let finite = match half {
        0..INFINITY => half,
        INFINITY => INFINITY - 1,
        _ => 0,
    };
    f32::from_bits(u32::from(finite) << 13) * REBIASED
}

/// What is left of `light`, which is measured in ordinary whites: all of it up to `AS_IT_IS`, and what
/// is brighter ever less, so that white itself and a highlight ten times as bright both fit.
fn kept(light: f32) -> f32 {
    let room = 1.0 - AS_IT_IS;
    if light <= AS_IT_IS {
        light
    } else {
        AS_IT_IS + room * (1.0 - ((AS_IT_IS - light) / room).exp())
    }
}

/// `whites` is how many ordinary whites one unit of the picture is. All three channels are taken down
/// by the brightest one's share, so a highlight keeps its hue.
fn codes_of([r, g, b, _]: [u16; 4], whites: f32, code_of: &[u8; LEVELS]) -> [u8; 3] {
    let light = [r, g, b].map(|half| light_of(half) * whites);
    // `f32::max` minds what is no number, which nothing here is any more, and costs a third of this.
    let brighter = |one: f32, other: f32| if one > other { one } else { other };
    let brightest = brighter(brighter(light[0], light[1]), light[2]);
    let share = if brightest <= AS_IT_IS {
        1.0
    } else {
        kept(brightest) / brightest
    };
    light.map(|channel| {
        let level = (channel * share * (LEVELS - 1) as f32 + 0.5) as u16;
        code_of[usize::from(level)]
    })
}

/// `white` is the light of an ordinary white, in the picture's own unit.
pub(super) fn tone(rows: &Rows, width: u32, height: u32, white: f32, pixels: &mut Vec<[u8; 3]>) {
    let code_of = &*CODE_OF;
    pixels.clear();
    for row in 0..height as usize {
        let row = &rows.bytes[row * rows.pitch..][..width as usize * WIDE_PIXEL];
        pixels.extend(row.as_chunks::<WIDE_PIXEL>().0.iter().map(|pixel| {
            let half = |at: usize| u16::from_le_bytes([pixel[at], pixel[at + 1]]);
            codes_of([half(0), half(2), half(4), half(6)], 1.0 / white, code_of)
        }));
    }
}

/// `light` as a half float, rounded like a graphics card does.
#[cfg(test)]
pub(super) fn half_of(light: f32) -> u16 {
    let sign = if light.is_sign_negative() { 0x8000 } else { 0 };
    let size = light.abs();
    if size == 0.0 {
        return sign;
    }
    let exponent = (size.log2().floor() as i32).clamp(-14, 15);
    let steps = (size / 2f32.powi(exponent) * 1024.0).round() as u16;
    // A subnormal has fewer than 1024 steps, and lacks the one its exponent would add.
    sign + (((exponent + 14) as u16) << 10) + steps
}

#[cfg(test)]
mod tests {
    use super::*;

    /// How Windows shows an sRGB code on a display in HDR whose white is `white`.
    fn shown(code: u8, white: f32) -> u16 {
        let code = f32::from(code) / 255.0;
        let light = if code <= 0.04045 {
            code / 12.92
        } else {
            ((code + 0.055) / 1.055).powf(2.4)
        };
        half_of(light * white)
    }

    fn codes_of(pixel: [u16; 4], white: f32) -> [u8; 3] {
        super::codes_of(pixel, 1.0 / white, &CODE_OF)
    }

    /// 80 nits, the slider's usual 200 and its end at 480.
    const WHITES: [f32; 3] = [1.0, 2.5, 6.0];

    #[test]
    fn half_floats_are_read_as_they_are_written() {
        for (half, light) in [
            (0x0000, 0.0),
            (0x0001, 5.960_464_5e-8),
            (0x03ff, 6.097_555e-5),
            (0x0400, 6.103_515_6e-5),
            (0x3800, 0.5),
            (0x3c00, 1.0),
            (0x4100, 2.5),
            (0x7bff, 65504.0),
        ] {
            assert_eq!(light_of(half), light, "{half:#06x}");
            assert_eq!(half_of(light), half, "{light}");
        }
        assert_eq!(half_of(-0.5), 0xb800);
    }

    /// The point of it all: what is not brighter than paper reads as it does without HDR.
    #[test]
    fn up_to_three_quarters_of_white_a_code_comes_back_as_it_was() {
        for white in WHITES {
            for code in 0..=224 {
                let half = shown(code, white);
                for [r, g, b] in [
                    codes_of([half; 4], white),
                    codes_of([half, half, shown(224, white), 0], white),
                ] {
                    assert!(
                        r.abs_diff(code) <= 1 && g == r && (b == r || b >= 223),
                        "{code} at {white}: {r} {g} {b}"
                    );
                }
            }
        }
    }

    #[test]
    fn brighter_than_that_it_grows_ever_slower_and_never_falls_back() {
        for (whites, light) in [
            (0.5, 0.5),
            (0.75, 0.75),
            (1.0, 0.908),
            (1.5, 0.988),
            (2.0, 0.998),
            (5.0, 1.0),
        ] {
            assert!((kept(whites) - light).abs() < 0.001, "{whites}");
        }
        for white in WHITES {
            let codes: Vec<u8> = (0..0x7c00)
                .map(|half| codes_of([half; 4], white)[0])
                .collect();
            assert!(codes.is_sorted(), "{white}");
            assert_eq!((codes[0], codes[0x7bff]), (0, 255), "{white}");
        }
    }

    /// A channel at a time would turn a bright orange yellow.
    #[test]
    fn a_highlight_keeps_its_hue() {
        let [r, g, b] = codes_of([4.0, 1.0, 0.4, 1.0].map(half_of), 1.0);
        let light = |code: u8| ((f32::from(code) / 255.0 + 0.055) / 1.055).powf(2.4);
        assert!(r >= 253, "{r}");
        assert!((light(g) / light(r) - 0.25).abs() < 0.01, "{g} of {r}");
        assert!((light(b) / light(r) - 0.1).abs() < 0.01, "{b} of {r}");
    }

    #[test]
    fn what_is_no_light_reads_as_none() {
        let paper = half_of(0.5);
        let code = codes_of([paper; 4], 1.0)[0];
        // Below zero, no number, and the least there is.
        for dark in [0x8000, 0xb800, 0xfbff, 0xfc00, 0x7e00, 0xfe00, 0x0001] {
            assert_eq!(codes_of([dark, paper, dark, 0], 1.0), [0, code, 0]);
        }
        assert_eq!(codes_of([0x7c00, 0, 0, 0], 2.5), [255, 0, 0]);
    }
}

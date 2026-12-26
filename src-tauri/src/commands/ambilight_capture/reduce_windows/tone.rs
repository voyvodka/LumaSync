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

//! Oklab: the space colours are judged, eased and saturated in, because a distance in it is about as
//! large as it looks and lightness is one axis of it. Light is mixed as light.
//!
//! Björn Ottosson, 2020, <https://bottosson.github.io/posts/oklab/>.

/// One colour: lightness from 0 to 1, then green to red and blue to yellow, both 0 for a grey.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Oklab(pub(crate) [f32; 3]);

impl Oklab {
    pub(crate) fn of_light(light: [f32; 3]) -> Self {
        Self(oklab_of_light(&light.map(|v| [v])).map(|[v]| v))
    }

    #[cfg(test)]
    pub(crate) fn light(self) -> [f32; 3] {
        light_of_oklab(&self.0.map(|v| [v]), 1.0).map(|[v]| v)
    }
}

/// Colours side by side, one array a channel: the loops over `N` below are what the compiler turns
/// into vector instructions.
pub(crate) type Lanes<const N: usize> = [[f32; N]; 3];

/// How many colours the loops over a strip take at once.
const LANES: usize = 8;

/// `light` in Oklab, for as many as there are.
pub(crate) fn oklab_of_lights(light: &[[f32; 3]], out: &mut Vec<Oklab>) {
    out.clear();
    let (whole, rest) = light.as_chunks::<LANES>();
    for light in whole {
        let lanes = std::array::from_fn(|c| std::array::from_fn(|i| light[i][c]));
        let oklab: Lanes<LANES> = oklab_of_light(&lanes);
        out.extend((0..LANES).map(|i| Oklab([oklab[0][i], oklab[1][i], oklab[2][i]])));
    }
    out.extend(rest.iter().map(|&light| Oklab::of_light(light)));
}

/// Three weighted sums of three, for every lane.
#[inline(always)]
fn mix<const N: usize>(weights: [[f32; 3]; 3], of: &Lanes<N>) -> Lanes<N> {
    weights.map(|w| std::array::from_fn(|i| w[0] * of[0][i] + w[1] * of[1][i] + w[2] * of[2][i]))
}

const TO_CONES: [[f32; 3]; 3] = [
    [0.412_221_46, 0.536_332_55, 0.051_445_995],
    [0.211_903_5, 0.680_699_5, 0.107_396_96],
    [0.088_302_46, 0.281_718_85, 0.629_978_7],
];
const FROM_CONES: [[f32; 3]; 3] = [
    [4.076_741_7, -3.307_711_6, 0.230_969_94],
    [-1.268_438, 2.609_757_4, -0.341_319_4],
    [-0.004_196_086_3, -0.703_418_6, 1.707_614_7],
];
const FROM_ROOTS: [[f32; 3]; 3] = [
    [0.210_454_26, 0.793_617_8, -0.004_072_047],
    [1.977_998_5, -2.428_592_2, 0.450_593_7],
    [0.025_904_037, 0.782_771_77, -0.808_675_77],
];
/// The way back, but for lightness, which each root holds whole.
const AWAY_FROM_GREY: [[f32; 2]; 3] = [
    [0.396_337_78, 0.215_803_76],
    [-0.105_561_346, -0.063_854_17],
    [-0.089_484_18, -1.291_485_5],
];

/// A cube root to a few parts in ten million: a guess from the bits, then two rounds of Halley's
/// method. The library's is a call per value.
#[inline(always)]
fn cube_root(x: f32) -> f32 {
    let mut y = f32::from_bits(x.to_bits() / 3 + 0x2a51_37a0);
    for _ in 0..2 {
        let cube = y * y * y;
        y *= (cube + 2.0 * x) / (2.0 * cube + x + f32::MIN_POSITIVE);
    }
    if x > 0.0 {
        y
    } else {
        0.0
    }
}

#[inline(always)]
pub(crate) fn oklab_of_light<const N: usize>(light: &Lanes<N>) -> Lanes<N> {
    let roots = mix(TO_CONES, light).map(|lane| lane.map(cube_root));
    mix(FROM_ROOTS, &roots)
}

/// The light of `oklab` with its chroma times `chroma`, at the lightness and hue it has. A colour
/// that would leave what three LEDs can show goes as far as it can and no further: a clamp of each
/// channel alone would change its hue and its lightness.
#[inline(always)]
pub(crate) fn light_of_oklab<const N: usize>(oklab: &Lanes<N>, chroma: f32) -> Lanes<N> {
    let [lightness, a, b] = oklab;
    // A grey's three roots are its lightness, so scaling chroma is moving each away from it.
    let away: Lanes<N> = AWAY_FROM_GREY.map(|w| std::array::from_fn(|i| w[0] * a[i] + w[1] * b[i]));
    let at = |reach: &[f32; N]| {
        let cubed = away.map(|away| {
            std::array::from_fn(|i| {
                let root = lightness[i] + reach[i] * away[i];
                root * root * root
            })
        });
        mix(FROM_CONES, &cubed)
    };
    let mut reach = [chroma; N];
    let mut out = at(&reach);
    let outside = |v: f32| (v - 1.0).max(0.0) + v.min(0.0);
    let any_outside = |out: &Lanes<N>| {
        let mut furthest = [0.0f32; N];
        for channel in out {
            for i in 0..N {
                let off = outside(channel[i]).abs();
                furthest[i] = if off > furthest[i] { off } else { furthest[i] };
            }
        }
        furthest.iter().any(|&off| off > 1e-4)
    };
    if chroma > 1.0 && any_outside(&out) {
        // Back to the edge of what can be shown: along the straight line to the colour as it was,
        // then one step of Newton's method, each channel being a cubic in the factor. What is left is
        // far less than a byte can say. Divisions first and choices after, without a branch for each
        // light, or the compiler takes them one by one.
        let plain = at(&[1.0; N]);
        let mut cut = [0.0f32; N];
        for (is, was) in out.iter().zip(&plain) {
            for i in 0..N {
                let over = outside(is[i]);
                let share = over / (is[i] - was[i]);
                let share = if over != 0.0 { share } else { 0.0 };
                cut[i] = if share > cut[i] { share } else { cut[i] };
            }
        }
        for i in 0..N {
            reach[i] = chroma - cut[i] * (chroma - 1.0);
        }
        out = at(&reach);
        let slopes: Lanes<N> = away.map(|away| {
            std::array::from_fn(|i| {
                let root = lightness[i] + reach[i] * away[i];
                3.0 * root * root * away[i]
            })
        });
        let slopes = mix(FROM_CONES, &slopes);
        let mut back = [0.0f32; N];
        for (is, slope) in out.iter().zip(&slopes) {
            for i in 0..N {
                let over = outside(is[i]);
                let step = over / slope[i];
                let step = if over * slope[i] > 0.0 { step } else { 0.0 };
                back[i] = if step > back[i] { step } else { back[i] };
            }
        }
        for i in 0..N {
            let to = reach[i] - back[i];
            reach[i] = if to > 1.0 { to } else { 1.0 };
        }
        out = at(&reach);
    }
    out.map(|channel| channel.map(|v| v.clamp(0.0, 1.0)))
}

#[cfg(test)]
mod tests {
    use super::super::light_of_codes;
    use super::*;

    /// There and back is the byte it was, for every code beside others: a picture painted for the
    /// lights goes this way too, and arrives as painted.
    #[test]
    fn a_colour_comes_back_to_its_byte() {
        let step = |c: usize, by: usize| ((c * by) % 256) as f32;
        let codes: Vec<[f32; 3]> = (0..256usize)
            .flat_map(|c| {
                let v = c as f32;
                (0..64).map(move |n| match n % 4 {
                    0 => [v; 3],
                    1 => [v, step(n + 1, 37), step(n + 3, 91)],
                    2 => [step(n + 5, 53), v, 255.0],
                    _ => [step(n, 29), 0.0, v],
                })
            })
            .collect();
        let light: Vec<[f32; 3]> = codes.iter().map(|&codes| light_of_codes(codes)).collect();
        let mut oklab = Vec::new();
        oklab_of_lights(&light, &mut oklab);
        let byte = |v: f32| (v * 255.0).round() as u8;
        for ((codes, light), oklab) in codes.iter().zip(&light).zip(&oklab) {
            assert_eq!(oklab.light().map(byte), light.map(byte), "{codes:?}");
        }
    }

    #[test]
    fn a_grey_has_no_chroma_and_black_and_white_are_its_ends() {
        for (light, lightness) in [(0.0, 0.0), (0.125, 0.5), (1.0, 1.0)] {
            let Oklab([l, a, b]) = Oklab::of_light([light; 3]);
            assert!((l - lightness).abs() < 1e-6 && a.abs() < 1e-6 && b.abs() < 1e-6);
        }
    }

    #[test]
    fn a_strip_is_worked_out_as_each_light_alone() {
        let light: Vec<[f32; 3]> = (0..19)
            .map(|i| [i as f32 / 19.0, 0.3, 1.0 - i as f32 / 19.0])
            .collect();
        let mut together = vec![Oklab::default(); 3];
        oklab_of_lights(&light, &mut together);
        let alone: Vec<Oklab> = light.iter().map(|&light| Oklab::of_light(light)).collect();
        assert_eq!(together, alone);
    }
}

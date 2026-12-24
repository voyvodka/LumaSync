//! The colour pipeline every output shares: the correction settings, the
//! saturation, per-channel gamma and Kelvin stages, and `EncoderPlan`, which
//! derives them once and applies them to light in floating point.

use std::sync::{Arc, LazyLock};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use super::wire::LedColorOrder;

// ---------------------------------------------------------------------------
// ColorCorrectionConfig — per-channel colour correction parameters
// ---------------------------------------------------------------------------

/// Per-channel colour correction parameters applied in the LED encoder hot path.
///
/// Defaults (gamma 2.2, 6500 K, saturation 1.0) reproduce the original
/// `encode_led_packet` output byte-for-byte.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ColorCorrectionConfig {
    /// Gamma exponent for the red channel (typical range 1.0–3.0).
    pub gamma_r: f32,
    /// Gamma exponent for the green channel (typical range 1.0–3.0).
    pub gamma_g: f32,
    /// Gamma exponent for the blue channel (typical range 1.0–3.0).
    pub gamma_b: f32,
    /// White-point colour temperature in Kelvin (typical range 2700–9000).
    /// 6500 K is the sRGB/D65 standard and produces an identity multiplier.
    pub kelvin: u16,
    /// Saturation multiplier (0.0 = greyscale, 1.0 = original, >1.0 = boost).
    pub saturation: f32,
    /// White point across the Kelvin line: −1 green, 1 magenta. No output applies it yet.
    #[serde(default, deserialize_with = "lenient_tint")]
    pub tint: f32,
    /// Light fades to off below this share of the signal, in percent. No output applies it yet.
    #[serde(default = "default_dark", deserialize_with = "lenient_dark")]
    pub dark_threshold: f32,
}

impl Default for ColorCorrectionConfig {
    fn default() -> Self {
        Self {
            gamma_r: 2.2,
            gamma_g: 2.2,
            gamma_b: 2.2,
            kelvin: 6500,
            saturation: 1.0,
            tint: 0.0,
            dark_threshold: DEFAULT_DARK_THRESHOLD,
        }
    }
}

/// `DEFAULT_DARK_THRESHOLD` in `src/shared/contracts/device.ts`, in percent of the signal: what a
/// file that never chose one reads as. 0 turns nothing off.
pub(crate) const DEFAULT_DARK_THRESHOLD: f32 = 0.0;

fn default_dark() -> f32 {
    DEFAULT_DARK_THRESHOLD
}

/// A value that is not a number is the default: refusing it would throw away the whole
/// correction, gamma and all.
fn number_or<'de, D: Deserializer<'de>>(deserializer: D, default: f32) -> Result<f32, D::Error> {
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value
        .as_ref()
        .and_then(Value::as_f64)
        .map_or(default, |n| n as f32))
}

fn lenient_tint<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f32, D::Error> {
    number_or(deserializer, 0.0)
}

fn lenient_dark<'de, D: Deserializer<'de>>(deserializer: D) -> Result<f32, D::Error> {
    number_or(deserializer, DEFAULT_DARK_THRESHOLD)
}

// ---------------------------------------------------------------------------
// Codes and light
// ---------------------------------------------------------------------------

/// Steps the table takes between two whole codes; a whole code is read, never estimated.
const STEPS_PER_CODE: usize = 4;

/// What light a code makes on a 2.2 screen, 0 to 1. One entry past the last code, for the estimate
/// that starts there.
static CODE_LIGHT: LazyLock<[f32; 255 * STEPS_PER_CODE + 2]> = LazyLock::new(|| {
    std::array::from_fn(|i| {
        (i as f32 / (255 * STEPS_PER_CODE) as f32)
            .min(1.0)
            .powf(2.2)
    })
});

/// The light of a code between 0 and 255, whole or not, as the picture means it.
#[inline]
pub(crate) fn light_of_code(code: f32) -> f32 {
    read_between(&CODE_LIGHT, code.clamp(0.0, 255.0) * STEPS_PER_CODE as f32)
}

pub(crate) fn light_of_codes(codes: [f32; 3]) -> [f32; 3] {
    codes.map(light_of_code)
}

/// `at` between two entries of `table`, which has one past the last it is asked for.
#[inline(always)]
fn read_between<const N: usize>(table: &[f32; N], at: f32) -> f32 {
    let below = at as i32;
    let i = (below as usize).min(N - 2);
    table[i] + (at - below as f32) * (table[i + 1] - table[i])
}

// ---------------------------------------------------------------------------
// Per-channel gamma
// ---------------------------------------------------------------------------

const CURVE_STEPS: usize = 1024;

/// What a strip with another gamma than the picture's 2.2 has to be given for a light, `v^(g/2.2)`.
/// Read by the root of the light: by the light itself an exponent under one leaves the dark end too
/// steep for any table.
type GammaCurve = [f32; CURVE_STEPS + 2];

fn gamma_curve(gamma: f32) -> GammaCurve {
    std::array::from_fn(|i| (i as f32 / CURVE_STEPS as f32).min(1.0).powf(gamma / 1.1))
}

fn gamma_curves(corrections: &ColorCorrectionConfig) -> [GammaCurve; 3] {
    #[cfg(test)]
    GAMMA_LUT_BUILDS.with(|n| n.set(n.get() + 1));
    [
        gamma_curve(corrections.gamma_r),
        gamma_curve(corrections.gamma_g),
        gamma_curve(corrections.gamma_b),
    ]
}

// Per-thread so the plan-is-built-once tests are not disturbed by other tests
// building curves concurrently.
#[cfg(test)]
thread_local! {
    static GAMMA_LUT_BUILDS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

#[cfg(test)]
pub(crate) fn gamma_lut_builds_on_this_thread() -> usize {
    GAMMA_LUT_BUILDS.with(|n| n.get())
}

// ---------------------------------------------------------------------------
// Kelvin white-balance
// ---------------------------------------------------------------------------

/// Convert a colour temperature in Kelvin to per-channel RGB multipliers.
///
/// Uses the Tanner Helland curve-fit approximation, clamped to [0.0, 1.0] and
/// normalized so the maximum multiplier of each channel is 1.0.
///
/// 6500 K returns `[1.0, 1.0, 1.0]` (identity fast-path) so the default
/// configuration adds zero cost to the hot path.
///
/// The returned array is `[r_mul, g_mul, b_mul]`.
// The Tanner Helland constants deliberately exceed f32 representable precision;
// the extra digits document the original source values and do not affect the
// compiled output.
#[allow(clippy::excessive_precision)]
pub fn kelvin_to_rgb_multipliers(kelvin: u16) -> [f32; 3] {
    if kelvin == 6500 {
        return [1.0_f32, 1.0_f32, 1.0_f32];
    }

    let temp = kelvin as f32 / 100.0_f32;

    let r = if temp <= 66.0 {
        1.0_f32
    } else {
        let v = 329.698_727_446_f32 * (temp - 60.0_f32).powf(-0.133_204_759_2_f32);
        (v / 255.0_f32).clamp(0.0_f32, 1.0_f32)
    };

    let g = if temp <= 66.0 {
        let v = 99.470_802_586_f32 * temp.ln() - 161.119_568_166_f32;
        (v / 255.0_f32).clamp(0.0_f32, 1.0_f32)
    } else {
        let v = 288.122_169_528_f32 * (temp - 60.0_f32).powf(-0.075_514_849_2_f32);
        (v / 255.0_f32).clamp(0.0_f32, 1.0_f32)
    };

    let b = if temp >= 66.0 {
        1.0_f32
    } else if temp <= 19.0 {
        0.0_f32
    } else {
        let v = 138.517_731_223_f32 * (temp - 10.0_f32).ln() - 305.044_792_730_f32;
        (v / 255.0_f32).clamp(0.0_f32, 1.0_f32)
    };

    [r, g, b]
}

// ---------------------------------------------------------------------------
// Saturation
// ---------------------------------------------------------------------------

/// Colours side by side, one array a channel: the loops over `N` below are what the compiler turns
/// into vector instructions, which is what makes room for three cube roots a light on every output
/// step.
pub(crate) type Lanes<const N: usize> = [[f32; N]; 3];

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

/// A cube root to a few parts in ten million: a guess from the bits, then two rounds of Halley's
/// method. The library's is a call per value.
#[inline(always)]
fn cube_root(x: f32) -> f32 {
    let mut y = f32::from_bits(x.to_bits() / 3 + 0x2a51_37a0);
    for _ in 0..2 {
        let cube = y * y * y;
        y *= (cube + 2.0 * x) / (2.0 * cube + x + f32::MIN_POSITIVE);
    }
    y
}

/// `light` with its Oklab chroma times `factor`, at the lightness and hue it has. A colour that would
/// leave what three LEDs can show goes as far as it can and no further: a clamp of each channel alone
/// would change its hue and its lightness.
///
/// Oklab: Björn Ottosson, 2020, <https://bottosson.github.io/posts/oklab/>.
#[inline(always)]
fn saturate<const N: usize>(light: &Lanes<N>, factor: f32) -> Lanes<N> {
    let cones = mix(TO_CONES, light).map(|lane| lane.map(cube_root));
    // Lightness is one mix of the three and grey is all three equal to it, so scaling chroma is
    // moving each away from it: the other two axes never have to be worked out.
    let lightness: [f32; N] = std::array::from_fn(|i| {
        0.210_454_26 * cones[0][i] + 0.793_617_8 * cones[1][i] - 0.004_072_047 * cones[2][i]
    });
    let away = cones.map(|cone| std::array::from_fn::<f32, N, _>(|i| cone[i] - lightness[i]));
    let mut reach = [factor; N];
    let at = |reach: &[f32; N]| {
        let cubed = away.map(|away| {
            std::array::from_fn(|i| {
                let c = lightness[i] + reach[i] * away[i];
                c * c * c
            })
        });
        mix(FROM_CONES, &cubed)
    };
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
    if factor > 1.0 && any_outside(&out) {
        // Back to the edge of what can be shown: along the straight line to the colour as it was,
        // then one step of Newton's method, each channel being a cubic in the factor. What is left is
        // far less than a byte can say. Divisions first and choices after, without a branch for each
        // light, or the compiler takes them one by one.
        let mut cut = [0.0f32; N];
        for (is, was) in out.iter().zip(light) {
            for i in 0..N {
                let over = outside(is[i]);
                let share = over / (is[i] - was[i]);
                let share = if over != 0.0 { share } else { 0.0 };
                cut[i] = if share > cut[i] { share } else { cut[i] };
            }
        }
        for i in 0..N {
            reach[i] = factor - cut[i] * (factor - 1.0);
        }
        out = at(&reach);
        let slopes: Lanes<N> = away.map(|away| {
            std::array::from_fn(|i| {
                let c = lightness[i] + reach[i] * away[i];
                3.0 * c * c * away[i]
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

/// `saturate` for one colour.
#[cfg(test)]
pub(crate) fn saturate_light(light: [f32; 3], factor: f32) -> [f32; 3] {
    saturate(&light.map(|v| [v]), factor).map(|[v]| v)
}

/// `saturate` for a colour in codes, rounded. No output rounds this early any more.
#[allow(dead_code)]
pub fn apply_saturation_to_pixel(rgb: [u8; 3], saturation: f32) -> [u8; 3] {
    saturate(&rgb.map(|v| [light_of_code(f32::from(v))]), saturation)
        .map(|[v]| (v.powf(1.0 / 2.2) * 255.0).round() as u8)
}

// Keeps the façade's re-export of it from warning; both go with that line.
#[allow(unused_imports)]
use super::apply_saturation_to_pixel as _;

/// Host-side brightness, for the outputs whose wire has no brightness field:
/// Adalight, WLED, and the twin overlay's copy of the strip. On light, so
/// nothing of a dark scene is rounded away before it is dimmed.
#[inline(always)]
pub fn scale_brightness(light: [f32; 3], brightness: f32) -> [f32; 3] {
    light.map(|v| v * brightness)
}

// ---------------------------------------------------------------------------
// Encoder plan — colour corrections derived once, applied per light
// ---------------------------------------------------------------------------

/// Every colour correction an output applies, derived from a `ColorCorrectionConfig` once: the
/// strips' output stages, the Hue channels and the twin overlay all go through one. See
/// docs/architecture/picture-quality.md, "One colour pipeline".
///
/// Build it when the corrections change — sink or worker construction, or once per Solid write —
/// never per frame: a gamma other than 2.2 costs three thousand `powf`s. A new stage is one more field
/// here and one more line in `light`, and no output can skip it.
#[derive(Clone)]
pub struct EncoderPlan {
    /// `None` at 2.2 on all three, where the light itself is what the strip has to be given.
    curves: Option<Arc<[GammaCurve; 3]>>,
    /// Per channel; `None` at 6500 K, the identity.
    white: Option<[f32; 3]>,
    saturation: f32,
    /// Unlike the fields above, retunable on a running sink: it costs nothing
    /// to change, so it is patched in place rather than rebuilding the plan.
    color_order: LedColorOrder,
}

impl EncoderPlan {
    pub fn new(corrections: &ColorCorrectionConfig) -> Self {
        let gamma = [
            corrections.gamma_r,
            corrections.gamma_g,
            corrections.gamma_b,
        ];
        // Multipliers on the signal, so its gamma applies to them as it does to the signal.
        let white = (corrections.kelvin != 6500).then(|| {
            let [r, g, b] = kelvin_to_rgb_multipliers(corrections.kelvin);
            [r.powf(gamma[0]), g.powf(gamma[1]), b.powf(gamma[2])]
        });
        Self {
            curves: (gamma != [2.2; 3]).then(|| Arc::new(gamma_curves(corrections))),
            white,
            saturation: corrections.saturation,
            color_order: LedColorOrder::Rgb,
        }
    }

    pub fn with_color_order(mut self, order: LedColorOrder) -> Self {
        self.color_order = order;
        self
    }

    /// Patches only the order; the curves and the other stages are untouched.
    pub fn set_color_order(&mut self, order: LedColorOrder) {
        self.color_order = order;
    }

    pub(super) fn color_order(&self) -> LedColorOrder {
        self.color_order
    }

    /// The corrections of `corrected` from here on, in the wire order this one has.
    pub fn follow(&mut self, corrected: &EncoderPlan) {
        *self = corrected.clone().with_color_order(self.color_order);
    }

    /// What the output has to be given to show `light`, 0 to 1 in the steps of its wire: saturation,
    /// the mode's and the output's as one factor, then gamma, then white point.
    pub(crate) fn light(&self, light: [f32; 3], saturation: f32) -> [f32; 3] {
        self.lanes(light.map(|v| [v]), saturation).map(|[v]| v)
    }

    /// `light` for several at once.
    #[inline(always)]
    pub(crate) fn lanes<const N: usize>(&self, light: Lanes<N>, saturation: f32) -> Lanes<N> {
        let factor = self.saturation * saturation;
        let mut out = if (factor - 1.0).abs() < f32::EPSILON {
            light
        } else {
            saturate(&light, factor)
        };
        if let Some(curves) = &self.curves {
            for (channel, curve) in out.iter_mut().zip(curves.iter()) {
                let at = channel.map(|v| v.clamp(0.0, 1.0).sqrt() * CURVE_STEPS as f32);
                *channel = at.map(|at| read_between(curve, at));
            }
        }
        if let Some(white) = &self.white {
            for (channel, white) in out.iter_mut().zip(white) {
                *channel = channel.map(|v| v * white);
            }
        }
        out
    }

    /// `light` for a colour given in codes, 0 to 255: a Solid colour, or one of a picture.
    pub fn correct_precise(&self, codes: [f32; 3]) -> [f32; 3] {
        self.light(light_of_codes(codes), 1.0)
    }

    /// `correct_precise` to the nearest byte.
    pub fn correct(&self, pixel: [u8; 3]) -> [u8; 3] {
        self.correct_precise(pixel.map(f32::from))
            .map(|v| (v * 255.0).round() as u8)
    }

    #[cfg(test)]
    pub(super) fn curves_ptr(&self) -> Option<*const [GammaCurve; 3]> {
        self.curves.as_ref().map(Arc::as_ptr)
    }
}

impl Default for EncoderPlan {
    fn default() -> Self {
        Self::new(&ColorCorrectionConfig::default())
    }
}

/// One colour through a plan built for the call. For one-off colours; anything per frame keeps an
/// `EncoderPlan` instead, or it pays for the plan on every call.
pub fn apply_color_correction_rgb(
    rgb: (u8, u8, u8),
    corrections: &ColorCorrectionConfig,
) -> (u8, u8, u8) {
    let [r, g, b] = EncoderPlan::new(corrections).correct([rgb.0, rgb.1, rgb.2]);
    (r, g, b)
}

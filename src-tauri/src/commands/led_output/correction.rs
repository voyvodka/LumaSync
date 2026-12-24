//! The colour pipeline every output shares: the correction settings, the
//! saturation, per-channel gamma and Kelvin stages, and `EncoderPlan`, which
//! derives them once and applies them to light in floating point.

use std::sync::{Arc, LazyLock};

use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;

use super::wire::{LedColorOrder, LedWhiteTone};
use oklab::{light_of_oklab, Lanes, Oklab};

pub(crate) mod oklab;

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
    /// White point across the Kelvin line: −1 green, 1 magenta.
    #[serde(default, deserialize_with = "lenient_tint")]
    pub tint: f32,
    /// Light fades to off below this share of the signal, in percent. 0 turns nothing off.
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
pub(crate) const DEFAULT_DARK_THRESHOLD: f32 = 4.0;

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

static BYTE_LIGHT: LazyLock<[f32; 256]> =
    LazyLock::new(|| std::array::from_fn(|code| (code as f32 / 255.0).powf(2.2)));

/// `light_of_code` for the bytes of a picture, as the table itself: a loop over pixels takes it once.
pub(crate) fn light_of_bytes() -> &'static [f32; 256] {
    &BYTE_LIGHT
}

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

/// `light` with its Oklab chroma times `factor`.
pub(crate) fn saturate_light(light: [f32; 3], factor: f32) -> [f32; 3] {
    light_of_oklab(&Oklab::of_light(light).0.map(|v| [v]), factor).map(|[v]| v)
}

/// `saturate_light` for a colour in codes, rounded. No output rounds this early any more.
#[allow(dead_code)]
pub fn apply_saturation_to_pixel(rgb: [u8; 3], saturation: f32) -> [u8; 3] {
    saturate_light(light_of_codes(rgb.map(f32::from)), saturation)
        .map(|v| (v.powf(1.0 / 2.2) * 255.0).round() as u8)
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
// Dark areas
// ---------------------------------------------------------------------------

/// Fades out what lies about `dark` and turns off what is under half of it, at the hue it has.
/// Measured by the brightest channel: by its luminance a pure blue would go at three times the level.
#[inline(always)]
fn fade_dark<const N: usize>(light: Lanes<N>, dark: f32) -> Lanes<N> {
    let kept: [f32; N] = std::array::from_fn(|i| {
        let brightest = light[0][i].max(light[1][i]).max(light[2][i]);
        let t = (brightest / dark - 0.5).clamp(0.0, 1.0);
        t * t * (3.0 - 2.0 * t)
    });
    light.map(|channel| std::array::from_fn(|i| channel[i] * kept[i]))
}

// ---------------------------------------------------------------------------
// White LED
// ---------------------------------------------------------------------------

/// What a white LED makes at full, its brightest channel at 1: the light of the temperature strips of
/// that name are sold at, 3000 K and 8000 K, as nobody has measured one yet. Neutral is what red, green
/// and blue make together, which is what every white LED was taken for.
fn white_led_light(tone: LedWhiteTone) -> Option<[f32; 3]> {
    match tone {
        LedWhiteTone::Neutral => None,
        LedWhiteTone::Warm => Some([1.0, 0.477, 0.154]),
        LedWhiteTone::Cool => Some([0.766, 0.802, 1.0]),
    }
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
    /// Per channel, white point and tint in one; `None` at 6500 K and no tint, the identity.
    white: Option<[f32; 3]>,
    saturation: f32,
    /// The light of the dark threshold; `None` at 0.
    dark: Option<f32>,
    /// What it is given was drawn, not measured: a dark colour in it is meant.
    drawn: bool,
    /// The light of its white LED at full, for an output that has one; `None` where that is what red,
    /// green and blue make together.
    white_led: Option<[f32; 3]>,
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
        let neutral = corrections.kelvin == 6500 && corrections.tint == 0.0;
        let white = (!neutral).then(|| {
            // Multipliers on the signal, so its gamma applies to them as it does to the signal. The
            // tint is on the light, and is the same at every gamma.
            let [r, g, b] = kelvin_to_rgb_multipliers(corrections.kelvin);
            let green = (-corrections.tint / 2.0).exp2();
            let white = [r.powf(gamma[0]), g.powf(gamma[1]) * green, b.powf(gamma[2])];
            let largest = white.into_iter().fold(0.0, f32::max);
            white.map(|v| v / largest)
        });
        Self {
            curves: (gamma != [2.2; 3]).then(|| Arc::new(gamma_curves(corrections))),
            white,
            saturation: corrections.saturation,
            dark: (corrections.dark_threshold > 0.0)
                .then(|| (corrections.dark_threshold / 100.0).powf(2.2)),
            drawn: false,
            white_led: None,
            color_order: LedColorOrder::Rgb,
        }
    }

    pub fn with_color_order(mut self, order: LedColorOrder) -> Self {
        self.color_order = order;
        self
    }

    /// The plan of an output that shows what was drawn for it — an effect, a test: its dark areas stay.
    pub(crate) fn for_drawn(mut self, drawn: bool) -> Self {
        self.drawn = drawn;
        self
    }

    /// The plan of an output whose white LED has this colour.
    pub(crate) fn with_white_tone(mut self, tone: LedWhiteTone) -> Self {
        self.white_led = white_led_light(tone);
        self
    }

    pub(super) fn white_led(&self) -> Option<[f32; 3]> {
        self.white_led
    }

    /// Patches only the order; the curves and the other stages are untouched.
    pub fn set_color_order(&mut self, order: LedColorOrder) {
        self.color_order = order;
    }

    pub(super) fn color_order(&self) -> LedColorOrder {
        self.color_order
    }

    /// The corrections of `corrected` from here on, for the same output: its wire order, its white
    /// LED, and what kind of picture it shows stay.
    pub fn follow(&mut self, corrected: &EncoderPlan) {
        *self = Self {
            color_order: self.color_order,
            white_led: self.white_led,
            drawn: self.drawn,
            ..corrected.clone()
        };
    }

    /// What the output has to be given to show `colour`, 0 to 1 in the steps of its wire: saturation,
    /// the mode's and the output's as one factor, then the dark areas, gamma, and the white point.
    pub(crate) fn light(&self, colour: Oklab, saturation: f32) -> [f32; 3] {
        self.lanes(&colour.0.map(|v| [v]), saturation).map(|[v]| v)
    }

    /// `light` for several at once.
    #[inline(always)]
    pub(crate) fn lanes<const N: usize>(&self, colour: &Lanes<N>, saturation: f32) -> Lanes<N> {
        let light = light_of_oklab(colour, self.saturation * saturation);
        match self.dark {
            Some(dark) if !self.drawn => self.after_saturation(fade_dark(light, dark)),
            _ => self.after_saturation(light),
        }
    }

    #[inline(always)]
    fn after_saturation<const N: usize>(&self, mut light: Lanes<N>) -> Lanes<N> {
        if let Some(curves) = &self.curves {
            for (channel, curve) in light.iter_mut().zip(curves.iter()) {
                let at = channel.map(|v| v.clamp(0.0, 1.0).sqrt() * CURVE_STEPS as f32);
                *channel = at.map(|at| read_between(curve, at));
            }
        }
        if let Some(white) = &self.white {
            for (channel, white) in light.iter_mut().zip(white) {
                *channel = channel.map(|v| v * white);
            }
        }
        light
    }

    /// `light` for a colour given in codes, 0 to 255, and meant as it is: a Solid colour, a drawn
    /// frame. No dark area of it is turned off.
    pub fn correct_precise(&self, codes: [f32; 3]) -> [f32; 3] {
        let light = light_of_codes(codes);
        let light = if self.saturation == 1.0 {
            light
        } else {
            saturate_light(light, self.saturation)
        };
        self.after_saturation(light.map(|v| [v])).map(|[v]| v)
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

//! From light to the wire values a driver gets. The only place that makes them.
use crate::rounding::{take_white, Lanes, Rounded, Rounding, HOLD, LANES};

/// How the device turns a value into light.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Curve {
    Linear,
    Srgb,
    /// A power of 2.8, as ESPHome has it.
    Gamma28,
}

impl Curve {
    fn encode(self, light: f32) -> f32 {
        let light = light.clamp(0.0, 1.0);
        match self {
            Self::Linear => light,
            Self::Srgb if light <= 0.003_130_8 => light * 12.92,
            Self::Gamma28 => light.powf(1.0 / 2.8),
            Self::Srgb => 1.055 * light.powf(1.0 / 2.4) - 0.055,
        }
    }
}

/// What this device does with a value.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Profile {
    pub curve: Curve,
    /// Brightness travels beside the colours, as in LumaSync v1's header, and is left out of them.
    pub level_apart: bool,
    /// One white LED per pixel, and the light it makes at full, its brightest channel at 1: as much of
    /// that as a colour holds goes to it. [`Rgbx8`] only.
    pub white_led: Option<[f32; 3]>,
    /// Which channel goes first on the wire. [`Rgb8`] and [`Rgbx8`].
    pub order: [usize; 3],
    /// The highest byte the wire can carry. [`Rgb8`] and [`Rgbx8`].
    pub top: u8,
    /// The most light the whole picture may hold, as the mean of its channels from 0 to 1: what the
    /// light's power supply can carry. A brighter picture is dimmed as a whole.
    pub supply: Option<f32>,
}

impl Profile {
    pub const LINEAR: Self = Self {
        curve: Curve::Linear,
        level_apart: false,
        white_led: None,
        order: [0, 1, 2],
        top: 255,
        supply: None,
    };
    pub const SRGB: Self = Self {
        curve: Curve::Srgb,
        ..Self::LINEAR
    };

    /// [`Self::supply`] for a strip that lives on a header of a board: 2.5 A, for LEDs that take 1 mA
    /// when they are dark and 60 mA more when they are white. `None`: all of them can be white.
    pub fn header_supply(leds: u16) -> Option<f32> {
        let leds = f32::from(leds);
        let most = (2500.0 - leds) / (60.0 * leds);
        // A long strip has a handful of steps left, and rounded up they would be too many: half a step
        // over eight neighbours, and what a byte is held past its own.
        let rounded_up = (0.5 + HOLD) / 255.0;
        (most < 1.0).then_some((most - rounded_up).max(0.0))
    }
}

mod sealed {
    pub trait Sealed {}
    impl Sealed for super::Rgb8 {}
    impl Sealed for super::Rgbx8 {}
    impl Sealed for super::Hsbk {}
}

/// A wire colour. Sealed: a driver picks one. It cannot build one from raw light, so no colour is
/// corrected twice.
pub trait Light: Copy + Send + PartialEq + std::fmt::Debug + sealed::Sealed + 'static {
    /// [`Row::settle`].
    fn settle(
        row: &mut Row<Self>,
        light: &[[f32; 3]],
        dim: f32,
        profile: &Profile,
        rounding: Rounding,
    ) -> bool;
}

/// The colours of one light as they go on its wire, and what the next picture needs of them.
pub struct Row<L> {
    values: Vec<L>,
    rounded: Rounded,
}

impl<L: Light> Row<L> {
    /// Dark.
    pub fn new(zones: usize, profile: &Profile) -> Self {
        let mut row = Self {
            values: Vec::with_capacity(zones),
            rounded: Rounded::default(),
        };
        row.settle(&vec![[0.0; 3]; zones], 1.0, profile, Rounding::Drawn);
        row
    }

    pub fn values(&self) -> &[L] {
        &self.values
    }

    /// Takes over `light`, 0 to 1 and times `dim`. `false`: the wire's values stay as they were.
    pub fn settle(
        &mut self,
        light: &[[f32; 3]],
        dim: f32,
        profile: &Profile,
        rounding: Rounding,
    ) -> bool {
        L::settle(self, light, dim, profile, rounding)
    }

    fn put(values: &mut Vec<L>, new: impl ExactSizeIterator<Item = L>) -> bool {
        if values.len() != new.len() {
            values.clear();
            values.extend(new);
            return true;
        }
        let mut changed = false;
        for (value, new) in values.iter_mut().zip(new) {
            changed |= *value != new;
            *value = new;
        }
        changed
    }
}

/// Red, green, blue and white bytes of `light`, in that order.
fn round<'a>(
    rounded: &'a mut Rounded,
    light: &[[f32; 3]],
    dim: f32,
    profile: &Profile,
    rounding: Rounding,
) -> &'a [[u8; 4]] {
    let white = profile.white_led;
    let dimmed = |rgb: &[f32; 3]| rgb.map(|v| (v * dim).clamp(0.0, 1.0));
    // The light corrects each of the four by itself, so white is taken out before the curve.
    let encoded = |v: f32| profile.curve.encode(v) * 255.0;
    match (rounding, profile.curve) {
        (Rounding::Drawn, Curve::Linear) => rounded.draw(light.iter().map(dimmed), white),
        (Rounding::Drawn, _) => rounded.put(light.iter().map(|rgb| {
            let light = dimmed(rgb);
            let ([r, g, b], w) = white.map_or((light, 0.0), |tone| take_white(light, tone));
            [r, g, b, w].map(|v| encoded(v).round() as u8)
        })),
        (_, Curve::Linear) => {
            // In one factor and in this order, as the app's own strips are rounded.
            let scale = dim * 255.0;
            let steps = |light: &[_]| lanes(light, |v| (v * scale).clamp(0.0, 255.0));
            rounded.settle(light, rounding, white, steps, |_| {});
        }
        _ => {
            let dimmed = |light: &[_]| lanes(light, |v| (v * dim).clamp(0.0, 1.0));
            rounded.settle(light, rounding, white, dimmed, |four| {
                *four = four.map(|channel| channel.map(encoded));
            });
        }
    }
    rounded.bytes()
}

/// Up to eight lights, each channel by itself and through `each`.
#[inline(always)]
fn lanes(light: &[[f32; 3]], each: impl Fn(f32) -> f32) -> Lanes<3> {
    let mut lanes = [[0.0; LANES]; 3];
    for (i, rgb) in light.iter().enumerate() {
        for c in 0..3 {
            lanes[c][i] = each(rgb[c]);
        }
    }
    lanes
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb8([u8; 3]);

impl Rgb8 {
    pub fn bytes(self) -> [u8; 3] {
        self.0
    }
}

/// Three bytes in the wire's order.
fn ordered(rgbw: &[u8; 4], profile: &Profile) -> [u8; 3] {
    profile.order.map(|channel| rgbw[channel].min(profile.top))
}

impl Light for Rgb8 {
    fn settle(
        row: &mut Row<Self>,
        light: &[[f32; 3]],
        dim: f32,
        profile: &Profile,
        rounding: Rounding,
    ) -> bool {
        // It has no fourth byte for a white LED.
        let profile = Profile {
            white_led: None,
            ..*profile
        };
        let bytes = round(&mut row.rounded, light, dim, &profile, rounding);
        let values = bytes.iter().map(|rgbw| Self(ordered(rgbw, &profile)));
        Row::put(&mut row.values, values)
    }
}

/// Three bytes, or four with a white LED: one type, because the strip decides while the app runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgbx8 {
    rgbw: [u8; 4],
    white: bool,
}

impl Rgbx8 {
    pub(crate) fn dark(white: bool) -> Self {
        Self {
            rgbw: [0; 4],
            white,
        }
    }

    pub fn bytes(&self) -> &[u8] {
        &self.rgbw[..if self.white { 4 } else { 3 }]
    }
}

impl Light for Rgbx8 {
    fn settle(
        row: &mut Row<Self>,
        light: &[[f32; 3]],
        dim: f32,
        profile: &Profile,
        rounding: Rounding,
    ) -> bool {
        let white = profile.white_led.is_some();
        let bytes = round(&mut row.rounded, light, dim, profile, rounding);
        let values = bytes.iter().map(|rgbw| {
            let [r, g, b] = ordered(rgbw, profile);
            let rgbw = [r, g, b, rgbw[3].min(profile.top)];
            Self { rgbw, white }
        });
        Row::put(&mut row.values, values)
    }
}

/// Hue, saturation, brightness and kelvin, 16 bits each, as LIFX takes them: fine enough that nothing
/// has to be shared or held.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hsbk([u16; 4]);

impl Hsbk {
    pub fn values(self) -> [u16; 4] {
        self.0
    }

    fn of(linear: [f32; 3], profile: &Profile) -> Self {
        let [r, g, b] = linear.map(|v| profile.curve.encode(v));
        let most = r.max(g).max(b);
        let span = most - r.min(g).min(b);
        let sixth = if span <= 0.0 {
            0.0
        } else if most == r {
            ((g - b) / span).rem_euclid(6.0)
        } else if most == g {
            (b - r) / span + 2.0
        } else {
            (r - g) / span + 4.0
        };
        let whole = |v: f32| (v * 65_535.0).round() as u16;
        let hue = (sixth / 6.0 * 65_536.0).round() as u32 % 65_536;
        let saturation = if most > 0.0 { whole(span / most) } else { 0 };
        Self([hue as u16, saturation, whole(most), 6500])
    }
}

impl Light for Hsbk {
    fn settle(
        row: &mut Row<Self>,
        light: &[[f32; 3]],
        dim: f32,
        profile: &Profile,
        _: Rounding,
    ) -> bool {
        let values = light
            .iter()
            .map(|rgb| Self::of(rgb.map(|v| v * dim), profile));
        Row::put(&mut row.values, values)
    }
}

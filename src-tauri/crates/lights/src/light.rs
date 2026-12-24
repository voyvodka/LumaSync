//! From light to the wire values a driver gets. The only place that makes them.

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
    /// One white LED per pixel: what red, green and blue share goes to it. [`Rgbx8`] only.
    pub white_led: bool,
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
        white_led: false,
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
        // A long strip has a handful of steps left, and rounded up they would be too many.
        let half_a_step = 0.5 / 255.0;
        (most < 1.0).then_some((most - half_a_step).max(0.0))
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
    fn of(linear: [f32; 3], profile: &Profile) -> Self;
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rgb8([u8; 3]);

impl Rgb8 {
    pub fn bytes(self) -> [u8; 3] {
        self.0
    }
}

impl Light for Rgb8 {
    fn of(linear: [f32; 3], profile: &Profile) -> Self {
        let rgb = linear.map(|v| (profile.curve.encode(v) * 255.0).round() as u8);
        Self(profile.order.map(|channel| rgb[channel].min(profile.top)))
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
    fn of(linear: [f32; 3], profile: &Profile) -> Self {
        let white = profile.white_led;
        // The light corrects each of the four by itself, so white is taken out before the curve. Without
        // a curve it is taken out of the bytes: rounded once, they add up exactly.
        let linear = linear.map(|v| v.clamp(0.0, 1.0));
        let shared = if white && profile.curve != Curve::Linear {
            linear.into_iter().fold(1.0, f32::min)
        } else {
            0.0
        };
        let [r, g, b] = Rgb8::of(linear.map(|v| v - shared), profile).bytes();
        let rgbw = match profile.curve {
            Curve::Linear if white => {
                let w = r.min(g).min(b);
                [r - w, g - w, b - w, w]
            }
            _ => [r, g, b, Rgb8::of([shared; 3], profile).bytes()[0]],
        };
        Self { rgbw, white }
    }
}

/// Hue, saturation, brightness and kelvin, 16 bits each, as LIFX takes them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Hsbk([u16; 4]);

impl Hsbk {
    pub fn values(self) -> [u16; 4] {
        self.0
    }
}

impl Light for Hsbk {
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

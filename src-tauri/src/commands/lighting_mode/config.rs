//! The mode request itself: what `set_lighting_mode` accepts and answers, and
//! the normalisation every request goes through before the transition reads it.

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::painting::Painted;
use super::snapshot::OutputTarget;
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::led_calibration::LedCalibrationConfig;
use crate::commands::led_laps::lit_leds;
use crate::commands::led_output::{
    kelvin_to_rgb_multipliers, ColorCorrectionConfig, FirmwareProfile, LedChipType, LedColorOrder,
    LedWhiteTone, StripWire,
};
use crate::commands::status::CommandStatus;
use crate::commands::wled_sink::WledSinkConfig;
use crate::models::room_map::RoomSampling;
use crate::models::strip_tape::{StripRun, StripTape};

/// A kind this build does not know reads as `Off` (`lenient_enum!` below), so
/// a mode saved by a newer build starts the lights off instead of failing the
/// whole `lightingMode` read.
#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum LightingModeKind {
    #[default]
    Off,
    Ambilight,
    Solid,
    /// A procedural animation, run by the Ambilight worker from a synthetic
    /// frame source instead of screen capture.
    Effect,
}

/// Reads a tag, falling back to the default for any other string.
/// `#[serde(other)]` would do it only on the last variant.
macro_rules! lenient_enum {
    ($ty:ty { $($tag:literal => $variant:expr),+ $(,)? }) => {
        impl $ty {
            /// The tags this build reads; `Serialize` must spell every variant the same way,
            /// which `effect_tests.rs` checks variant by variant.
            #[allow(dead_code)]
            pub(crate) const TAGS: &'static [(&'static str, $ty)] = &[$(($tag, $variant)),+];

            /// How it is spelled on the wire.
            #[allow(dead_code)]
            pub(crate) fn tag(self) -> &'static str {
                match self {
                    $(value if value == $variant => $tag,)+
                    _ => "",
                }
            }

            pub(crate) fn from_tag(tag: &str) -> Option<Self> {
                match tag {
                    $($tag => Some($variant),)+
                    _ => None,
                }
            }
        }

        impl<'de> Deserialize<'de> for $ty {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let tag = String::deserialize(deserializer)?;
                Ok(<$ty>::from_tag(&tag).unwrap_or_default())
            }
        }
    };
}

lenient_enum!(LightingModeKind {
    "off" => LightingModeKind::Off,
    "ambilight" => LightingModeKind::Ambilight,
    "solid" => LightingModeKind::Solid,
    "effect" => LightingModeKind::Effect,
});

/// `EFFECT_IDS` in `src/shared/contracts/effects.ts`; each one's parameters and
/// default palette are in `effectCatalogue.json`. An id this build does not
/// know reads as `Wave`.
#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
pub enum EffectId {
    #[default]
    Wave,
    Cycle,
    Breathe,
    Candle,
    Fireplace,
    Drift,
    Gradient,
    Ocean,
    Aurora,
    Twinkle,
    Comet,
    Scanner,
    Chase,
    Plasma,
    Sunrise,
    NaturalLight,
}

lenient_enum!(EffectId {
    "wave" => EffectId::Wave,
    "cycle" => EffectId::Cycle,
    "breathe" => EffectId::Breathe,
    "candle" => EffectId::Candle,
    "fireplace" => EffectId::Fireplace,
    "drift" => EffectId::Drift,
    "gradient" => EffectId::Gradient,
    "ocean" => EffectId::Ocean,
    "aurora" => EffectId::Aurora,
    "twinkle" => EffectId::Twinkle,
    "comet" => EffectId::Comet,
    "scanner" => EffectId::Scanner,
    "chase" => EffectId::Chase,
    "plasma" => EffectId::Plasma,
    "sunrise" => EffectId::Sunrise,
    "naturalLight" => EffectId::NaturalLight,
});

/// `PALETTE_IDS` in `effects.ts`. `Custom` plays the payload's own `colors`.
#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
pub enum PaletteId {
    #[default]
    Rainbow,
    Sunset,
    Ocean,
    Forest,
    Lava,
    Aurora,
    Pastel,
    Warm,
    Ice,
    Party,
    Fire,
    Custom,
}

lenient_enum!(PaletteId {
    "rainbow" => PaletteId::Rainbow,
    "sunset" => PaletteId::Sunset,
    "ocean" => PaletteId::Ocean,
    "forest" => PaletteId::Forest,
    "lava" => PaletteId::Lava,
    "aurora" => PaletteId::Aurora,
    "pastel" => PaletteId::Pastel,
    "warm" => PaletteId::Warm,
    "ice" => PaletteId::Ice,
    "party" => PaletteId::Party,
    "fire" => PaletteId::Fire,
    "custom" => PaletteId::Custom,
});

/// `EFFECT_DIRECTIONS` in `effects.ts`: where a field effect travels, in room terms.
#[derive(Clone, Copy, Default, Serialize, PartialEq, Eq, Hash, Debug)]
#[serde(rename_all = "camelCase")]
pub enum EffectDirection {
    #[default]
    LeftToRight,
    RightToLeft,
    BottomToTop,
    TopToBottom,
    Outward,
    Around,
}

lenient_enum!(EffectDirection {
    "leftToRight" => EffectDirection::LeftToRight,
    "rightToLeft" => EffectDirection::RightToLeft,
    "bottomToTop" => EffectDirection::BottomToTop,
    "topToBottom" => EffectDirection::TopToBottom,
    "outward" => EffectDirection::Outward,
    "around" => EffectDirection::Around,
});

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Debug)]
pub struct EffectColor {
    pub r: u8,
    pub g: u8,
    pub b: u8,
}

/// `EffectPayload` in `src/shared/contracts/mode.ts`. Read through
/// `EffectPayloadWire`, so every field fails soft on its own — a value out of
/// range is clamped, an unknown tag is dropped — and a v1 payload reads as what
/// it became. The retune path deserialises the same way, so it is normalised too.
#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase", from = "EffectPayloadWire")]
pub struct EffectPayload {
    pub id: EffectId,
    /// 0..1, mapped per effect onto a period on a log scale: a breath and a
    /// wave lap do not share a sensible range in hertz.
    pub speed: f32,
    pub brightness: f32,
    /// Absent ⇒ the effect's default palette.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub palette: Option<PaletteId>,
    /// 1..3 colours for `PaletteId::Custom`; kept while a built-in plays.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub colors: Option<Vec<EffectColor>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub direction: Option<EffectDirection>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub intensity: Option<f32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub duration_minutes: Option<u16>,
    /// When a sunrise began, in Unix milliseconds: stamped by `normalize_effect`
    /// and saved with the mode, so a relaunch carries the sunrise on instead of
    /// starting it again. Every other effect carries none.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub started_at_ms: Option<u64>,
}

/// `DEFAULT_EFFECT` in `src/shared/contracts/mode.ts`.
pub(crate) const DEFAULT_EFFECT: EffectPayload = EffectPayload {
    id: EffectId::Wave,
    speed: 0.5,
    brightness: 1.0,
    palette: None,
    colors: None,
    direction: None,
    size: None,
    intensity: None,
    duration_minutes: None,
    started_at_ms: None,
};

pub(crate) const EFFECT_MAX_COLORS: usize = 3;
pub(crate) const EFFECT_DURATION_MINUTES: (u16, u16) = (1, 120);

/// v1's breath colour, and what a v1 breath without one had.
const V1_BREATHE_COLOR: EffectColor = EffectColor {
    r: 255,
    g: 176,
    b: 32,
};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct EffectPayloadWire {
    #[serde(default)]
    id: Option<Value>,
    #[serde(default)]
    speed: Option<Value>,
    #[serde(default)]
    brightness: Option<Value>,
    #[serde(default)]
    palette: Option<Value>,
    #[serde(default)]
    colors: Option<Value>,
    /// v1's single breath colour.
    #[serde(default)]
    color: Option<Value>,
    #[serde(default)]
    direction: Option<Value>,
    #[serde(default)]
    size: Option<Value>,
    #[serde(default)]
    intensity: Option<Value>,
    #[serde(default)]
    duration_minutes: Option<Value>,
    #[serde(default)]
    started_at_ms: Option<Value>,
}

fn wire_unit(value: Option<&Value>) -> Option<f32> {
    let n = value?.as_f64()? as f32;
    n.is_finite().then(|| n.clamp(0.0, 1.0))
}

pub(super) fn wire_channel(value: Option<&Value>) -> u8 {
    value
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map_or(255, |n| n.clamp(0.0, 255.0).floor() as u8)
}

fn wire_color(value: &Value) -> Option<EffectColor> {
    let object = value.as_object()?;
    Some(EffectColor {
        r: wire_channel(object.get("r")),
        g: wire_channel(object.get("g")),
        b: wire_channel(object.get("b")),
    })
}

fn wire_tag(value: Option<&Value>) -> Option<&str> {
    value.and_then(Value::as_str)
}

impl From<EffectPayloadWire> for EffectPayload {
    fn from(wire: EffectPayloadWire) -> Self {
        let tag = wire_tag(wire.id.as_ref());
        let (id, v1_palette) = match tag {
            Some("rainbow") => (EffectId::Wave, Some(PaletteId::Rainbow)),
            Some("breathe") => (EffectId::Breathe, Some(PaletteId::Custom)),
            Some(tag) => (EffectId::from_tag(tag).unwrap_or_default(), None),
            None => (EffectId::default(), None),
        };
        let v1_palette = match tag {
            Some("cycle") => Some(PaletteId::Rainbow),
            _ => v1_palette,
        };
        let mut colors: Option<Vec<EffectColor>> = wire
            .colors
            .as_ref()
            .and_then(Value::as_array)
            .map(|items| {
                items
                    .iter()
                    .filter_map(wire_color)
                    .take(EFFECT_MAX_COLORS)
                    .collect::<Vec<_>>()
            })
            .filter(|colors| !colors.is_empty());
        if tag == Some("breathe") && colors.is_none() {
            colors = Some(vec![wire
                .color
                .as_ref()
                .and_then(wire_color)
                .unwrap_or(V1_BREATHE_COLOR)]);
        }
        let (min_minutes, max_minutes) = EFFECT_DURATION_MINUTES;
        EffectPayload {
            id,
            speed: wire_unit(wire.speed.as_ref()).unwrap_or(DEFAULT_EFFECT.speed),
            brightness: wire_unit(wire.brightness.as_ref()).unwrap_or(DEFAULT_EFFECT.brightness),
            palette: wire_tag(wire.palette.as_ref())
                .and_then(PaletteId::from_tag)
                .or(v1_palette),
            colors,
            direction: wire_tag(wire.direction.as_ref()).and_then(EffectDirection::from_tag),
            size: wire_unit(wire.size.as_ref()),
            intensity: wire_unit(wire.intensity.as_ref()),
            duration_minutes: wire
                .duration_minutes
                .as_ref()
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite())
                .map(|n| {
                    n.clamp(f64::from(min_minutes), f64::from(max_minutes))
                        .floor() as u16
                }),
            started_at_ms: wire
                .started_at_ms
                .as_ref()
                .and_then(Value::as_f64)
                .filter(|n| n.is_finite() && *n > 0.0)
                .map(|n| n as u64),
        }
    }
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct SolidPayloadWire {
    r: Option<Value>,
    g: Option<Value>,
    b: Option<Value>,
    brightness: Option<Value>,
    kelvin: Option<Value>,
    painted: Option<Value>,
}

impl From<SolidPayloadWire> for SolidColorPayload {
    fn from(wire: SolidPayloadWire) -> Self {
        Self {
            r: wire_channel(wire.r.as_ref()),
            g: wire_channel(wire.g.as_ref()),
            b: wire_channel(wire.b.as_ref()),
            brightness: wire_unit(wire.brightness.as_ref()).unwrap_or(DEFAULT_SOLID.brightness),
            kelvin: rounded_into(wire.kelvin.as_ref(), SOLID_KELVIN_RANGE),
            painted: wire.painted.as_ref().and_then(Painted::read),
        }
    }
}

/// Read field by field, as `normalizeSolidColorPayload` reads it: one that is no number is the default's.
#[derive(Clone, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase", from = "SolidPayloadWire")]
pub struct SolidColorPayload {
    pub r: u8,
    pub g: u8,
    pub b: u8,
    pub brightness: f32,
    /// Solid's White tab: present ⇒ `r/g/b` are derived from it
    /// (`SolidColorPayload::resolved`). It stacks with the colour correction's
    /// own white point, deliberately: one is a choice, the other calibration.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kelvin: Option<u16>,
    /// Lights in colours of their own over that. Absent in a request, what is stored stays (`inherit_painted`),
    /// and `{}` takes it back; the file and the snapshot name it only where something is painted.
    #[serde(skip_serializing_if = "Painted::says_nothing")]
    pub painted: Option<Painted>,
}

/// `SOLID_KELVIN_RANGE` in `src/shared/contracts/mode.ts`.
pub(crate) const SOLID_KELVIN_RANGE: (u16, u16) = (2000, 6500);

/// What is not a number is none; one out of range is clamped.
pub(super) fn rounded_into(value: Option<&Value>, (min, max): (u16, u16)) -> Option<u16> {
    value
        .and_then(Value::as_f64)
        .filter(|n| n.is_finite())
        .map(|n| n.clamp(f64::from(min), f64::from(max)).round() as u16)
}

impl SolidColorPayload {
    /// The colour a White choice shows: the temperature's own RGB at full scale. The painted whites too.
    pub(crate) fn resolved(mut self) -> Self {
        let white = |kelvin| {
            let byte = |m: f32| (m * 255.0).round().clamp(0.0, 255.0) as u8;
            kelvin_to_rgb_multipliers(kelvin).map(byte)
        };
        if let Some(kelvin) = self.kelvin {
            [self.r, self.g, self.b] = white(kelvin);
        }
        self.resolve_painted(white);
        self
    }
}

impl LightingModeConfig {
    /// The speed the strip this mode is for is sent at, by the profile this mode encodes for.
    pub(crate) fn serial_baud(&self) -> u32 {
        self.wire().baud
    }

    /// How the strip this mode is for is written, with what the mode leaves out defaulted.
    pub(crate) fn wire(&self) -> StripWire {
        let SavedHardware {
            serial_baud,
            white_tone,
            tape,
        } = self.saved_hardware;
        StripWire::of(
            self.firmware_profile.unwrap_or_default(),
            self.chip_type.unwrap_or_default(),
        )
        .with_saved(serial_baud, white_tone)
        .on_tape(tape)
    }

    /// The brightness a request chose: its own kind's payload, when it carries
    /// one. A press that names only the kind keeps the shared brightness.
    pub(crate) fn chosen_brightness(&self) -> Option<f32> {
        match self.kind {
            LightingModeKind::Solid => self.solid.as_ref().map(|solid| solid.brightness),
            LightingModeKind::Ambilight => self.ambilight.as_ref().map(|a| a.brightness),
            LightingModeKind::Effect => self.effect.as_ref().map(|effect| effect.brightness),
            LightingModeKind::Off => None,
        }
    }

    /// Every payload it carries at `brightness`.
    pub(crate) fn stamp_brightness(&mut self, brightness: f32) {
        if let Some(solid) = self.solid.as_mut() {
            solid.brightness = brightness;
        }
        if let Some(ambilight) = self.ambilight.as_mut() {
            ambilight.brightness = brightness;
        }
        if let Some(effect) = self.effect.as_mut() {
            effect.brightness = brightness;
        }
    }
}

/// `DEFAULT_SOLID_COLOR` in `src/shared/contracts/mode.ts`: what Solid shows
/// before any colour was chosen.
pub(crate) const DEFAULT_SOLID: SolidColorPayload = SolidColorPayload {
    r: 255,
    g: 255,
    b: 255,
    brightness: 1.0,
    kelvin: None,
    painted: None,
};

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct AmbilightPayloadWire {
    brightness: Option<Value>,
    black_border_detection: Option<Value>,
    smoothing_alpha: Option<Value>,
    saturation: Option<Value>,
    lighting_smoothing_preset: Option<Value>,
    hue_intensity_preset: Option<Value>,
    output_delay_ms: Option<Value>,
}

impl From<AmbilightPayloadWire> for AmbilightPayload {
    fn from(wire: AmbilightPayloadWire) -> Self {
        let number = |value: Option<Value>| {
            let number = value?.as_f64()? as f32;
            number.is_finite().then_some(number)
        };
        let preset = |value: Option<Value>| LightingSmoothingPreset::deserialize(value?).ok();
        Self {
            brightness: wire_unit(wire.brightness.as_ref()).unwrap_or(1.0),
            black_border_detection: wire
                .black_border_detection
                .and_then(|value| value.as_bool())
                .unwrap_or_default(),
            smoothing_alpha: number(wire.smoothing_alpha),
            saturation: number(wire.saturation),
            lighting_smoothing_preset: preset(wire.lighting_smoothing_preset),
            hue_intensity_preset: preset(wire.hue_intensity_preset),
            output_delay_ms: rounded_into(wire.output_delay_ms.as_ref(), OUTPUT_DELAY_RANGE_MS),
        }
    }
}

/// Tunables for `LightingModeKind::Ambilight` — brightness plus the
/// sampling/smoothing knobs applied on top of raw screen capture. Read field by field, as Solid's.
#[derive(Clone, Deserialize, Serialize, PartialEq, Debug, Default)]
#[serde(rename_all = "camelCase", from = "AmbilightPayloadWire")]
pub struct AmbilightPayload {
    pub brightness: f32,
    /// Enable automatic letterbox / pillarbox detection.
    /// When true, black borders are detected every 0.5 s and excluded from sampling.
    // Tells `verify:shell-contracts` that a request may leave it out; the wire struct reads it.
    #[serde(default)]
    pub black_border_detection: bool,
    /// EWMAalpha for per-frame color smoothing. Range [0.05, 1.0].
    /// 1.0 = instant (no smoothing); lower values = slower, smoother transitions.
    /// Defaults to 0.35 when absent.
    pub smoothing_alpha: Option<f32>,
    /// Post-sampling color saturation factor. Range [0.5, 2.0].
    /// 1.0 = identity (no change); 0.5 ≈ half-saturated; 2.0 ≈ vivid.
    /// Defaults to 1.0 when absent.
    pub saturation: Option<f32>,
    /// Unified smoothing preset (v1.4 unification). When present, governs
    /// the EWMA coefficient for both USB and Hue output sinks. Takes
    /// priority over the deprecated `smoothing_alpha` continuous slider
    /// and `hue_intensity_preset`.
    pub lighting_smoothing_preset: Option<LightingSmoothingPreset>,
    /// Deprecated — use `lighting_smoothing_preset`. Kept for backward
    /// compatibility with pre-v1.4 payloads that still carry this field.
    /// Will be removed in v1.5.
    pub hue_intensity_preset: Option<LightingSmoothingPreset>,
    /// Holds every light back, for a screen that shows the picture late, in whole milliseconds.
    /// Absent in a request, the one stored stays (`inherit_delay`): 0 turns it off.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub output_delay_ms: Option<u16>,
}

/// `OUTPUT_DELAY_RANGE_MS` in `src/shared/contracts/mode.ts`.
pub(crate) const OUTPUT_DELAY_RANGE_MS: (u16, u16) = (0, 300);

/// One payload that is no payload at all leaves the mode and the others as they are.
fn payload_or_none<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::de::DeserializeOwned,
{
    let value = Option::<Value>::deserialize(deserializer)?;
    Ok(value.and_then(|value| T::deserialize(value).ok()))
}

impl AmbilightPayload {
    /// The one that runs before any was ever set.
    pub(crate) fn full() -> Self {
        Self {
            brightness: 1.0,
            ..Self::default()
        }
    }

    /// A sender that does not name the delay does not erase it: a scene leaves it out, since a late
    /// screen is no part of a look.
    pub(crate) fn inherit_delay(&mut self, from: Option<&AmbilightPayload>) {
        self.output_delay_ms = self
            .output_delay_ms
            .or_else(|| from.and_then(|payload| payload.output_delay_ms));
    }
}

/// Full desired-state payload for `set_lighting_mode` — mode selection plus
/// every per-mode and per-output setting needed to (re)start the worker.
#[derive(Clone, Deserialize, Serialize, PartialEq, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LightingModeConfig {
    #[serde(default)]
    pub kind: LightingModeKind,
    #[serde(default, deserialize_with = "payload_or_none")]
    pub solid: Option<SolidColorPayload>,
    #[serde(default, deserialize_with = "payload_or_none")]
    pub ambilight: Option<AmbilightPayload>,
    /// Skipped when absent so a mode that never ran an effect echoes exactly as before.
    #[serde(
        default,
        deserialize_with = "payload_or_none",
        skip_serializing_if = "Option::is_none"
    )]
    pub effect: Option<EffectPayload>,
    /// The level of the scene that runs, where it has one of its own: the mode runs at it and the
    /// user's brightness is another. Stamped by `payload_for`; a request says it in `scene`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub level: Option<f32>,
    #[serde(default)]
    pub targets: Option<Vec<String>>,
    /// The display the user chose, as `DisplayInfoPayload.id`; absent while none is. It says what the
    /// mode was started for: what is captured is the capture's own target (`CaptureTarget`), which
    /// follows the displays, so another value here restarts nothing.
    #[serde(default)]
    pub display_id: Option<String>,
    /// Per-LED calibration config (v1.4 USB per-LED sampling anchor).
    /// When set, the ambilight worker uses edge-based per-LED sampling
    /// (`build_led_sequence` + `sample_frame_within_insets`).
    /// When absent, the worker falls back to single-zone sampling.
    #[serde(default)]
    pub led_calibration: Option<LedCalibrationConfig>,
    /// Per-channel color correction. Absent ⇒ `ColorCorrectionConfig::default()`
    /// (gamma 2.2 / 6500 K / sat 1.0). Applied to every output: the strip's
    /// encoder and the Hue sender alike.
    #[serde(default)]
    pub color_correction: Option<ColorCorrectionConfig>,
    /// Firmware encoding profile. Absent ⇒ `FirmwareProfile::default()` (LumaSyncV1).
    /// Changing this is a breaking wire-format change — only done via user-visible Firmware Profile
    /// setting; never switched silently.
    #[serde(default)]
    pub firmware_profile: Option<FirmwareProfile>,
    /// LED chip type. Absent ⇒ `LedChipType::default()` (WS2812B GRB).
    /// Changes bytes-per-pixel on the wire, so it also moves the serial timing
    /// budget — see `derive_base_interval_ms_for` / `frame_wire_time_ms`.
    #[serde(default)]
    pub chip_type: Option<LedChipType>,
    /// Host-side colour-order correction relative to the firmware (serial only).
    /// Absent ⇒ `Rgb`, the identity. Retuned live, not by a worker restart.
    /// Skipped when absent so the echoed mode stays byte-identical for everyone
    /// who never set it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_order: Option<LedColorOrder>,
    /// Room-aware Hue sampling input (P3). Absent ⇒ the default room, with no TV
    /// and every light where the bridge has it.
    /// Skipped without a TV anchor too, so the echoed mode stays byte-identical
    /// for a user without one.
    #[serde(default, skip_serializing_if = "without_screen")]
    pub room_geometry: Option<RoomSampling>,
    /// What the driven strip's saved hardware says and no request carries: never on the wire and never
    /// saved with the mode. Stamped by `stamp_stand_in`.
    #[serde(skip)]
    pub saved_hardware: SavedHardware,
    /// The strip that stands in for the saved primary has no layout, and none is read for it: the saved one
    /// is the primary's. Stamped by `stamp_stand_in`.
    #[serde(skip)]
    pub unplaced: bool,
    /// The id of the strip the mode is for, which is what it is painted under. Stamped by `stamp_stand_in`.
    #[serde(skip)]
    pub strip_id: Option<String>,
    /// Lights with a thread of their own take part, so naming no output is no fall-back to USB
    /// (`drives_usb`). Every apply says it anew from what is on by then (`ApplyRequest::lights_on`), and
    /// `payload_for` of a plan that names none.
    #[serde(skip)]
    pub with_lights: bool,
}

/// A saved strip's speed and white tone, as saved, and what of its tape the light is made from.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct SavedHardware {
    /// Not the speed to send at: `LightingModeConfig::serial_baud` is.
    pub serial_baud: Option<u32>,
    pub white_tone: LedWhiteTone,
    pub tape: StripTape,
}

impl LightingModeConfig {
    /// The mode is for the strips. Naming no output meant them before there were others, and still does for
    /// a mode that has no light of its own.
    pub(super) fn drives_usb(&self) -> bool {
        let targets = self.targets.as_deref().unwrap_or_default();
        targets
            .iter()
            .any(|target| target == OutputTarget::Usb.as_str())
            || (targets.is_empty() && !self.with_lights)
    }
}

fn without_screen(room: &Option<RoomSampling>) -> bool {
    room.as_ref().is_none_or(|room| room.geometry().is_none())
}

impl Default for LightingModeConfig {
    fn default() -> Self {
        Self {
            kind: LightingModeKind::Off,
            solid: None,
            ambilight: None,
            effect: None,
            level: None,
            targets: None,
            display_id: None,
            led_calibration: None,
            color_correction: None,
            firmware_profile: None,
            chip_type: None,
            color_order: None,
            room_geometry: None,
            saved_hardware: SavedHardware::default(),
            unplaced: false,
            strip_id: None,
            with_lights: false,
        }
    }
}

/// Response shape shared by `set_lighting_mode`, `stop_lighting`, and
/// `get_lighting_mode_status` — the mode now in effect plus a coded status.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LightingModeCommandResult {
    pub active: bool,
    pub mode: LightingModeConfig,
    pub status: CommandStatus,
    pub wled_advisory: Option<WledLiveFrameAdvisory>,
}

/// Non-fatal notice that the frame length and the bound WLED sink disagree.
///
/// Deliberately not a failure: a layout that is too short leaves the rest dark
/// and one that is too long is cut, so half a lit strip beats none. It exists because
/// "half my strip is dead" reads as a wiring fault, and the user goes looking
/// at solder joints long before suspecting a count mismatch.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WledLiveFrameAdvisory {
    pub code: String,
    pub message: String,
    pub frame_led_count: u16,
    pub sink_led_count: u16,
}

/// The LEDs the mode's layout lights, 1 without one: nobody has said a count then that a device could
/// contradict, and the caller leaves it out.
pub(super) fn frame_led_count_for(mode: &LightingModeConfig) -> u16 {
    mode.led_calibration
        .as_ref()
        .map(|cal| u16::try_from(lit_leds(cal, mode.wire().tape)).unwrap_or(u16::MAX))
        .unwrap_or(1)
}

/// Compare the LEDs the user has said are on the strip against the bound WLED sink. Not the frame, which
/// goes to the device's end whatever the layout is.
pub(super) fn wled_frame_advisory(
    mode: &LightingModeConfig,
    wled_sink: Option<&WledSinkConfig>,
) -> Option<WledLiveFrameAdvisory> {
    let sink = wled_sink?;
    if mode.kind == LightingModeKind::Off {
        return None;
    }
    let lit = frame_led_count_for(mode);
    let said = StripRun::of(usize::from(lit), mode.wire().tape, 0).said;
    let frame_led_count = u16::try_from(said).unwrap_or(u16::MAX);
    if lit <= 1 || frame_led_count == sink.led_count {
        return None;
    }
    Some(WledLiveFrameAdvisory {
        code: "WLED_LIVE_LED_COUNT_MISMATCH".to_string(),
        message: "The calibrated strip length does not match the LED count reported by the WLED device; part of the strip will not track."
            .to_string(),
        frame_led_count,
        sink_led_count: sink.led_count,
    })
}

fn clamp_brightness(value: Option<f32>, fallback: f32) -> f32 {
    value.unwrap_or(fallback).clamp(0.0, 1.0)
}

pub(super) fn normalize_mode_config(config: LightingModeConfig) -> LightingModeConfig {
    let targets = config.targets.clone();
    let display_id = config.display_id.clone();
    let led_calibration = config.led_calibration.clone();
    let color_correction = config.color_correction.clone();
    let firmware_profile = config.firmware_profile;
    let chip_type = config.chip_type;
    let color_order = config.color_order;
    let saved_hardware = config.saved_hardware;
    let unplaced = config.unplaced;
    let strip_id = config.strip_id.clone();
    let with_lights = config.with_lights;
    let level = config.level;
    match config.kind {
        LightingModeKind::Off => LightingModeConfig {
            targets,
            display_id,
            color_correction,
            firmware_profile,
            chip_type,
            color_order,
            saved_hardware,
            strip_id,
            ..LightingModeConfig::default()
        },
        LightingModeKind::Ambilight => {
            let incoming = config.ambilight.unwrap_or_default();
            LightingModeConfig {
                kind: LightingModeKind::Ambilight,
                solid: None,
                ambilight: Some(AmbilightPayload {
                    brightness: clamp_brightness(Some(incoming.brightness), 1.0),
                    black_border_detection: incoming.black_border_detection,
                    smoothing_alpha: incoming.smoothing_alpha,
                    saturation: incoming.saturation,
                    lighting_smoothing_preset: incoming.lighting_smoothing_preset,
                    hue_intensity_preset: incoming.hue_intensity_preset,
                    output_delay_ms: incoming.output_delay_ms,
                }),
                with_lights,
                effect: None,
                level,
                targets,
                display_id,
                led_calibration,
                color_correction,
                firmware_profile,
                chip_type,
                color_order,
                // Only the ambilight worker samples by room; Off and Solid drop it.
                room_geometry: config.room_geometry,
                saved_hardware,
                strip_id,
                unplaced,
            }
        }
        LightingModeKind::Solid => {
            let solid = config.solid.unwrap_or(DEFAULT_SOLID);
            LightingModeConfig {
                kind: LightingModeKind::Solid,
                solid: Some(
                    SolidColorPayload {
                        brightness: clamp_brightness(Some(solid.brightness), 1.0),
                        ..solid
                    }
                    .resolved(),
                ),
                with_lights,
                ambilight: None,
                effect: None,
                level,
                targets,
                display_id,
                led_calibration,
                color_correction,
                firmware_profile,
                chip_type,
                color_order,
                room_geometry: None,
                saved_hardware,
                strip_id,
                unplaced,
            }
        }
        LightingModeKind::Effect => {
            let effect = config.effect.unwrap_or(DEFAULT_EFFECT);
            LightingModeConfig {
                kind: LightingModeKind::Effect,
                solid: None,
                ambilight: None,
                effect: Some(normalize_effect(effect)),
                with_lights,
                level,
                targets,
                // An effect captures nothing: no display to follow.
                display_id: None,
                led_calibration,
                color_correction,
                firmware_profile,
                chip_type,
                color_order,
                // Drawn in screen space, so Hue samples it by room like Ambilight.
                room_geometry: config.room_geometry,
                saved_hardware,
                strip_id,
                unplaced,
            }
        }
    }
}

/// Deserialising already clamps (`EffectPayloadWire`); this holds for a payload
/// built in Rust too, which both `set_lighting_mode` and the retune path see.
pub(crate) fn normalize_effect(effect: EffectPayload) -> EffectPayload {
    let (min_minutes, max_minutes) = EFFECT_DURATION_MINUTES;
    let colors = effect.colors.map(|mut colors| {
        colors.truncate(EFFECT_MAX_COLORS);
        colors
    });
    EffectPayload {
        speed: clamp_unit(effect.speed, DEFAULT_EFFECT.speed),
        brightness: clamp_unit(effect.brightness, DEFAULT_EFFECT.brightness),
        colors: colors.filter(|colors| !colors.is_empty()),
        size: effect.size.map(|v| clamp_unit(v, 0.5)),
        intensity: effect.intensity.map(|v| clamp_unit(v, 0.5)),
        duration_minutes: effect
            .duration_minutes
            .map(|m| m.clamp(min_minutes, max_minutes)),
        started_at_ms: (effect.id == EffectId::Sunrise)
            .then(|| effect.started_at_ms.unwrap_or_else(unix_ms_now)),
        ..effect
    }
}

pub(crate) fn unix_ms_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

/// A non-finite value is the default, not a clamp to an end.
fn clamp_unit(value: f32, fallback: f32) -> f32 {
    if value.is_finite() {
        value.clamp(0.0, 1.0)
    } else {
        fallback
    }
}

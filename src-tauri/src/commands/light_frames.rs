//! The frames the app draws the lights by: a page asks for them with a `Channel` and gets raw bytes.
//! One encoding and one way to send them, with a layout of their own that says whose colours they are
//! (`room_feed`).
//!
//! A 16-byte little-endian header — seq, layout revision, LED count, lamp count, each a u32 — then
//! packed RGB for every LED and every Hue lamp. Mirrors `LIGHT_FRAME` in
//! `src/shared/contracts/roomLights.ts`.

use tauri::ipc::{Channel, InvokeResponseBody};

use super::led_output::{scale_brightness, EncoderPlan};
use super::lighting_mode::{
    hue_colours, lights_of, LightingModeConfig, LightingModeKind, PartColour,
};

const HEADER_BYTES: usize = 16;

/// One for each LED or lamp, as a page draws it.
type Colours = Vec<[u8; 3]>;

/// A light an output makes, 0 to 1, as a page draws it. What a strip or a lamp
/// is given is linear in the light it makes, while a screen's light is its value
/// to the 2.2: drawing the wire value would show every colour darker and more
/// saturated than the wall. The 2.2 is the screen's, not the strip's — the
/// user's LED gamma is in the light already. Encoded from the float: rounding to
/// a byte first leaves the dark end a handful of steps, stretched into bands.
pub fn screen_colour_of(linear: [f32; 3]) -> [u8; 3] {
    linear.map(|v| (v.clamp(0.0, 1.0).powf(1.0 / 2.2) * 255.0).round() as u8)
}

/// The frame a mode with no worker shows: Solid's colour on every LED, black
/// for Off and for a mode whose worker did not start.
pub fn static_frame(mode: &LightingModeConfig) -> [u8; 3] {
    match (&mode.kind, &mode.solid) {
        (LightingModeKind::Solid, Some(solid)) => {
            let plan = EncoderPlan::new(&mode.color_correction.clone().unwrap_or_default());
            let light = plan.correct_precise([solid.r, solid.g, solid.b].map(f32::from));
            screen_colour_of(scale_brightness(light, solid.brightness))
        }
        _ => [0, 0, 0],
    }
}

/// `static_frame` for lights in colours of their own: every LED of `strips`, each by its id and how many LEDs it
/// has, and every lamp by its `light_key`. `None` where nothing is painted.
pub(super) fn painted_frame(
    mode: &LightingModeConfig,
    strips: &[(Option<&str>, usize)],
    light_keys: &[Option<&str>],
) -> Option<(Colours, Colours)> {
    let solid = mode
        .solid
        .as_ref()
        .filter(|solid| mode.kind == LightingModeKind::Solid && solid.is_painted())?;
    let plan = EncoderPlan::new(&mode.color_correction.clone().unwrap_or_default());
    let shown = |parts: &[PartColour]| -> Colours {
        let lights = lights_of(parts, |rgb| plan.correct_precise(rgb.map(f32::from)));
        let shown = |light| screen_colour_of(scale_brightness(light, solid.brightness));
        lights.into_iter().map(shown).collect()
    };
    let of_strip = |&(id, leds): &(Option<&str>, usize)| {
        let own = id.and_then(|id| match leds {
            // One nobody laid out has a single colour here as on the wire.
            1 => solid.whole(id).map(|colour| vec![colour]),
            _ => solid.colours(id, leds),
        });
        own.unwrap_or_else(|| vec![solid.of_all(); leds])
    };
    let leds: Vec<PartColour> = strips.iter().flat_map(of_strip).collect();
    let lamps =
        hue_colours(solid, light_keys).unwrap_or_else(|| vec![solid.of_all(); light_keys.len()]);
    Some((shown(&leds), shown(&lamps)))
}

pub(super) fn encode_into(
    bytes: &mut Vec<u8>,
    seq: u32,
    revision: u32,
    leds: &[[u8; 3]],
    lamps: &[[u8; 3]],
) {
    bytes.clear();
    bytes.reserve(HEADER_BYTES + (leds.len() + lamps.len()) * 3);
    for field in [seq, revision, leds.len() as u32, lamps.len() as u32] {
        bytes.extend_from_slice(&field.to_le_bytes());
    }
    for rgb in leds.iter().chain(lamps) {
        bytes.extend_from_slice(rgb);
    }
}

/// What became of a frame.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sent {
    /// It repeats the last one.
    Repeats,
    /// With its number, counted from 1.
    Frame(u32),
    /// Nobody is at the other end any more.
    Closed,
}

/// A page's channel and what it was last sent.
pub struct FrameStream {
    channel: Channel,
    /// The last frame sent, header included but seq zeroed, for the
    /// unchanged-frame check.
    last: Vec<u8>,
    /// Where the next frame is encoded before the check, so an unchanged frame
    /// costs no allocation; it swaps with `last` when one is sent.
    scratch: Vec<u8>,
    seq: u32,
}

impl FrameStream {
    pub fn new(channel: Channel) -> Self {
        Self {
            channel,
            last: Vec::new(),
            scratch: Vec::new(),
            seq: 0,
        }
    }

    /// Sends the frame unless it repeats the last one and is not `asked_for`.
    pub fn send(
        &mut self,
        revision: u32,
        asked_for: bool,
        leds: &[[u8; 3]],
        lamps: &[[u8; 3]],
    ) -> Sent {
        encode_into(&mut self.scratch, 0, revision, leds, lamps);
        if !asked_for && self.scratch == self.last {
            return Sent::Repeats;
        }
        std::mem::swap(&mut self.scratch, &mut self.last);
        self.seq = self.seq.wrapping_add(1);
        // The channel takes the body by value: the one allocation a sent frame costs.
        let mut bytes = self.last.clone();
        bytes[..4].copy_from_slice(&self.seq.to_le_bytes());
        match self.channel.send(InvokeResponseBody::Raw(bytes)) {
            Ok(()) => Sent::Frame(self.seq),
            Err(_) => Sent::Closed,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::lighting_mode::SolidColorPayload;

    #[test]
    fn a_dark_light_keeps_its_steps() {
        // Two linear levels a byte apart at the dark end land on different
        // screen values, and full and none stay full and none.
        assert_ne!(screen_colour_of([0.001; 3]), screen_colour_of([0.003; 3]));
        assert_eq!(screen_colour_of([1.0, 0.0, 1.0]), [255, 0, 255]);
    }

    #[test]
    fn a_screen_shows_the_light_and_not_the_pwm_byte() {
        // Gamma 2.2 sends mid grey as 56; the strip makes about a fifth of full
        // light, which a screen shows at 128 again.
        let plan = EncoderPlan::default();
        assert_eq!(plan.correct([128; 3]), [56; 3]);
        for code in [0u8, 128, 255] {
            let light = plan.correct_precise([f32::from(code); 3]);
            assert_eq!(screen_colour_of(light), [code; 3]);
        }
    }

    /// Solid has no worker, so its frame comes from the mode: the colour as the
    /// strip makes it, dimmed by the mode's brightness; Off is black.
    #[test]
    fn a_still_mode_draws_its_own_colour() {
        let solid = |brightness| LightingModeConfig {
            kind: LightingModeKind::Solid,
            solid: Some(SolidColorPayload {
                r: 255,
                g: 0,
                b: 128,
                brightness,
                kelvin: None,
                painted: None,
            }),
            ..LightingModeConfig::default()
        };
        assert_eq!(static_frame(&solid(1.0)), [255, 0, 128]);
        let [r, _, _] = static_frame(&solid(0.25));
        assert!(
            r > 255 / 4 && r < 255,
            "a quarter of the light looks brighter than a quarter: {r}"
        );
        assert_eq!(static_frame(&LightingModeConfig::default()), [0; 3]);
    }
}

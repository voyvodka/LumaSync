//! What one output can show and how often it is served: all that the stages before it know of it. An
//! output of another kind declares other numbers and needs nothing else changed.

use std::time::Duration;

use super::strip_set::StripSpec;
use crate::commands::led_output::{ColorCorrectionConfig, LedWhiteTone, WirePixelLayout};

// Each output keeps its own rules in `pacing`, which the limits are read off. Every field without a
// reader says so itself, for the allow to go with the first one.
#[derive(Clone, Debug)]
pub(crate) struct OutputProfile {
    pub colour: OutputColour,
    pub limits: OutputLimits,
}

/// The steps an output shows light in.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum WireDepth {
    Linear8,
    /// Hue.
    #[allow(dead_code)]
    Linear16,
}

#[derive(Clone, Debug)]
pub(crate) struct OutputColour {
    #[allow(dead_code)]
    pub depth: WireDepth,
    /// Its lights sit side by side on a wall, so they may share a fraction of a step.
    pub neighbours: bool,
    /// Its white emitter's colour; `None` for an output without one.
    #[allow(dead_code)]
    pub white: Option<LedWhiteTone>,
    /// The lowest level it can show, 0 to 1.
    #[allow(dead_code)]
    pub floor: f32,
    pub correction: ColorCorrectionConfig,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) struct OutputLimits {
    /// Between two sends while something moves. Also the shortest smoothing that does not show its
    /// sends as steps.
    pub interval: Duration,
    /// Never closer than this, for a new frame either.
    pub min_gap: Duration,
    /// How often the last colours go out again while nothing moves.
    pub refresh: Duration,
    /// Held back this long, on top of what the user asked for.
    pub delay: Duration,
}

impl OutputProfile {
    pub(super) fn of_strip(spec: &StripSpec, total_leds: u16, limits: OutputLimits) -> Self {
        let layout = WirePixelLayout::for_output(spec.wire.profile, spec.wire.chip);
        Self {
            colour: OutputColour {
                depth: WireDepth::Linear8,
                neighbours: total_leds > 1,
                white: (layout == WirePixelLayout::Rgbw).then_some(spec.wire.white_tone),
                floor: 0.0,
                correction: spec.correction.clone(),
            },
            limits,
        }
    }
}

//! What one output can show and how often it is served: all that the stages before it know of it. An
//! output of another kind declares other numbers and needs nothing else changed.

use std::time::Duration;

use super::strip_set::StripSpec;
use crate::commands::led_output::{ColorCorrectionConfig, LedWhiteTone, WirePixelLayout};

// The sinks read the correction alone so far, and each output still keeps its own rules in `pacing`,
// which the limits are read off. Every field without a reader says so itself, for the allow to go
// with the first one.
#[derive(Clone, Debug)]
pub(crate) struct OutputProfile {
    pub colour: OutputColour,
    #[allow(dead_code)]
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
    #[allow(dead_code)]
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

#[cfg(test)]
mod tests {
    use super::super::pacing::StripPace;
    use super::super::usb_output::UsbOutputPlan;
    use super::*;
    use crate::commands::led_output::{FirmwareProfile, LedChipType, StripWire};
    use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

    fn profile(plan: UsbOutputPlan, wire: StripWire, leds: u16) -> OutputProfile {
        let limits = StripPace::of(&plan, leds, wire).limits();
        let spec = StripSpec {
            plan: Some(plan),
            layout: None,
            wire,
            correction: ColorCorrectionConfig::default(),
            color_order: None,
        };
        OutputProfile::of_strip(&spec, leds, limits)
    }

    #[test]
    fn a_strip_has_a_white_led_only_where_one_goes_out_on_its_wire() {
        let toned = |profile, chip| StripWire {
            white_tone: LedWhiteTone::Warm,
            ..StripWire::of(profile, chip)
        };
        let white = |wire| {
            profile(UsbOutputPlan::Serial("COM1".into()), wire, 60)
                .colour
                .white
        };
        let rgbw = LedChipType::Sk6812Rgbw;
        assert_eq!(
            white(toned(FirmwareProfile::LumaSyncV1, rgbw)),
            Some(LedWhiteTone::Warm)
        );
        // Adalight sends three bytes a pixel whatever the chip.
        assert_eq!(white(toned(FirmwareProfile::Adalight, rgbw)), None);
        assert_eq!(
            white(toned(FirmwareProfile::LumaSyncV1, LedChipType::Ws2812bGrb)),
            None
        );
    }

    #[test]
    fn the_limits_are_the_ones_each_output_is_served_by() {
        let ms = Duration::from_millis;
        let wled = UsbOutputPlan::Wled(WledSinkConfig {
            ip: std::net::Ipv4Addr::LOCALHOST,
            port: 4048,
            led_count: 300,
            protocol: WledProtocol::Ddp,
        });
        let limits = profile(wled, StripWire::default(), 300).limits;
        assert_eq!((limits.interval, limits.min_gap), (ms(16), ms(9)));

        // 164 LEDs: 45 ms is what the writer leaves between two packets, rounded up.
        let serial = UsbOutputPlan::Serial("COM1".into());
        let limits = profile(serial, StripWire::default(), 164).limits;
        assert_eq!((limits.interval, limits.min_gap), (ms(45), ms(42)));
        assert_eq!((limits.refresh, limits.delay), (ms(500), ms(0)));
    }
}

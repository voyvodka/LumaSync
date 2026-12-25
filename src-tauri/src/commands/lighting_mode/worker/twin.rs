//! The twin's feed: what the preview draws of the strips and the lamps.

use super::{OutputStep, WorkerLoop};
use crate::commands::led_output::scale_brightness;
use crate::commands::lighting_mode::preview::{PreviewEmitContext, TwinFrameSink};
use crate::commands::preview::feed::twin_colour_linear;

/// The twin's feed and the buffers it reuses every twin frame rather than allocating per tick.
pub(super) struct TwinOutput {
    sink: Option<TwinFrameSink>,
    preview: Option<PreviewEmitContext>,
    /// The twin's copy of the Hue lamps' linear colours, kept only while it
    /// is fed — in f32, since a u8 here bands dark scenes once screen-encoded.
    pub(super) hue_colors: Vec<[f32; 3]>,
    leds: Vec<[u8; 3]>,
    lamps: Vec<[u8; 3]>,
}

impl TwinOutput {
    pub(super) fn new(sink: Option<TwinFrameSink>, preview: Option<PreviewEmitContext>) -> Self {
        Self {
            sink,
            preview,
            hue_colors: Vec::new(),
            leds: Vec::new(),
            lamps: Vec::new(),
        }
    }

    pub(super) fn subscribed(&self) -> bool {
        self.preview.as_ref().is_some_and(|ctx| ctx.should_enrich())
    }
}

impl WorkerLoop {
    /// One twin frame. The loop decides when.
    pub(super) fn feed_twin(&mut self, step: &OutputStep) {
        let brightness = step.brightness;
        let pipeline = &self.pipeline;
        let twin = &mut self.twin;
        let Some(sink) = twin.sink.as_ref() else {
            return;
        };
        // The light the strip makes, as it is before the wire's steps: the
        // sink's correction, then brightness, then encoded for a screen. Hue
        // arrives corrected already, so it takes brightness only.
        twin.leds.clear();
        // The first strip, until the twin draws every strip.
        let strip = if self.strips > 0 {
            pipeline.strip(0)
        } else {
            &[]
        };
        twin.leds.extend(strip.iter().map(|&colour| {
            twin_colour_linear(scale_brightness(pipeline.correct(colour), brightness))
        }));
        twin.lamps.clear();
        twin.lamps.extend(
            twin.hue_colors
                .iter()
                .map(|&linear| twin_colour_linear(scale_brightness(linear, brightness))),
        );
        sink(&twin.leds, &twin.lamps);
    }
}

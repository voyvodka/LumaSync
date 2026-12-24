//! The twin's feed: what the preview draws of the strips and the lamps.

use std::time::{Duration, Instant};

use crate::commands::led_output::scale_brightness;
use crate::commands::lighting_mode::frame_pipeline::AmbilightFramePipeline;
use crate::commands::lighting_mode::preview::{
    PreviewEmitContext, TwinFrameSink, TWIN_FRAME_INTERVAL_MS,
};
use crate::commands::preview::feed::{twin_colour, twin_colour_linear};
use crate::commands::runtime_quality::SendBeat;

const TWIN_FRAME_INTERVAL: Duration = Duration::from_millis(TWIN_FRAME_INTERVAL_MS);

/// The twin's feed and the buffers it reuses every twin frame rather than allocating per tick.
pub(super) struct TwinOutput {
    sink: Option<TwinFrameSink>,
    preview: Option<PreviewEmitContext>,
    pub(super) beat: SendBeat,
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
            beat: SendBeat::default(),
            hue_colors: Vec::new(),
            leds: Vec::new(),
            lamps: Vec::new(),
        }
    }

    pub(super) fn subscribed(&self) -> bool {
        self.preview.as_ref().is_some_and(|ctx| ctx.should_enrich())
    }

    pub(super) fn feed(
        &mut self,
        now: Instant,
        pipeline: &AmbilightFramePipeline,
        brightness: f32,
    ) {
        if !self
            .beat
            .take(now, TWIN_FRAME_INTERVAL, TWIN_FRAME_INTERVAL / 2)
        {
            return;
        }
        let Some(sink) = self.sink.as_ref() else {
            return;
        };
        // The light the strip makes: the sink's correction, then
        // brightness, then encoded for a screen. Hue arrives
        // corrected already, so it takes brightness only.
        self.leds.clear();
        // The first strip, until the twin draws every strip.
        self.leds.extend(
            pipeline
                .strip_frame(0)
                .iter()
                .map(|&rgb| twin_colour(scale_brightness(pipeline.correct_rgb(rgb), brightness))),
        );
        self.lamps.clear();
        self.lamps.extend(
            self.hue_colors
                .iter()
                .map(|&linear| twin_colour_linear(linear.map(|v| v * brightness))),
        );
        sink(&self.leds, &self.lamps);
    }
}

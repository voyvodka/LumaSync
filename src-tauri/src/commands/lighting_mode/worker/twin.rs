//! The twin's feed, what the preview draws of the strips and the lamps, and the 3D room's.

use std::sync::Arc;
use std::time::Instant;

use super::{OutputStep, Turn, WorkerLoop};
use crate::commands::led_output::scale_brightness;
use crate::commands::light_frames::twin_colour_linear;
use crate::commands::lighting_mode::preview::{PreviewEmitContext, TwinFrameSink};
use crate::commands::room_feed::RoomFeed;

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

    fn room(&self) -> Option<&Arc<RoomFeed>> {
        self.preview.as_ref().and_then(PreviewEmitContext::room)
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
        // The first strip, until the twin draws every strip. One without a layout has a single colour and no
        // place on the screen.
        let strip = if self.strips > 0 {
            Some(pipeline.strip(0)).filter(|strip| strip.len() > 1)
        } else {
            None
        };
        let strip = strip.unwrap_or_default();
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

    /// When the 3D room is to be told where the lights came to rest; `None` while nobody looks at it.
    pub(super) fn room_due(&self) -> Option<Instant> {
        self.twin.room()?.every()?;
        self.schedule.room_due(|| self.time.now())
    }

    /// Gives the room a frame, when somebody looks and its turn has come: every strip the run drives,
    /// in the light it makes, as `feed_twin` has it.
    pub(super) fn serve_room(&mut self, now: Instant, turn: Turn) {
        let Some((room, every)) = self
            .twin
            .room()
            .and_then(|room| Some((Arc::clone(room), room.every()?)))
        else {
            return;
        };
        if !self.schedule.take_room_turn(now, turn, every) {
            return;
        }
        let brightness = self.live_settings.read_brightness();
        let pipeline = &self.pipeline;
        let twin = &mut self.twin;
        twin.leds.clear();
        for output in &self.outputs {
            twin.leds
                .extend(pipeline.strip(output.stage).iter().map(|&colour| {
                    twin_colour_linear(scale_brightness(pipeline.correct(colour), brightness))
                }));
        }
        twin.lamps.clear();
        let lamps = pipeline.hue_colors().unwrap_or_default();
        twin.lamps.extend(
            lamps
                .iter()
                .map(|&linear| twin_colour_linear(scale_brightness(linear, brightness))),
        );
        room.send(&self.room_cut, &twin.leds, &twin.lamps);
    }
}

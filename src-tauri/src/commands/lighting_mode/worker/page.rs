//! What a worker makes for the app's own pages: the lamps' colours for the overlay on the screen, and the 3D
//! room's.

use std::sync::Arc;
use std::time::Instant;

use super::{OutputStep, Turn, WorkerLoop};
use crate::commands::led_output::scale_brightness;
use crate::commands::light_frames::screen_colour_of;
use crate::commands::lighting_mode::borrowed::{LampSink, PreviewEmitContext};
use crate::commands::on_screen::colours::LampColour;
use crate::commands::room_feed::RoomFeed;

/// The buffers are reused every frame rather than allocated per tick.
pub(super) struct PageFeed {
    sink: Option<LampSink>,
    preview: Option<PreviewEmitContext>,
    /// A copy of the Hue lamps' linear colours with their channels, kept only while the overlay is fed — in f32,
    /// since a u8 here bands dark scenes once screen-encoded.
    pub(super) hue_colors: Vec<(u8, [f32; 3])>,
    told: Vec<LampColour>,
    leds: Vec<[u8; 3]>,
    lamps: Vec<[u8; 3]>,
}

impl PageFeed {
    pub(super) fn new(sink: Option<LampSink>, preview: Option<PreviewEmitContext>) -> Self {
        Self {
            sink,
            preview,
            hue_colors: Vec::new(),
            told: Vec::new(),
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
    /// One frame for the overlay. The loop decides when. The colours are corrected already, so they take
    /// brightness only, and are then encoded for a screen.
    pub(super) fn feed_lamps(&mut self, step: &OutputStep) {
        let page = &mut self.page;
        let Some(sink) = page.sink.as_ref() else {
            return;
        };
        page.told.clear();
        page.told
            .extend(page.hue_colors.iter().map(|&(channel, linear)| {
                let shown = screen_colour_of(scale_brightness(linear, step.brightness));
                (channel, shown)
            }));
        sink(&page.told, self.pipeline.content());
    }

    /// When the 3D room is to be told where the lights came to rest; `None` while nobody looks at it.
    pub(super) fn room_due(&self) -> Option<Instant> {
        self.page.room()?.every()?;
        self.schedule.room_due(|| self.time.now())
    }

    /// Gives the room a frame, when somebody looks and its turn has come: every strip the run drives,
    /// in the light it makes, as `feed_lamps` has it.
    pub(super) fn serve_room(&mut self, now: Instant, turn: Turn) {
        let Some((room, every)) = self
            .page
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
        let page = &mut self.page;
        page.leds.clear();
        for output in &self.outputs {
            page.leds
                .extend(pipeline.strip(output.stage).iter().map(|&colour| {
                    screen_colour_of(scale_brightness(pipeline.correct(colour), brightness))
                }));
        }
        page.lamps.clear();
        let lamps = pipeline.hue_colors().unwrap_or_default();
        page.lamps.extend(
            lamps
                .iter()
                .map(|&linear| screen_colour_of(scale_brightness(linear, brightness))),
        );
        room.send(&self.room_cut, &page.leds, &page.lamps);
    }
}

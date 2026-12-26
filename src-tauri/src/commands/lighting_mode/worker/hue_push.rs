//! The worker's side of Hue: following the live stream, and the targets it is
//! handed.

use std::sync::Arc;

use log::info;

use super::{OutputStep, WorkerLoop};
use crate::commands::ambilight_capture::LatestFrame;
use crate::commands::hue::state_store::{
    apply_hue_channels_with_context, HueActiveOutputContext, HueOutputLive,
};

/// The worker's copy of the Hue runtime's live output. Its sender clone is the
/// only one the worker holds, and it is replaced or dropped within a frame of
/// the runtime publishing, so a reconnect reaches the new sender and a stop's
/// sender can exit while the worker keeps driving USB or WLED. See
/// docs/architecture/hue.md.
pub(in super::super) struct HueOutputFollower {
    live: Arc<HueOutputLive>,
    seen: u64,
    pub(in super::super) context: Option<HueActiveOutputContext>,
}

impl HueOutputFollower {
    pub(in super::super) fn new(live: Arc<HueOutputLive>) -> Self {
        let (seen, context) = live.snapshot();
        Self {
            live,
            seen,
            context,
        }
    }

    /// A stream that comes or goes wakes the worker that waits on `slot`.
    pub(super) fn wakes(&self, slot: Option<&Arc<LatestFrame>>) {
        self.live.wakes(slot);
    }

    /// The stream `context` is of, as `HueOutputLive` counts it.
    pub(super) fn seen(&self) -> u64 {
        self.seen
    }

    /// One relaxed load per frame when nothing moved. `true` when the context
    /// was swapped.
    pub(in super::super) fn refresh(&mut self) -> bool {
        if self.live.generation() == self.seen {
            return false;
        }
        self.context = None;
        let (seen, context) = self.live.snapshot();
        self.seen = seen;
        self.context = context;
        true
    }
}

pub(super) fn log_hue_output(context: Option<&HueActiveOutputContext>) {
    let Some(ctx) = context else {
        info!("[ambilight-worker] hue output released — no live stream");
        return;
    };
    // Where the bridge (or the room map) puts each channel. Not where it samples
    // the screen: that is the pipeline's sample table, which room-aware sampling
    // moves off this position, so a screen point derived from it here misled.
    for ch in &ctx.channels {
        info!(
            "[ambilight-worker] hue ch#{} bridge_pos=({:.3},{:.3}) z={:?}",
            ch.channel_id, ch.position_x, ch.position_y, ch.position_z
        );
    }
}

impl WorkerLoop {
    pub(super) fn follow_hue_stream(&mut self) {
        let Some(follower) = self.hue_output.as_mut() else {
            return;
        };
        if !follower.refresh() {
            return;
        }
        log_hue_output(follower.context.as_ref());
        self.room_cut.hue = Some(follower.seen);
        if follower.context.is_none() {
            self.page.hue_colors.clear();
        }
        self.pipeline
            .set_hue_channels(follower.context.as_ref().map(|ctx| ctx.channels.clone()));
        self.reanalyze = true;
    }

    /// Hue: the sender streams at its own 50 ms floor and eases between
    /// the targets it finds, so the worker only keeps the newest one
    /// on hand — on every new frame and at least every half tick while
    /// anything moves.
    pub(super) fn push_hue(&mut self, step: &OutputStep, lamps_watched: bool) {
        let new_frame = step.capture_ms.is_some();
        let due = self
            .schedule
            .take_hue_turn(step.now, step.turn, new_frame || step.retuned);
        let context = self.hue_output.as_ref().and_then(|f| f.context.as_ref());
        let (true, Some(context), Some(colors)) = (due, context, self.pipeline.hue_colors()) else {
            return;
        };
        if new_frame {
            self.hue_send_count += 1;
            let count = self.hue_send_count;
            if count <= 3 || count.is_multiple_of(200) {
                info!(
                    "[ambilight-worker] hue update #{count} — frame_age_ms={} colors: {:?}",
                    step.frame_age_ms,
                    &colors[..colors.len().min(3)]
                );
            }
        }
        // Only the overlay reads this; allocating it unconditionally
        // burned a Vec per frame at up to 60 Hz.
        if lamps_watched {
            let channels = context.channels.iter().map(|channel| channel.channel_id);
            self.page.hue_colors.clear();
            self.page
                .hue_colors
                .extend(channels.zip(colors.iter().copied()));
        }
        let _ = apply_hue_channels_with_context(
            context,
            colors.to_vec(),
            step.brightness,
            self.hue_motion,
        );
        // Ends at the hand-off to the stream, which sends on its own
        // 50 ms beat; the bar says so.
        if new_frame && self.outputs.is_empty() {
            self.record_sent(None);
        }
    }
}

//! When each output of the worker is served. Every strip keeps its own pace (`StripPace`); Hue's
//! targets, the preview's frames and the cost of a run without strips are kept here.
//! docs/architecture/output-timing.md, "Every output has its own beat".

use std::time::{Duration, Instant};

use super::pacing::{resolve_quality_config, AmbilightWorkerQualityState, StripPace};
use super::preview::TWIN_FRAME_INTERVAL_MS;
use crate::commands::led_output::StripWire;
use crate::commands::runtime_quality::SendBeat;

/// Hue is handed its target at twice the sender's 50 ms rate, so the one it
/// picks up is never more than half a tick old.
const HUE_TARGET_INTERVAL: Duration = Duration::from_millis(25);

const TWIN_FRAME_INTERVAL: Duration = Duration::from_millis(TWIN_FRAME_INTERVAL_MS);

pub(super) struct OutputSchedule {
    /// With no strip, a Hue-only gate keeps the capture cost for the latency report.
    hue_only: Option<AmbilightWorkerQualityState>,
    hue: SendBeat,
    twin: SendBeat,
}

impl OutputSchedule {
    pub(super) fn new(has_strips: bool) -> Self {
        Self {
            hue_only: (!has_strips).then(|| {
                AmbilightWorkerQualityState::new(
                    resolve_quality_config(&None, 0, StripWire::default()).0,
                )
            }),
            hue: SendBeat::default(),
            twin: SendBeat::default(),
        }
    }

    /// The first frames took `ms` to send, whichever strips took one.
    pub(super) fn note_warm_up<'a>(
        &mut self,
        strips: impl Iterator<Item = &'a mut StripPace>,
        ms: f32,
    ) {
        for strip in strips {
            strip.note_cost(0.0, ms);
        }
        if let Some(gate) = self.hue_only.as_mut() {
            gate.observe_capture_and_send_cost(0.0, ms);
        }
    }

    /// A new frame took `capture_ms` to read and analyse, and each strip its own time to send.
    pub(super) fn note_frame<'a>(
        &mut self,
        strips: impl Iterator<Item = &'a mut StripPace>,
        capture_ms: f32,
    ) {
        for strip in strips {
            strip.note_cost(capture_ms, strip.send_ms);
        }
        if let Some(gate) = self.hue_only.as_mut() {
            gate.observe_capture_and_send_cost(capture_ms, 0.0);
        }
    }

    /// What the latency telemetry reports: the slowest strip's capture and send cost, or the
    /// Hue-only gate's with no strip.
    pub(super) fn cost_ms<'a>(&self, strips: impl Iterator<Item = &'a StripPace>) -> f32 {
        strips
            .map(StripPace::cost_ms)
            .chain(
                self.hue_only
                    .iter()
                    .map(AmbilightWorkerQualityState::observed_cost_ms),
            )
            .fold(0.0, f32::max)
    }

    /// When the first strip is due, or with none the next target for Hue.
    pub(super) fn frame_due<'a>(
        &self,
        strips: impl Iterator<Item = &'a StripPace>,
        now: Instant,
    ) -> Instant {
        strips
            .map(|strip| strip.due(now))
            .min()
            .unwrap_or_else(|| self.hue.due(now))
    }

    /// When whatever is due first is due. Each of them takes its turn on the step that follows, or
    /// the loop would come straight back.
    pub(super) fn next<'a>(
        &self,
        strips: impl Iterator<Item = &'a StripPace>,
        hue_streams: bool,
        twin_watches: bool,
        now: Instant,
    ) -> Instant {
        let mut next = self.frame_due(strips, now);
        if hue_streams {
            next = next.min(self.hue.due(now));
        }
        if twin_watches {
            next = next.min(self.twin.due(now));
        }
        next
    }

    /// `new_target` is served at once, whenever the last one went.
    pub(super) fn take_hue_turn(&mut self, now: Instant, new_target: bool) -> bool {
        if self
            .hue
            .take(now, HUE_TARGET_INTERVAL, HUE_TARGET_INTERVAL / 2)
        {
            return true;
        }
        if new_target {
            self.hue.restart(now, HUE_TARGET_INTERVAL);
        }
        new_target
    }

    pub(super) fn take_twin_turn(&mut self, now: Instant) -> bool {
        self.twin
            .take(now, TWIN_FRAME_INTERVAL, TWIN_FRAME_INTERVAL / 2)
    }
}

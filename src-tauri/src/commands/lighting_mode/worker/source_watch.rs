//! What the worker does about its source besides reading it: the look at it
//! once a second, how long its picture has been black, and what a read that
//! fails sets off.

use std::time::{Duration, Instant};

use log::{info, warn};

use super::{is_logged_failure, WorkerLoop};
use crate::commands::ambilight_capture::picture_black::PictureBlack;
use crate::commands::ambilight_capture::{CapturedFrame, SourceState};

/// How often a push source that failed is read again. Where nothing watches
/// over it, its error counts as ongoing only while the last one recorded is
/// recent (`CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`).
pub(super) const FAILED_CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

const LOOK_EVERY: Duration = Duration::from_secs(1);

pub(super) struct SourceWatch {
    failures: u32,
    failed_at: Option<Instant>,
    looked_at: Instant,
    state: SourceState,
    /// The same, as the last read that brought no picture of its own found it.
    at_read: SourceState,
    picture: PictureBlack,
}

impl SourceWatch {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            failures: 0,
            failed_at: None,
            looked_at: now,
            state: SourceState::default(),
            at_read: SourceState::default(),
            picture: PictureBlack::default(),
        }
    }

    /// Every new frame, right after it is read.
    pub(super) fn saw(&mut self, frame: &CapturedFrame) {
        self.picture.saw(frame);
    }

    /// Every read, with the state of a source that had nothing of its own to give.
    pub(super) fn read(&mut self, state: SourceState) {
        self.at_read = state;
    }

    /// Its display is not there. That can be for a whole night, and is no failure: nothing is told or
    /// logged of it.
    fn waits(&self) -> bool {
        matches!(self.at_read, SourceState::WaitsForDisplay { .. })
    }

    /// Nothing it can give is worth asking for at the capture's rate.
    pub(super) fn rests(&self) -> bool {
        self.at_read == SourceState::WaitsForDisplay { dark: true }
    }
}

impl WorkerLoop {
    /// Once a second: the source looks after itself and says how it is doing.
    pub(super) fn watch_source(&mut self, now: Instant) {
        let watch = &mut self.source_watch;
        if now.saturating_duration_since(watch.looked_at) < LOOK_EVERY {
            return;
        }
        watch.looked_at = now;
        let Ok(mut source) = self.frame_source.lock() else {
            return;
        };
        source.tick();
        let state = source.state();
        if state != watch.state {
            // The recovery says when such a wait begins and ends.
            let waits = |state| matches!(state, SourceState::WaitsForDisplay { .. });
            let of_a_wait = waits(state) || (waits(watch.state) && state == SourceState::Live);
            if !of_a_wait {
                info!("[ambilight-worker] capture {:?} -> {state:?}", watch.state);
            }
            watch.state = state;
        }
        let captures =
            state == SourceState::Live && !self.pacing.synthetic && !self.pacing.preview_scene;
        self.telemetry_window
            .set_picture_black(watch.picture.look(captures, now));
    }

    /// A held frame is read like any other, so nothing but the slot still says that the capture it
    /// stands in for is gone. As often as a failed read says it, however fast such frames come.
    pub(super) fn report_failure_behind_held_frame(&mut self) {
        let now = self.time.now();
        let told = self
            .source_watch
            .failed_at
            .is_some_and(|at| now.saturating_duration_since(at) < FAILED_CAPTURE_INTERVAL);
        if told {
            return;
        }
        let failure = self.frame_signal.as_ref().and_then(|slot| slot.failure());
        if let Some(failure) = failure {
            self.report_capture_failure(&failure.as_reason());
        }
    }

    pub(super) fn report_capture_failure(&mut self, reason: &str) {
        if self.source_watch.waits() {
            return;
        }
        self.source_watch.failed_at = Some(self.time.now());
        self.source_watch.failures += 1;
        let count = self.source_watch.failures;
        if is_logged_failure(count) {
            warn!("[ambilight-worker] capture failed #{count}: {reason}");
        }
        // `step_outputs` owns the only other flush, so without
        // this one a sustained outage freezes telemetry at the
        // last good frame.
        self.telemetry_window
            .record_capture_error(reason, self.time.now());
        self.flush_telemetry();
    }
}

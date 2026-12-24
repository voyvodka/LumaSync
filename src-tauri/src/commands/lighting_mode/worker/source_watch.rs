//! What the worker does about its source besides reading it: the look at it
//! once a second, and what a read that fails sets off.

use std::time::{Duration, Instant};

use log::{info, warn};

use super::{is_logged_failure, WorkerLoop};
use crate::commands::ambilight_capture::{CapturedFrame, SourceState};

/// How often a push source that failed is read again. It never recovers, but
/// its error counts as ongoing only while the last one recorded is recent
/// (`CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`).
pub(super) const FAILED_CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

const LOOK_EVERY: Duration = Duration::from_secs(1);

pub(super) struct SourceWatch {
    failures: u32,
    looked_at: Instant,
    state: SourceState,
}

impl SourceWatch {
    pub(super) fn new(now: Instant) -> Self {
        Self {
            failures: 0,
            looked_at: now,
            state: SourceState::default(),
        }
    }

    /// Every new frame, right after it is read.
    pub(super) fn saw(&mut self, _frame: &CapturedFrame) {}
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
            info!("[ambilight-worker] capture {:?} -> {state:?}", watch.state);
            watch.state = state;
        }
    }

    pub(super) fn report_capture_failure(&mut self, reason: &str) {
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

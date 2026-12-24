//! What the worker does about a source that fails.

use std::time::Duration;

use log::warn;

use super::{is_logged_failure, WorkerLoop};

/// How often a push source that failed is read again. It never recovers, but
/// its error counts as ongoing only while the last one recorded is recent
/// (`CAPTURE_FAILURE_ONGOING_MAX_AGE_SECS`).
pub(super) const FAILED_CAPTURE_INTERVAL: Duration = Duration::from_millis(500);

impl WorkerLoop {
    pub(super) fn report_capture_failure(&mut self, reason: &str) {
        self.capture_fail_count += 1;
        let count = self.capture_fail_count;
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

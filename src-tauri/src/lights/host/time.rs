//! The clock of the lights' threads and their one way to wait, together so that a test runs the real
//! threads on time of its own.

use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use super::slot::Slot;

pub(super) trait HostTime: Send + Sync {
    /// Since the host began.
    fn now(&self) -> Duration;

    /// Until `until`, or until `slot` was rung since `seen`.
    fn wait(&self, slot: &Slot, seen: u64, until: Option<Duration>);

    /// Seconds of the wall clock, which goes on while the app does not run.
    fn wall(&self) -> u64;

    /// A light's thread begins or ends, for a clock that goes on once all of them wait.
    #[cfg(test)]
    fn counts(&self, _begins: bool) {}
}

pub(super) struct RealTime(Instant);

impl RealTime {
    pub(super) fn new() -> Self {
        Self(Instant::now())
    }
}

impl HostTime for RealTime {
    fn now(&self) -> Duration {
        self.0.elapsed()
    }

    fn wait(&self, slot: &Slot, seen: u64, until: Option<Duration>) {
        slot.wait(seen, until.map(|until| until.saturating_sub(self.now())));
    }

    fn wall(&self) -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |since| since.as_secs())
    }
}

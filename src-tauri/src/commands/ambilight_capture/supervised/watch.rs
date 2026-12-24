//! What the captures of one runtime have in common, and the way to the one that runs now.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, Weak};

use super::super::{reasons, AmbilightCaptureError};
use super::{Shared, StartedBy};
use crate::commands::runtime_telemetry::CaptureRecovery;

/// A capture that stopped, as the user is told of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoppedCapture {
    pub reason: String,
    pub recovery: CaptureRecovery,
}

/// Outlives every worker. Whoever tells it something never waits for a lock a mode change holds.
#[derive(Default)]
pub struct CaptureWatch {
    away: AtomicBool,
    /// Kept here and not in the capture: a lock and an unlock start a new one, and it must not begin
    /// again behind the user's back.
    stopped_by_user: AtomicBool,
    /// A launch has shown no picture yet.
    launch_waits: AtomicBool,
    running: Mutex<Weak<Shared>>,
}

impl fmt::Debug for CaptureWatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("CaptureWatch")
            .field("away", &self.away)
            .field("stopped_by_user", &self.stopped_by_user)
            .field("launch_waits", &self.launch_waits)
            .finish_non_exhaustive()
    }
}

impl CaptureWatch {
    fn running(&self) -> Option<Arc<Shared>> {
        self.running
            .lock()
            .unwrap_or_else(|err| err.into_inner())
            .upgrade()
    }

    pub(super) fn begins(&self, by: StartedBy) {
        match by {
            StartedBy::Press => {
                self.stopped_by_user.store(false, Ordering::SeqCst);
                self.launch_waits.store(false, Ordering::SeqCst);
            }
            StartedBy::Launch => self.launch_waits.store(true, Ordering::SeqCst),
            StartedBy::Unattended => {}
        }
    }

    pub(super) fn watches(&self, capture: &Arc<Shared>) {
        *self.running.lock().unwrap_or_else(|err| err.into_inner()) = Arc::downgrade(capture);
    }

    pub(super) fn showed(&self) {
        self.launch_waits.store(false, Ordering::SeqCst);
    }

    pub(super) fn pressed(&self) {
        self.stopped_by_user.store(false, Ordering::SeqCst);
    }

    pub(super) fn note(&self, error: &AmbilightCaptureError) {
        if *error == AmbilightCaptureError::InvalidFrame(reasons::STOPPED_BY_USER) {
            self.stopped_by_user.store(true, Ordering::SeqCst);
        }
    }

    pub(super) fn is_stopped_by_user(&self) -> bool {
        self.stopped_by_user.load(Ordering::SeqCst)
    }

    pub(super) fn is_away(&self) -> bool {
        self.away.load(Ordering::SeqCst)
    }

    /// The user went: nothing is tried for a screen nobody looks at, and no try is used up.
    pub fn leave(&self) {
        self.away.store(true, Ordering::SeqCst);
    }

    pub fn come_back(&self) {
        self.away.store(false, Ordering::SeqCst);
        self.changed();
    }

    /// The displays changed, or which one the capture is told to open.
    pub fn changed(&self) {
        if let Some(capture) = self.running() {
            capture.something_changed();
        }
    }

    /// `None` while the picture comes, and while there is nothing to tell yet: in the first moments
    /// of an outage, and for a display that is not there, which has its own line.
    pub fn stopped(&self) -> Option<StoppedCapture> {
        self.running()?.stopped()
    }

    /// A capture is on, and opens nothing for want of its display.
    pub fn waits_for_display(&self) -> bool {
        self.running()
            .is_some_and(|capture| capture.waits_for_display())
    }

    /// Why the launch has shown nothing so far; `None` once it has, or the user has asked since.
    pub fn launch_without_a_picture(&self) -> Option<String> {
        self.launch_waits.load(Ordering::SeqCst).then(|| {
            self.running()
                .and_then(|capture| capture.failure())
                .unwrap_or(AmbilightCaptureError::FrameUnavailable)
                .as_reason()
        })
    }
}

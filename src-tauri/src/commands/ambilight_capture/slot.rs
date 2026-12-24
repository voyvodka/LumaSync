//! The slot a capture callback leaves its newest frame in, and the wait on it.

use std::sync::{Arc, Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

use super::{AmbilightCaptureError, CapturedFrame};

/// The newest frame a capture callback produced, and the wake-up for the
/// worker waiting on it.
#[derive(Debug, Default)]
pub struct LatestFrame {
    slot: Mutex<Option<Arc<CapturedFrame>>>,
    ready: Condvar,
    /// Set once: a capture that failed does not come back, so a frame still in
    /// flight when it did must not clear it.
    failure: OnceLock<AmbilightCaptureError>,
}

// Only the macOS and Windows sources push frames; Linux capture is a pull source.
#[cfg_attr(not(any(target_os = "macos", target_os = "windows")), allow(dead_code))]
impl LatestFrame {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Arc<CapturedFrame>>> {
        self.slot.lock().unwrap_or_else(|err| err.into_inner())
    }

    pub fn publish(&self, frame: CapturedFrame) {
        let replaced = self.lock().replace(Arc::new(frame));
        self.ready.notify_all();
        drop(replaced);
    }

    /// The capture behind this slot stopped for good; the first reason is kept.
    pub fn fail(&self, error: AmbilightCaptureError) {
        let _ = self.failure.set(error);
    }

    pub fn failed(&self) -> bool {
        self.failure.get().is_some()
    }

    pub fn latest(&self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        if let Some(error) = self.failure.get() {
            return Err(error.clone());
        }
        self.slot
            .lock()
            .map_err(|_| {
                AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_FRAME_LOCK_FAILED")
            })?
            .clone()
            .ok_or(AmbilightCaptureError::FrameUnavailable)
    }

    /// Wait at most `timeout` for a frame whose `seq` is not `seen`. `true`
    /// when there is one; the caller reads it with `capture_frame`. A failed
    /// capture has none, so a caller looping on this keeps waiting instead of
    /// spinning on a frame `latest` no longer hands out.
    pub fn wait_newer(&self, seen: u64, timeout: Duration) -> bool {
        let deadline = Instant::now() + timeout;
        let mut slot = self.lock();
        loop {
            if !self.failed() && slot.as_ref().is_some_and(|frame| frame.seq != seen) {
                return true;
            }
            let now = Instant::now();
            if now >= deadline {
                return false;
            }
            slot = self
                .ready
                .wait_timeout(slot, deadline - now)
                .unwrap_or_else(|err| err.into_inner())
                .0;
        }
    }
}

//! A platform a test scripts: what its captures show and whether they open. The production path above
//! it runs as it does over a real one.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use super::slot::SessionWriter;
use super::supervised::{OpenCapture, OpenOrder, OpenedCapture, RecoveryTime};
use super::{AmbilightCaptureError, AmbilightFrameSource};

/// The real clock, but a busy machine makes no slow open of one that answers.
struct Unhurried;

impl RecoveryTime for Unhurried {
    fn now(&self) -> Instant {
        Instant::now()
    }

    fn start_waits(&self) -> Duration {
        Duration::from_secs(60)
    }
}

pub(crate) struct ScriptedCapture {
    source: Box<dyn Fn() -> Box<dyn AmbilightFrameSource> + Send + Sync>,
    refusal: Mutex<Option<&'static str>>,
}

impl ScriptedCapture {
    pub(crate) fn pulling(
        source: impl Fn() -> Box<dyn AmbilightFrameSource> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Arc::new(Self {
            source: Box::new(source),
            refusal: Mutex::default(),
        })
    }

    /// Every open from here on fails with `reason`, until it is asked for `None`.
    pub(crate) fn refuse(&self, reason: Option<&'static str>) {
        *self.refusal.lock().unwrap() = reason;
    }
}

impl OpenCapture for ScriptedCapture {
    fn open(
        &self,
        _: &OpenOrder,
        _: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        match *self.refusal.lock().unwrap() {
            Some(reason) => Err(AmbilightCaptureError::InvalidFrame(reason)),
            None => Ok(OpenedCapture::Pulled((self.source)())),
        }
    }

    fn is_pulled(&self) -> bool {
        true
    }

    fn time(&self) -> Arc<dyn RecoveryTime> {
        Arc::new(Unhurried)
    }
}

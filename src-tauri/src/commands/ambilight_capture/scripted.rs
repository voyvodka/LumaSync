//! A platform a test scripts: what its captures show, which open fails or hangs, and what each was
//! asked for. The production path above it runs as it does over a real one.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{channel, Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use super::slot::SessionWriter;
use super::supervised::{CaptureSession, OpenCapture, OpenOrder, OpenedCapture};
use super::target::{CaptureTarget, NativeDisplay};
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

enum Shows {
    /// The first frame of every session; the test publishes the rest.
    Pushed(Box<dyn Fn() -> CapturedFrame + Send + Sync>),
    Pulled(Box<dyn Fn() -> Box<dyn AmbilightFrameSource> + Send + Sync>),
}

#[derive(Default)]
struct Script {
    asked: Vec<(CaptureTarget, Duration)>,
    refusal: Option<&'static str>,
    unplugged: Vec<NativeDisplay>,
    held: Option<Door>,
    newest: Option<SessionWriter>,
}

/// The platform's side of `HeldOpens`.
#[derive(Clone)]
struct Door {
    entered: Sender<()>,
    go_on: Arc<Mutex<Receiver<()>>>,
}

/// An open that waits: it says so on `entered`, and goes on with one message to `go_on`.
pub(crate) struct HeldOpens {
    pub(crate) entered: Receiver<()>,
    pub(crate) go_on: Sender<()>,
}

pub(crate) struct ScriptedCapture {
    shows: Shows,
    script: Mutex<Script>,
    running: Arc<AtomicUsize>,
}

impl ScriptedCapture {
    fn showing(shows: Shows) -> Arc<Self> {
        Arc::new(Self {
            shows,
            script: Mutex::default(),
            running: Arc::default(),
        })
    }

    pub(crate) fn pushing(first: impl Fn() -> CapturedFrame + Send + Sync + 'static) -> Arc<Self> {
        Self::showing(Shows::Pushed(Box::new(first)))
    }

    pub(crate) fn pulling(
        source: impl Fn() -> Box<dyn AmbilightFrameSource> + Send + Sync + 'static,
    ) -> Arc<Self> {
        Self::showing(Shows::Pulled(Box::new(source)))
    }

    fn lock(&self) -> MutexGuard<'_, Script> {
        self.script.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// Every open from here on fails with `reason`, until it is asked for `None`.
    pub(crate) fn refuse(&self, reason: Option<&'static str>) {
        self.lock().refusal = reason;
    }

    /// `display` cannot be opened by its handle any more.
    pub(crate) fn unplug(&self, display: NativeDisplay) {
        self.lock().unplugged.push(display);
    }

    pub(crate) fn plug(&self, display: &NativeDisplay) {
        self.lock().unplugged.retain(|gone| gone != display);
    }

    pub(crate) fn hold_opens(&self) -> HeldOpens {
        let (says, entered) = channel();
        let (go_on, waits) = channel();
        self.lock().held = Some(Door {
            entered: says,
            go_on: Arc::new(Mutex::new(waits)),
        });
        HeldOpens { entered, go_on }
    }

    /// What every open so far was asked for.
    pub(crate) fn asked(&self) -> Vec<(CaptureTarget, Duration)> {
        self.lock().asked.clone()
    }

    /// The newest pushed capture, to publish into or to fail.
    pub(crate) fn newest_session(&self) -> SessionWriter {
        self.lock().newest.clone().expect("a pushed capture")
    }

    /// Pushed captures opened and not dropped.
    pub(crate) fn running(&self) -> usize {
        self.running.load(Ordering::SeqCst)
    }
}

struct ScriptedSession(Arc<AtomicUsize>);

impl CaptureSession for ScriptedSession {}

impl Drop for ScriptedSession {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

impl OpenCapture for ScriptedCapture {
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        let held = {
            let mut script = self.lock();
            script.asked.push((order.target.clone(), order.interval));
            script.held.clone()
        };
        if let Some(door) = held {
            let _ = door.entered.send(());
            let _ = door
                .go_on
                .lock()
                .unwrap_or_else(|err| err.into_inner())
                .recv();
        }

        let mut script = self.lock();
        if let Some(reason) = script.refusal {
            return Err(AmbilightCaptureError::InvalidFrame(reason));
        }
        let gone = match &order.target {
            CaptureTarget::FollowMain(native)
            | CaptureTarget::Chosen { native, .. }
            | CaptureTarget::StandIn { native, .. } => script.unplugged.contains(native),
            CaptureTarget::Saved(_) => false,
            CaptureTarget::Waiting => panic!("a waiting capture was opened"),
        };
        if gone {
            return Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
            ));
        }
        Ok(match &self.shows {
            Shows::Pushed(first) => {
                frames.publish(first());
                script.newest = Some(frames);
                self.running.fetch_add(1, Ordering::SeqCst);
                OpenedCapture::Pushed(Box::new(ScriptedSession(Arc::clone(&self.running))))
            }
            Shows::Pulled(source) => OpenedCapture::Pulled(source()),
        })
    }
}

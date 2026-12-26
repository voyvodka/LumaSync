//! A platform a test scripts: what its captures show, which open fails or hangs, and what each was
//! asked for. The production path above it runs as it does over a real one.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, Sender};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use super::slot::SessionWriter;
use super::supervised::{
    CaptureSession, OpenCapture, OpenOrder, OpenedCapture, RecoveryTime, StartedBy,
};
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
    /// Beside `asked`: who each open was for.
    asked_by: Vec<StartedBy>,
    refusal: Option<&'static str>,
    /// The next opens panic.
    broken: bool,
    /// Opened captures bring no first frame.
    silent: bool,
    /// The system does not let the app capture.
    without_consent: bool,
    can_ask: bool,
    /// What the open capture answers when it is asked whether it is over.
    ended: Option<&'static str>,
    /// Captures told that they are closed for want of a picture.
    gave_nothing: usize,
    /// The open capture no longer fits its display. The next one does.
    outdated: bool,
    display_size: Option<(u32, u32)>,
    time: Option<Arc<ManualTime>>,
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

/// The recovery's clock, moved by the test alone.
pub(crate) struct ManualTime {
    begin: Instant,
    passed: Mutex<Duration>,
    looks: AtomicUsize,
}

impl ManualTime {
    pub(crate) fn advance(&self, by: Duration) {
        *self.passed.lock().unwrap_or_else(|err| err.into_inner()) += by;
    }

    /// How often somebody was about to sleep on it.
    pub(crate) fn looks(&self) -> usize {
        self.looks.load(Ordering::SeqCst)
    }
}

impl RecoveryTime for ManualTime {
    fn now(&self) -> Instant {
        self.begin + *self.passed.lock().unwrap_or_else(|err| err.into_inner())
    }

    /// It looks again at once: the test may have moved the clock.
    fn nap(&self, left: Duration) -> Duration {
        self.looks.fetch_add(1, Ordering::SeqCst);
        left.min(Duration::from_micros(100))
    }
}

/// The real clock, for a test that does not script it: a busy machine makes no slow open of one that
/// answers.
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
    shows: Shows,
    script: Arc<Mutex<Script>>,
    running: Arc<AtomicUsize>,
}

impl ScriptedCapture {
    fn showing(shows: Shows) -> Arc<Self> {
        Arc::new(Self {
            shows,
            script: Arc::default(),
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

    /// The recovery runs on the clock this hands out. Before the first capture is opened.
    pub(crate) fn on_manual_time(&self) -> Arc<ManualTime> {
        let time = Arc::new(ManualTime {
            begin: Instant::now(),
            passed: Mutex::default(),
            looks: AtomicUsize::default(),
        });
        self.lock().time = Some(Arc::clone(&time));
        time
    }

    /// Every open from here on fails with `reason`, until it is asked for `None`.
    pub(crate) fn refuse(&self, reason: Option<&'static str>) {
        self.lock().refusal = reason;
    }

    /// What every open so far was asked for.
    pub(crate) fn asked(&self) -> Vec<(CaptureTarget, Duration)> {
        self.lock().asked.clone()
    }
}

struct ScriptedSession(Arc<AtomicUsize>, Arc<Mutex<Script>>);

impl ScriptedSession {
    fn script(&self) -> MutexGuard<'_, Script> {
        self.1.lock().unwrap_or_else(|err| err.into_inner())
    }
}

impl CaptureSession for ScriptedSession {
    fn ended(&mut self) -> Option<AmbilightCaptureError> {
        self.script().ended.map(AmbilightCaptureError::InvalidFrame)
    }

    fn is_outdated(&mut self) -> bool {
        self.script().outdated
    }

    fn gave_nothing(&mut self) {
        self.script().gave_nothing += 1;
    }

    fn display_size(&self) -> Option<(u32, u32)> {
        self.script().display_size
    }
}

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
            script.asked_by.push(order.started_by);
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

        assert!(!self.lock().broken, "this platform is broken");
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
                // Counted before anyone can see its first frame.
                self.running.fetch_add(1, Ordering::SeqCst);
                if !script.silent {
                    frames.publish(first());
                }
                script.ended = None;
                script.outdated = false;
                script.newest = Some(frames);
                OpenedCapture::Pushed(Box::new(ScriptedSession(
                    Arc::clone(&self.running),
                    Arc::clone(&self.script),
                )))
            }
            Shows::Pulled(source) => OpenedCapture::Pulled(source()),
        })
    }

    fn is_pulled(&self) -> bool {
        matches!(self.shows, Shows::Pulled(_))
    }

    fn has_consent(&self) -> bool {
        !self.lock().without_consent
    }

    fn can_ask(&self) -> bool {
        self.lock().can_ask
    }

    fn time(&self) -> Arc<dyn RecoveryTime> {
        match &self.lock().time {
            Some(time) => Arc::clone(time) as Arc<dyn RecoveryTime>,
            None => Arc::new(Unhurried),
        }
    }
}

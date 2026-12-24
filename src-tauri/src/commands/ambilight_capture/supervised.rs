//! The capture a worker holds for its whole life, above the platform captures behind it. For now it
//! opens one and passes it through.

use std::sync::Arc;
use std::time::Duration;

use super::slot::{LatestFrame, SessionWriter};
use super::target::{CaptureTarget, TargetCell};
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

/// What a worker asks of its capture, read again at every open.
#[derive(Clone, Debug)]
pub struct CapturePlan {
    pub target: Arc<TargetCell>,
    /// The shortest gap the system is asked to leave between two frames.
    pub interval: Duration,
}

/// One open, as the platform is asked for it.
#[derive(Clone, Debug)]
pub struct OpenOrder {
    pub target: CaptureTarget,
    pub interval: Duration,
}

/// Opens one capture on one display: the platform's own, or a test's script.
pub trait OpenCapture: Send + Sync {
    /// `frames` is this capture's alone: it publishes and fails there from its own thread.
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError>;
}

// Each platform opens one of the two, and holds a pushed one only to drop it.
#[allow(dead_code)]
pub enum OpenedCapture {
    /// The system brings frames, through the writer the open was given.
    Pushed(Box<dyn CaptureSession>),
    /// Every read grabs one, on the reader's thread.
    Pulled(Box<dyn AmbilightFrameSource>),
}

/// A running capture that pushes its frames. Dropping it ends it, and never waits for the end.
pub trait CaptureSession: Send {}

pub(super) struct SupervisedSource {
    frames: Arc<LatestFrame>,
    capture: OpenedCapture,
}

impl SupervisedSource {
    pub(super) fn open(
        opener: &Arc<dyn OpenCapture>,
        plan: &CapturePlan,
    ) -> Result<Self, AmbilightCaptureError> {
        let frames = LatestFrame::new();
        let (_, target) = plan.target.read();
        if target == CaptureTarget::Waiting {
            return Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
            ));
        }
        let order = OpenOrder {
            target,
            interval: plan.interval,
        };
        let capture = opener.open(&order, frames.begin_session())?;
        Ok(Self { frames, capture })
    }
}

impl AmbilightFrameSource for SupervisedSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        match &mut self.capture {
            OpenedCapture::Pushed(_) => self.frames.latest(),
            OpenedCapture::Pulled(source) => source.capture_frame(),
        }
    }

    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        match &self.capture {
            OpenedCapture::Pushed(_) => Some(Arc::clone(&self.frames)),
            OpenedCapture::Pulled(_) => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::super::scripted::ScriptedCapture;
    use super::super::target::NativeDisplay;
    use super::*;

    const INTERVAL: Duration = Duration::from_millis(33);

    fn grey(level: u8) -> CapturedFrame {
        CapturedFrame::new(1, 1, vec![[level; 3]])
    }

    fn open(
        platform: &Arc<ScriptedCapture>,
        target: CaptureTarget,
    ) -> Result<SupervisedSource, AmbilightCaptureError> {
        let opener: Arc<dyn OpenCapture> = platform.clone();
        SupervisedSource::open(
            &opener,
            &CapturePlan {
                target: TargetCell::new(target),
                interval: INTERVAL,
            },
        )
    }

    fn level(source: &mut SupervisedSource) -> Result<u8, AmbilightCaptureError> {
        source.capture_frame().map(|frame| frame.pixels_rgb[0][0])
    }

    #[test]
    fn a_pushed_capture_reaches_the_reader_through_the_one_slot() {
        let platform = ScriptedCapture::pushing(|| grey(1));
        let mut source = open(&platform, CaptureTarget::Saved(None)).expect("opens");
        let slot = source.frame_signal().expect("a pushed capture has a slot");
        assert_eq!(level(&mut source), Ok(1));

        platform.newest_session().publish(grey(2));
        assert_eq!(level(&mut source), Ok(2));

        let gone = AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND");
        platform.newest_session().fail(gone.clone());
        assert_eq!(level(&mut source), Err(gone));
        assert!(slot.failed());

        assert_eq!(platform.running(), 1);
        drop(source);
        assert_eq!(platform.running(), 0);
    }

    #[test]
    fn a_pulled_capture_is_read_for_every_frame_and_wakes_nobody() {
        struct Grabs(u8);
        impl AmbilightFrameSource for Grabs {
            fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
                self.0 += 1;
                Ok(Arc::new(grey(self.0)))
            }
        }
        let platform = ScriptedCapture::pulling(|| Box::new(Grabs(0)));
        let mut source = open(&platform, CaptureTarget::Saved(None)).expect("opens");
        assert!(source.frame_signal().is_none());
        assert_eq!((level(&mut source), level(&mut source)), (Ok(1), Ok(2)));
    }

    #[test]
    fn the_platform_is_asked_for_the_target_and_its_refusal_is_the_answer() {
        let platform = ScriptedCapture::pushing(|| grey(1));
        let tv = NativeDisplay::Monitor(7);
        let chosen = CaptureTarget::Chosen {
            key: "tv".into(),
            native: tv.clone(),
        };
        open(&platform, chosen.clone()).expect("opens");
        assert_eq!(platform.asked(), [(chosen.clone(), INTERVAL)]);

        platform.unplug(tv.clone());
        let refused = |platform| open(platform, chosen.clone()).err();
        assert_eq!(
            refused(&platform),
            Some(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"
            ))
        );
        platform.plug(&tv);
        platform.refuse(Some("AMBILIGHT_CAPTURE_SESSION_START_FAILED"));
        assert_eq!(
            refused(&platform),
            Some(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_SESSION_START_FAILED"
            ))
        );
        assert_eq!(platform.asked().len(), 3);
    }

    #[test]
    fn a_capture_told_to_wait_never_reaches_the_platform() {
        let platform = ScriptedCapture::pushing(|| grey(1));
        assert!(open(&platform, CaptureTarget::Waiting).is_err());
        assert!(platform.asked().is_empty());
    }

    #[test]
    fn a_script_can_hold_an_open_until_it_is_let_go() {
        let platform = ScriptedCapture::pushing(|| grey(1));
        let opens = platform.hold_opens();
        let opening = Arc::clone(&platform);
        let start = std::thread::spawn(move || {
            open(&opening, CaptureTarget::Saved(None)).map(|mut source| level(&mut source))
        });
        opens.entered.recv().expect("the open is under way");
        assert_eq!(platform.running(), 0);
        opens.go_on.send(()).expect("the open waits");
        assert_eq!(start.join().expect("no panic"), Ok(Ok(1)));
    }
}

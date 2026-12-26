//! Screen capture: the frame, the source trait, and the factory that opens
//! one for the platform.
//!
//! - `target` — which display a capture is told to open
//! - `supervised` — the capture a worker holds, above the platform's
//! - `open_windows`, `open_macos`, `open_linux` — the capture itself;
//!   `start_order` holds the settings a Windows one starts with,
//!   `hdr_windows` what its display is in
//! - `reduce`, `reduce_windows`, `grab_linux` — a native frame made small
//! - `slot` — where a callback leaves its newest frame
//! - `borders`, `picture_black` — what a picture shows

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

pub(crate) mod borders;
#[cfg(target_os = "linux")]
mod grab_linux;
#[cfg(target_os = "windows")]
mod hdr_windows;
#[cfg(target_os = "linux")]
mod open_linux;
#[cfg(target_os = "macos")]
mod open_macos;
#[cfg(target_os = "windows")]
mod open_windows;
pub(crate) mod picture_black;
mod reduce;
#[cfg(target_os = "windows")]
mod reduce_windows;
#[cfg(test)]
pub(crate) mod scripted;
pub(crate) mod slot;
#[cfg(any(target_os = "windows", test))]
mod start_order;
pub(crate) mod supervised;
pub(crate) mod target;

pub use borders::{detect_black_borders, BlackBorderInsets, BLACK_BORDER_THRESHOLD};
#[cfg(target_os = "linux")]
use open_linux as platform;
#[cfg(target_os = "macos")]
use open_macos as platform;
#[cfg(target_os = "windows")]
use open_windows as platform;
#[cfg(target_os = "macos")]
use reduce::MAX_CAPTURE_DIM;
#[cfg(test)]
pub(crate) use slot::SessionWriter;
pub use slot::{LatestFrame, Seen, WorkerWake};
#[cfg(test)]
pub(crate) use start_order::{refused_settings_are_known, start_with_a_refusal};

use supervised::SupervisedSource;
pub use supervised::{CapturePlan, OpenCapture};
pub use target::{CaptureTarget, TargetCell};

/// Reasons the shared code or more than one file here knows a capture by (`AMBILIGHT_CAPTURE_REASON`
/// in `capture.ts`).
pub(crate) mod reasons {
    /// The system refuses this app a capture; no other start setting changes that. Windows.
    pub(crate) const ACCESS_REFUSED: &str = "AMBILIGHT_CAPTURE_ACCESS_REFUSED";
    /// The graphics device went: a driver update or reset. Windows.
    #[cfg_attr(not(target_os = "windows"), allow(dead_code))]
    pub(crate) const DEVICE_LOST: &str = "AMBILIGHT_CAPTURE_DEVICE_LOST";
    /// The system ended a running stream.
    #[cfg_attr(not(any(target_os = "windows", target_os = "macos")), allow(dead_code))]
    pub(crate) const STREAM_STOPPED: &str = "AMBILIGHT_CAPTURE_STREAM_STOPPED";
    /// The user pressed Stop in the system's own capture menu. macOS.
    pub(crate) const STOPPED_BY_USER: &str = "AMBILIGHT_CAPTURE_STOPPED_BY_USER";
}

static NEXT_FRAME_SEQ: AtomicU64 = AtomicU64::new(1);

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CapturedFrame {
    pub width: u32,
    pub height: u32,
    pub pixels_rgb: Vec<[u8; 3]>,
    /// Unique per captured frame and kept by a clone, so a source handing out
    /// the same frame twice is recognisable. Never 0.
    pub seq: u64,
    pub captured_at: Instant,
    /// Shown in place of a capture that has nothing to show, so it counts as no capture: not in the
    /// frame rate, not in the history, not as a picture that reads black.
    pub held: bool,
}

impl CapturedFrame {
    pub fn new(width: u32, height: u32, pixels_rgb: Vec<[u8; 3]>) -> Self {
        Self {
            width,
            height,
            pixels_rgb,
            seq: NEXT_FRAME_SEQ.fetch_add(1, Ordering::Relaxed),
            captured_at: Instant::now(),
            held: false,
        }
    }

    /// The same pixels as a new frame: a fresh `seq` and capture time, for a
    /// source that reuses its buffer instead of allocating one per frame.
    pub(crate) fn restamp(&mut self) {
        self.seq = NEXT_FRAME_SEQ.fetch_add(1, Ordering::Relaxed);
        self.captured_at = Instant::now();
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum AmbilightCaptureError {
    /// No frame to hand out: none has arrived yet, or macOS stopped the
    /// stream (a display gone, a permission revoked). Linux's
    /// xcap branch currently constructs only `InvalidFrame`, so the
    /// variant is forward-looking there — keep allow(dead_code)
    /// unconditional rather than a per-platform cfg matrix that drifts
    /// every time a backend lands.
    #[allow(dead_code)]
    FrameUnavailable,
    InvalidFrame(&'static str),
}

impl AmbilightCaptureError {
    pub fn as_reason(&self) -> String {
        match self {
            Self::FrameUnavailable => "AMBILIGHT_CAPTURE_FRAME_UNAVAILABLE".to_string(),
            Self::InvalidFrame(code) => code.to_string(),
        }
    }
}

/// How a source is doing, for who watches it: a failed read says only that there is no picture.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum SourceState {
    #[default]
    Live,
    /// Its capture stopped and it is trying to bring it back.
    Retrying,
    /// The display it was told to show is not there. No failure: nothing is opened until it is back.
    WaitsForDisplay {
        /// The last picture has faded by now.
        dark: bool,
    },
    /// Only the user can bring it back.
    NeedsUser,
}

pub trait AmbilightFrameSource: Send {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError>;

    /// `Some` when the OS pushes frames into the source, so the worker can
    /// sleep until one arrives. `None` is a pull source: every call captures,
    /// and the worker paces the calls.
    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        None
    }

    fn state(&self) -> SourceState {
        SourceState::Live
    }

    /// The user asks for a capture that stopped. `true` when the source brings it back itself, so
    /// the worker can stay.
    fn retry_now(&self) -> bool {
        false
    }

    /// Once a second, from the worker.
    fn tick(&mut self) {}
}

/// Called when the user is back from sleep, a lock or a dark display: a setting
/// Windows refused at an earlier start is asked for again, so one hiccup does
/// not keep the coloured frame on until the app is restarted.
pub(crate) fn forget_refused_settings() {
    #[cfg(any(target_os = "windows", test))]
    start_order::SETTLED.forget();
}

/// 20 Hz: the Hue streaming floor, and what capture ran at before the rate
/// followed the output plan.
pub const DEFAULT_CAPTURE_INTERVAL: Duration = Duration::from_millis(50);

/// This system's way to open a capture.
pub fn platform_capture() -> Arc<dyn OpenCapture> {
    Arc::new(platform::PlatformCapture)
}

/// The capture a worker is given, whatever `opener` opens behind it.
pub fn open_live_source(
    opener: &Arc<dyn OpenCapture>,
    plan: &CapturePlan,
) -> Result<Box<dyn AmbilightFrameSource>, AmbilightCaptureError> {
    SupervisedSource::open(opener, plan)
        .map(|source| Box::new(source) as Box<dyn AmbilightFrameSource>)
}

/// The main display at the default rate, on this system's own capture.
// Read by a debug build's capture probe alone.
#[cfg_attr(not(debug_assertions), allow(dead_code))]
pub fn create_live_frame_source() -> Result<Box<dyn AmbilightFrameSource>, AmbilightCaptureError> {
    open_live_source(
        &platform_capture(),
        &CapturePlan {
            target: TargetCell::new(CaptureTarget::Saved(None)),
            interval: DEFAULT_CAPTURE_INTERVAL,
        },
    )
}

// ---------------------------------------------------------------------------
// The app's own windows and the capture
// ---------------------------------------------------------------------------

/// Keep every window of this app out of the live capture, or let them back
/// in. On while something is set on the screen, so the veil over the picture never
/// reaches the lights. Only macOS filters by application; Windows
/// keeps the overlay out per window (`on_screen::exclusion`), and Linux
/// cannot.
pub fn set_own_windows_excluded(excluded: bool) {
    #[cfg(target_os = "macos")]
    platform::set_own_windows_excluded(excluded);
    #[cfg(not(target_os = "macos"))]
    let _ = excluded;
}

/// The one window of this app the capture still sees while the app is left
/// out: its own picture, which Ambilight is there to follow. A window
/// number (`CGWindowID`); the window must be on screen, or ScreenCaptureKit
/// does not list it. macOS only — elsewhere nothing leaves the app out.
pub fn set_capture_excepted_window(window: Option<u32>) {
    #[cfg(target_os = "macos")]
    platform::set_capture_excepted_window(window);
    #[cfg(not(target_os = "macos"))]
    let _ = window;
}

/// The processor's share of making a native frame small, for the bench.
#[cfg(test)]
pub(crate) fn reduce_native_frame(rgba: &[u8], width: u32, height: u32) -> CapturedFrame {
    let picture = reduce::NativePicture {
        bytes: rgba,
        width,
        height,
        pitch: width as usize * 4,
        blue_first: false,
    };
    let frame = reduce::Reducer::default().reduce(&picture, std::time::Instant::now());
    CapturedFrame::clone(&frame.expect("a whole frame"))
}

#[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
mod platform {
    use super::slot::SessionWriter;
    use super::supervised::{OpenCapture, OpenOrder, OpenedCapture};
    use super::AmbilightCaptureError;

    pub(super) struct PlatformCapture;

    impl OpenCapture for PlatformCapture {
        fn open(
            &self,
            _order: &OpenOrder,
            _frames: SessionWriter,
        ) -> Result<OpenedCapture, AmbilightCaptureError> {
            Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM",
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    use super::{create_live_frame_source, AmbilightCaptureError};

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    #[test]
    fn live_source_factory_returns_coded_unsupported_error_on_unsupported_platform() {
        let error = match create_live_frame_source() {
            Ok(_) => panic!("unsupported platform live source should fail"),
            Err(error) => error,
        };

        assert_eq!(
            error,
            AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM")
        );
        assert_eq!(
            error.as_reason(),
            "AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM".to_string()
        );
    }
}

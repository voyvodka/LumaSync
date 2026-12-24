//! One X11 grab per call.

use std::sync::Arc;
use std::time::{Duration, Instant};

use xcap::Monitor;

use super::reduce::{NativePicture, Reducer};
use super::slot::SessionWriter;
use super::supervised::OpenedCapture;
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

/// The worker fetches at the rate the plan asks for, so the interval and the writer stay unused.
pub(super) fn start_grabbing(
    monitor: Monitor,
    _interval: Duration,
    _frames: SessionWriter,
) -> Result<OpenedCapture, AmbilightCaptureError> {
    Ok(OpenedCapture::Pulled(Box::new(LinuxFrameSource {
        monitor,
        reducer: Reducer::default(),
    })))
}

/// Pull-mode frame source. xcap does not expose a streaming/callback
/// API on Linux (X11 / Wayland share the same blocking
/// `capture_image` surface), so each `capture_frame` call performs a
/// fresh xrandr-driven grab. The ambilight worker paces calls at the
/// output plan's capture rate, the same rate macOS and Windows are asked
/// for.
///
/// X11 is the supported configuration. xcap auto-detects Wayland and
/// falls through to PipeWire / xdg-desktop-portal underneath; we do not
/// block that and make no promises about it. No release is named here on
/// purpose — see `docs/architecture/capture-and-pipeline.md`.
struct LinuxFrameSource {
    monitor: Monitor,
    reducer: Reducer,
}

impl AmbilightFrameSource for LinuxFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        // Before the grab, which copies the whole screen: that is part of how old the picture is.
        let captured_at = Instant::now();
        let image = self.monitor.capture_image().map_err(|_| {
            AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED")
        })?;

        self.reducer
            .reduce(
                &NativePicture {
                    bytes: image.as_raw(),
                    width: image.width(),
                    height: image.height(),
                    pitch: image.width() as usize * 4,
                },
                captured_at,
            )
            .map_err(AmbilightCaptureError::InvalidFrame)
    }
}

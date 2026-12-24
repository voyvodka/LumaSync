//! One X11 grab per call.

use std::sync::Arc;

use xcap::Monitor;

use super::reduce::frame_from_rgba;
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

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
pub(super) struct LinuxFrameSource {
    pub(super) monitor: Monitor,
    pub(super) logged_downscale: Option<(u32, u32)>,
}

impl AmbilightFrameSource for LinuxFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        let image = self.monitor.capture_image().map_err(|_| {
            AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED")
        })?;

        let width = image.width();
        let height = image.height();

        if width == 0 || height == 0 {
            return Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_PIXEL_BUFFER_INVALID",
            ));
        }

        frame_from_rgba(image.as_raw(), width, height, &mut self.logged_downscale)
            .map(Arc::new)
            .map_err(AmbilightCaptureError::InvalidFrame)
    }
}

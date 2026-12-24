//! Finds the monitor a Linux capture grabs.

use xcap::Monitor;

use super::grab_linux::LinuxFrameSource;
use super::target::{select_named_monitor, DisplayCandidate};
use super::{AmbilightCaptureError, AmbilightFrameSource};

/// Resolve an `xcap::Monitor` for the requested capture display.
///
/// `DisplayInfoPayload.id` on Linux is `"<name>:<x>:<y>"` where `name` is
/// the xrandr output name (e.g. `"HDMI-1"`, `"eDP-1"`) returned by both
/// Tauri's `available_monitors()` and `xcap::Monitor::name()` — both
/// resolve through libxcb/RandR so the values match.
fn resolve_monitor(display_id: Option<&str>) -> Result<Monitor, AmbilightCaptureError> {
    let monitors = Monitor::all()
        .map_err(|_| AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"))?;
    select_named_monitor(monitors, display_id, |monitor| DisplayCandidate {
        id: monitor.name().unwrap_or_default(),
        is_primary: monitor.is_primary().unwrap_or(false),
    })
}

pub(super) fn create_live_frame_source(
    display_id: Option<&str>,
    _interval: std::time::Duration,
) -> Result<Box<dyn AmbilightFrameSource>, AmbilightCaptureError> {
    let monitor = resolve_monitor(display_id)?;
    Ok(Box::new(LinuxFrameSource {
        monitor,
        logged_downscale: None,
    }))
}

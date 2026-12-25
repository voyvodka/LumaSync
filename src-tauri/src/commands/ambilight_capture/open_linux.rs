//! Finds the monitor a Linux capture grabs.

use xcap::Monitor;

use super::grab_linux::start_grabbing;
use super::slot::SessionWriter;
use super::supervised::{OpenCapture, OpenOrder, OpenedCapture};
use super::target::{select_named_monitor, CaptureTarget, DisplayCandidate, NativeDisplay};
use super::AmbilightCaptureError;

/// Resolve an `xcap::Monitor` for the requested capture display.
///
/// `DisplayInfoPayload.id` on Linux is `"<name>:<x>:<y>"` where `name` is
/// the xrandr output name (e.g. `"HDMI-1"`, `"eDP-1"`) returned by both
/// Tauri's `available_monitors()` and `xcap::Monitor::name()` — both
/// resolve through libxcb/RandR so the values match.
fn resolve_monitor(target: &CaptureTarget) -> Result<Monitor, AmbilightCaptureError> {
    let not_found = || AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND");
    let monitors = Monitor::all().map_err(|_| not_found())?;
    match target {
        CaptureTarget::Saved(id) => {
            select_named_monitor(monitors, id.as_deref(), |monitor| DisplayCandidate {
                id: monitor.name().unwrap_or_default(),
                is_primary: monitor.is_primary().unwrap_or(false),
            })
        }
        CaptureTarget::FollowMain(NativeDisplay::Output(name))
        | CaptureTarget::Chosen {
            native: NativeDisplay::Output(name),
            ..
        }
        | CaptureTarget::StandIn {
            native: NativeDisplay::Output(name),
            ..
        } => monitors
            .into_iter()
            .find(|monitor| monitor.name().is_ok_and(|found| found == *name))
            .ok_or_else(not_found),
        _ => Err(not_found()),
    }
}

pub(super) struct PlatformCapture;

impl OpenCapture for PlatformCapture {
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        start_grabbing(resolve_monitor(&order.target)?, order.interval, frames)
    }

    fn is_pulled(&self) -> bool {
        true
    }
}

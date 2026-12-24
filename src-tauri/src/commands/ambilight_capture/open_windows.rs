//! Opens a Windows Graphics Capture session on a display.

use std::sync::Arc;
use std::time::Duration;

use windows_capture::capture::{
    CaptureControl, GraphicsCaptureApiError, GraphicsCaptureApiHandler,
};
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{
    Error as CaptureApiError, GraphicsCaptureApi, InternalCaptureControl,
};
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};

use super::reduce_windows::reduced_frame;
use super::slot::LatestFrame;
use super::start_order::{
    is_device_loss, left_out, start_in_order, LeftOut, Refusal, StartSettings, SETTLED,
};
use super::target::{select_named_monitor, DisplayCandidate};
use super::{AmbilightCaptureError, AmbilightFrameSource, CapturedFrame};

type SharedFrame = Arc<LatestFrame>;

/// Resolve a `Monitor` for the requested capture display.
///
/// The stable id baked into `DisplayInfoPayload.id` on Windows is
/// `"<device_name>:<x>:<y>"` where `device_name` is the OS form
/// `\\.\DISPLAY<N>` returned by both Tauri's monitor API and
/// `windows-capture::Monitor::device_name`. Windows guarantees it is
/// unique across active displays, so it suffices without the position,
/// which `Monitor` does not expose.
fn resolve_monitor(display_id: Option<&str>) -> Result<Monitor, AmbilightCaptureError> {
    let monitors = Monitor::enumerate()
        .map_err(|_| AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"))?;
    let primary = Monitor::primary()
        .ok()
        .and_then(|monitor| monitor.device_name().ok());
    select_named_monitor(monitors, display_id, |monitor| {
        let id = monitor.device_name().unwrap_or_default();
        DisplayCandidate {
            is_primary: primary.as_deref() == Some(id.as_str()),
            id,
        }
    })
}

pub(super) fn create_live_frame_source(
    display_id: Option<&str>,
    interval: Duration,
) -> Result<Box<dyn AmbilightFrameSource>, AmbilightCaptureError> {
    let latest_frame = LatestFrame::new();
    let monitor = resolve_monitor(display_id)?;
    // The rate the output plan asks for (20 or 30 Hz), same as macOS.
    //
    // `Default` leaves the WGC interval alone, which means `on_frame_arrived`
    // fires at the compositor's rate — 60, 144, 240 Hz — and every one of
    // those calls allocates a staging texture and does a full-resolution
    // GPU-to-CPU `CopyResource`. The worker paces what we
    // *consume*, not what Windows *produces*, so that cost never appeared in
    // the frame budget while being by far the largest thing in it. On a
    // 144 Hz display this is roughly a sevenfold reduction in readback for
    // byte-identical output.
    let start = |settings: StartSettings| {
        WindowsLiveCaptureHandler::start_free_threaded(Settings::new(
            monitor,
            CursorCaptureSettings::Default,
            if settings.borderless {
                DrawBorderSettings::WithoutBorder
            } else {
                DrawBorderSettings::Default
            },
            SecondaryWindowSettings::Default,
            if settings.paced {
                MinimumUpdateIntervalSettings::Custom(interval)
            } else {
                MinimumUpdateIntervalSettings::Default
            },
            DirtyRegionSettings::Default,
            ColorFormat::Rgba8,
            Arc::clone(&latest_frame),
        ))
        .inspect_err(|error| {
            log::warn!("[ambilight-capture/windows] start with {settings:?} refused: {error}");
        })
    };

    let supported = StartSettings {
        borderless: GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false),
        paced: GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false),
    };
    let (capture_control, settings) =
        start_in_order(&SETTLED, supported, start_refusal, start).map_err(map_start_error)?;
    // A build denying the Borderless access windows-capture never requests keeps the frame
    // without an error. See docs/architecture/capture-and-pipeline.md.
    match left_out(supported.borderless, settings.borderless) {
        Some(LeftOut::Unsupported) => log::warn!(
            "[ambilight-capture/windows] this build cannot drop the capture frame; capturing with it"
        ),
        Some(LeftOut::Refused) => log::warn!(
            "[ambilight-capture/windows] Windows refused to drop the capture frame; capturing with it"
        ),
        None => {}
    }
    match left_out(supported.paced, settings.paced) {
        Some(LeftOut::Unsupported) => log::info!(
            "[ambilight-capture/windows] this build cannot pace a capture; frames come at the screen's rate"
        ),
        Some(LeftOut::Refused) => log::warn!(
            "[ambilight-capture/windows] Windows refused to pace the capture; frames come at the screen's rate"
        ),
        None => {}
    }

    Ok(Box::new(WindowsLiveFrameSource {
        latest_frame,
        capture_control: Some(capture_control),
    }))
}

fn start_refusal(error: &GraphicsCaptureApiError<&'static str>) -> Refusal {
    let GraphicsCaptureApiError::GraphicsCaptureApiError(session) = error else {
        return Refusal::Final;
    };
    match session {
        CaptureApiError::BorderConfigUnsupported => Refusal::Borderless,
        CaptureApiError::MinimumUpdateIntervalUnsupported => Refusal::Pacing,
        // The frame pool, the session and both settings all fail as this one.
        CaptureApiError::WindowsError(error) if !is_device_loss(error.code().0) => Refusal::Unnamed,
        _ => Refusal::Final,
    }
}

fn map_start_error(error: GraphicsCaptureApiError<&'static str>) -> AmbilightCaptureError {
    let code = match error {
        GraphicsCaptureApiError::FailedToJoinThread => "AMBILIGHT_CAPTURE_THREAD_JOIN_FAILED",
        GraphicsCaptureApiError::FailedToInitWinRT => "AMBILIGHT_CAPTURE_WINRT_INIT_FAILED",
        GraphicsCaptureApiError::FailedToCreateDispatcherQueueController => {
            "AMBILIGHT_CAPTURE_DISPATCHER_INIT_FAILED"
        }
        GraphicsCaptureApiError::FailedToShutdownDispatcherQueue => {
            "AMBILIGHT_CAPTURE_DISPATCHER_SHUTDOWN_FAILED"
        }
        GraphicsCaptureApiError::FailedToSetDispatcherQueueCompletedHandler => {
            "AMBILIGHT_CAPTURE_DISPATCHER_CALLBACK_FAILED"
        }
        GraphicsCaptureApiError::ItemConvertFailed => "AMBILIGHT_CAPTURE_ITEM_CONVERSION_FAILED",
        GraphicsCaptureApiError::DirectXError(_) => "AMBILIGHT_CAPTURE_D3D_INIT_FAILED",
        GraphicsCaptureApiError::GraphicsCaptureApiError(_) => {
            "AMBILIGHT_CAPTURE_SESSION_START_FAILED"
        }
        GraphicsCaptureApiError::FailedToRunMessageLoop => "AMBILIGHT_CAPTURE_MESSAGE_LOOP_FAILED",
        GraphicsCaptureApiError::FailedToStartCaptureThread => {
            "AMBILIGHT_CAPTURE_THREAD_START_FAILED"
        }
        GraphicsCaptureApiError::NewHandlerError(code)
        | GraphicsCaptureApiError::FrameHandlerError(code) => code,
    };

    AmbilightCaptureError::InvalidFrame(code)
}

struct WindowsLiveFrameSource {
    latest_frame: SharedFrame,
    capture_control: Option<CaptureControl<WindowsLiveCaptureHandler, &'static str>>,
}

impl Drop for WindowsLiveFrameSource {
    fn drop(&mut self) {
        // stop() joins the WGC thread; detach so this Drop stays
        // non-blocking. See docs/architecture/capture-and-pipeline.md.
        if let Some(capture_control) = self.capture_control.take() {
            let _ = std::thread::Builder::new()
                .name("wgc-stop".into())
                .spawn(move || {
                    let _ = capture_control.stop();
                });
        }
    }
}

impl AmbilightFrameSource for WindowsLiveFrameSource {
    fn capture_frame(&mut self) -> Result<Arc<CapturedFrame>, AmbilightCaptureError> {
        self.latest_frame.latest()
    }

    fn frame_signal(&self) -> Option<Arc<LatestFrame>> {
        Some(Arc::clone(&self.latest_frame))
    }
}

struct WindowsLiveCaptureHandler {
    latest_frame: SharedFrame,
    logged_downscale: Option<(u32, u32)>,
}

impl WindowsLiveCaptureHandler {
    fn publish_frame(&mut self, frame: &mut Frame) -> Result<(), &'static str> {
        let frame = reduced_frame(frame, &mut self.logged_downscale)?;
        self.latest_frame.publish(frame);
        Ok(())
    }
}

impl GraphicsCaptureApiHandler for WindowsLiveCaptureHandler {
    type Flags = SharedFrame;
    type Error = &'static str;

    fn new(ctx: windows_capture::capture::Context<Self::Flags>) -> Result<Self, Self::Error> {
        Ok(Self {
            latest_frame: ctx.flags,
            logged_downscale: None,
        })
    }

    /// An `Err` ends the capture thread, and `windows-capture` hands it back
    /// only from a join, so it is left in the slot for the worker.
    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let published = self.publish_frame(frame);
        if let Err(code) = published {
            self.latest_frame
                .fail(AmbilightCaptureError::InvalidFrame(code));
        }
        published
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        log::warn!("[ambilight-capture/windows] the captured display closed");
        self.latest_frame.fail(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        ));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use windows_capture::settings::GraphicsCaptureItemType;

    use super::*;

    #[test]
    fn a_refused_setting_is_told_from_a_refused_display() {
        let session =
            |error| start_refusal(&GraphicsCaptureApiError::GraphicsCaptureApiError(error));
        assert_eq!(
            session(CaptureApiError::BorderConfigUnsupported),
            Refusal::Borderless
        );
        assert_eq!(
            session(CaptureApiError::MinimumUpdateIntervalUnsupported),
            Refusal::Pacing
        );
        assert_eq!(session(CaptureApiError::Unsupported), Refusal::Final);
        assert_eq!(
            start_refusal(&GraphicsCaptureApiError::ItemConvertFailed),
            Refusal::Final
        );
        // A real Windows error, from a display handle that names nothing.
        let nowhere: Result<GraphicsCaptureItemType, _> =
            Monitor::from_raw_hmonitor(std::ptr::without_provenance_mut(1)).try_into();
        let Err(error) = nowhere else {
            panic!("a display handle that names nothing was accepted");
        };
        assert_eq!(
            session(CaptureApiError::WindowsError(error)),
            Refusal::Unnamed
        );
    }

    #[test]
    fn a_closed_display_fails_the_frame_slot() {
        let latest_frame = LatestFrame::new();
        latest_frame.publish(CapturedFrame::new(1, 1, vec![[1, 2, 3]]));
        let mut handler = WindowsLiveCaptureHandler {
            latest_frame: Arc::clone(&latest_frame),
            logged_downscale: None,
        };

        handler.on_closed().expect("closing is not an error");

        assert_eq!(
            latest_frame.latest(),
            Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"
            ))
        );
    }
}

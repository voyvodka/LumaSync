//! Opens a Windows Graphics Capture session on a display.

use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Arc, OnceLock};

use windows::Win32::Graphics::Direct3D11::ID3D11Device;
use windows_capture::capture::{
    CaptureControl, GraphicsCaptureApiError, GraphicsCaptureApiHandler,
};
use windows_capture::d3d11::Error as DeviceError;
use windows_capture::frame::Frame;
use windows_capture::graphics_capture_api::{
    Error as CaptureApiError, GraphicsCaptureApi, InternalCaptureControl,
};
use windows_capture::monitor::Monitor;
use windows_capture::settings::{
    ColorFormat, CursorCaptureSettings, DirtyRegionSettings, DrawBorderSettings,
    GraphicsCaptureItemType, MinimumUpdateIntervalSettings, SecondaryWindowSettings, Settings,
};
use windows_sys::Win32::Graphics::Gdi::{GetMonitorInfoW, MONITORINFO};

use super::hdr_windows::{Change, HdrWatch};
use super::reduce_windows::{FrameReducer, ReducerHandle};
use super::slot::SessionWriter;
use super::start_order::{
    is_device_loss, left_out, start_in_order, LeftOut, Refusal, StartSettings, SETTLED,
};
use super::supervised::{CaptureSession, OpenCapture, OpenOrder, OpenedCapture, StartedBy};
use super::target::{select_named_monitor, CaptureTarget, DisplayCandidate, NativeDisplay};
use super::{reasons, AmbilightCaptureError};
use crate::commands::on_screen::exclusion::windows_build;

fn monitor_of(target: &CaptureTarget) -> Result<Monitor, AmbilightCaptureError> {
    match target {
        CaptureTarget::Saved(id) => resolve_monitor(id.as_deref()),
        CaptureTarget::FollowMain(NativeDisplay::Monitor(handle))
        | CaptureTarget::Chosen {
            native: NativeDisplay::Monitor(handle),
            ..
        }
        | CaptureTarget::StandIn {
            native: NativeDisplay::Monitor(handle),
            ..
        } => Ok(Monitor::from_raw_hmonitor(
            std::ptr::with_exposed_provenance_mut(handle.cast_unsigned()),
        )),
        _ => Err(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        )),
    }
}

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

pub(super) struct PlatformCapture;

impl OpenCapture for PlatformCapture {
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        start_session(order, &frames).map(|session| OpenedCapture::Pushed(Box::new(session)))
    }
}

fn start_session(
    order: &OpenOrder,
    frames: &SessionWriter,
) -> Result<WindowsCaptureSession, AmbilightCaptureError> {
    let monitor = monitor_of(&order.target)?;
    let hdr = HdrWatch::of(monitor.as_raw_hmonitor() as isize);
    let size = size_of_display(monitor);
    // The rate the output plan asks for (20 or 30 Hz), same as macOS.
    //
    // `Default` leaves the WGC interval alone, which means `on_frame_arrived`
    // fires at the compositor's rate — 60, 144, 240 Hz. Where the setting is
    // missing, `FrameReducer` copies one frame in each gap by itself, but every
    // call still wakes this thread.
    let start = |settings: StartSettings| {
        let white = hdr.white().filter(|_| settings.wide);
        let reducer = FrameReducer::new(frames.clone(), order.interval, white, &SETTLED);
        let handle = reducer.handle();
        let device = Arc::new(OnceLock::new());
        let refused = Arc::new(AtomicI32::new(0));
        let item = AskedMonitor {
            monitor,
            refused: Arc::clone(&refused),
        };
        WindowsLiveCaptureHandler::start_free_threaded(Settings::new(
            item,
            if settings.pointerless {
                CursorCaptureSettings::WithoutCursor
            } else {
                CursorCaptureSettings::Default
            },
            if settings.borderless {
                DrawBorderSettings::WithoutBorder
            } else {
                DrawBorderSettings::Default
            },
            SecondaryWindowSettings::Default,
            if settings.paced {
                MinimumUpdateIntervalSettings::Custom(order.interval)
            } else {
                MinimumUpdateIntervalSettings::Default
            },
            DirtyRegionSettings::Default,
            if settings.wide {
                ColorFormat::Rgba16F
            } else {
                ColorFormat::Rgba8
            },
            HandlerParts {
                frames: frames.clone(),
                reducer,
                size,
                device: Arc::clone(&device),
            },
        ))
        .map(|control| (control, handle, device))
        .map_err(|error| StartError::new(error, refused.load(Ordering::SeqCst)))
        .inspect_err(|StartError { error, system }| {
            log::warn!(
                "[ambilight-capture/windows] start with {settings:?} refused: {error} ({:#010x}, build {})",
                system.unwrap_or_default(),
                windows_build()
            );
        })
    };

    let supported = StartSettings {
        borderless: GraphicsCaptureApi::is_border_settings_supported().unwrap_or(false),
        paced: GraphicsCaptureApi::is_minimum_update_interval_supported().unwrap_or(false),
        pointerless: GraphicsCaptureApi::is_cursor_settings_supported().unwrap_or(false),
        wide: hdr.white().is_some() && size.is_some(),
    };
    let ((capture_control, reducer, device), settings) = start_in_order(
        &SETTLED,
        supported,
        order.started_by == StartedBy::Unattended,
        StartError::refusal,
        start,
    )
    .map_err(|error| AmbilightCaptureError::InvalidFrame(error.reason()))?;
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
    if let Some(left_out) = left_out(supported.pointerless, settings.pointerless) {
        log::info!("[ambilight-capture/windows] the pointer stays in the picture: {left_out:?}");
    }
    if let Some(white) = hdr.white() {
        log::info!(
            "[ambilight-capture/windows] the display is in HDR, its white at {:.0} nits; captured in {}",
            white * 80.0,
            if settings.wide {
                "floating point"
            } else {
                "8 bits, so the lights are off in brightness and colour"
            }
        );
    }

    Ok(WindowsCaptureSession {
        capture_control: Some(capture_control),
        monitor,
        device,
        hdr,
        reducer,
        is_wide: settings.wide,
    })
}

fn size_of_display(monitor: Monitor) -> Option<(u32, u32)> {
    // SAFETY: fills the struct it is given; a handle that names no display any more fails it.
    let area = unsafe {
        let mut info: MONITORINFO = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<MONITORINFO>() as u32;
        (GetMonitorInfoW(monitor.as_raw_hmonitor(), &mut info) != 0).then_some(info.rcMonitor)
    }?;
    Some((
        area.right.abs_diff(area.left),
        area.bottom.abs_diff(area.top),
    ))
}

/// The display a start asks for. Keeps Windows' own answer when it hands none out:
/// `windows-capture` drops it, and a refused app, a display that has just gone and a real fault
/// would read the same.
struct AskedMonitor {
    monitor: Monitor,
    refused: Arc<AtomicI32>,
}

impl TryFrom<AskedMonitor> for GraphicsCaptureItemType {
    type Error = windows::core::Error;

    fn try_from(asked: AskedMonitor) -> Result<Self, Self::Error> {
        asked
            .monitor
            .try_into()
            .inspect_err(|error: &windows::core::Error| {
                asked.refused.store(error.code().0, Ordering::SeqCst);
            })
    }
}

/// `E_ACCESSDENIED`.
const ACCESS_DENIED: u32 = 0x8007_0005;
/// `E_INVALIDARG`, which is what a handle that names no display any more gets, and
/// `ERROR_INVALID_MONITOR_HANDLE`.
const NO_SUCH_DISPLAY: [u32; 2] = [0x8007_0057, 0x8007_05B5];

/// A failed start with the system's own number, where there is one.
struct StartError {
    error: GraphicsCaptureApiError<&'static str>,
    system: Option<i32>,
}

impl StartError {
    /// `refused`: what `AskedMonitor` was answered, 0 for nothing.
    fn new(error: GraphicsCaptureApiError<&'static str>, refused: i32) -> Self {
        let system = match &error {
            GraphicsCaptureApiError::ItemConvertFailed => Some(refused).filter(|&code| code != 0),
            GraphicsCaptureApiError::DirectXError(DeviceError::WindowsError(error))
            | GraphicsCaptureApiError::GraphicsCaptureApiError(CaptureApiError::WindowsError(
                error,
            )) => Some(error.code().0),
            _ => None,
        };
        Self { error, system }
    }

    fn device_lost(&self) -> bool {
        self.system.is_some_and(is_device_loss)
    }

    fn refusal(&self) -> Refusal {
        let session = match &self.error {
            GraphicsCaptureApiError::GraphicsCaptureApiError(session) => session,
            // `FrameReducer::prepare`, the one thing the handler can fail at.
            GraphicsCaptureApiError::NewHandlerError(code) if *code != reasons::DEVICE_LOST => {
                return Refusal::Wide;
            }
            _ => return Refusal::Final,
        };
        match session {
            CaptureApiError::BorderConfigUnsupported => Refusal::Borderless,
            CaptureApiError::MinimumUpdateIntervalUnsupported => Refusal::Pacing,
            CaptureApiError::CursorConfigUnsupported => Refusal::Pointer,
            // The frame pool, the session and the settings all fail as this one.
            CaptureApiError::WindowsError(_) if !self.device_lost() => Refusal::Unnamed,
            _ => Refusal::Final,
        }
    }

    fn reason(&self) -> &'static str {
        if self.device_lost() {
            return reasons::DEVICE_LOST;
        }
        match &self.error {
            GraphicsCaptureApiError::ItemConvertFailed => {
                match self.system.map(i32::cast_unsigned) {
                    Some(ACCESS_DENIED) => reasons::ACCESS_REFUSED,
                    Some(code) if NO_SUCH_DISPLAY.contains(&code) => {
                        "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"
                    }
                    _ => "AMBILIGHT_CAPTURE_ITEM_CONVERSION_FAILED",
                }
            }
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
            GraphicsCaptureApiError::DirectXError(_) => "AMBILIGHT_CAPTURE_D3D_INIT_FAILED",
            GraphicsCaptureApiError::GraphicsCaptureApiError(CaptureApiError::Unsupported) => {
                "AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM"
            }
            GraphicsCaptureApiError::GraphicsCaptureApiError(_) => {
                "AMBILIGHT_CAPTURE_SESSION_START_FAILED"
            }
            GraphicsCaptureApiError::FailedToRunMessageLoop => {
                "AMBILIGHT_CAPTURE_MESSAGE_LOOP_FAILED"
            }
            GraphicsCaptureApiError::FailedToStartCaptureThread => {
                "AMBILIGHT_CAPTURE_THREAD_START_FAILED"
            }
            GraphicsCaptureApiError::NewHandlerError(code)
            | GraphicsCaptureApiError::FrameHandlerError(code) => code,
        }
    }
}

struct WindowsCaptureSession {
    capture_control: Option<CaptureControl<WindowsLiveCaptureHandler, &'static str>>,
    monitor: Monitor,
    device: CaptureDevice,
    hdr: HdrWatch,
    reducer: ReducerHandle,
    is_wide: bool,
}

/// The graphics device of a capture, which it hands to its handler alone.
type CaptureDevice = Arc<OnceLock<ID3D11Device>>;

impl Drop for WindowsCaptureSession {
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

impl CaptureSession for WindowsCaptureSession {
    /// `windows-capture` hands an error that comes before the frame does back to Windows, which tells
    /// nobody: a lost graphics device then reads as a still screen, and so does an ended thread.
    fn ended(&mut self) -> Option<AmbilightCaptureError> {
        let lost = self.device.get().is_some_and(|device| {
            // SAFETY: a plain question to a device this session keeps alive.
            unsafe { device.GetDeviceRemovedReason() }
                .inspect_err(|error| {
                    log::warn!("[ambilight-capture/windows] the graphics device is gone: {error}");
                })
                .is_err()
        });
        if lost {
            return Some(AmbilightCaptureError::InvalidFrame(reasons::DEVICE_LOST));
        }
        self.capture_control
            .as_ref()
            .is_some_and(CaptureControl::is_finished)
            .then_some(AmbilightCaptureError::InvalidFrame(reasons::STREAM_STOPPED))
    }

    fn is_outdated(&mut self) -> bool {
        match self.hdr.look() {
            Some(Change::Mode) => {
                SETTLED.allow_wide();
                true
            }
            Some(Change::White(white)) => {
                if self.is_wide {
                    self.reducer.set_white(white);
                }
                false
            }
            None => false,
        }
    }

    /// One in floating point is not asked for again: a display in HDR would stay dark where 8 bits
    /// still light it.
    fn gave_nothing(&mut self) {
        if self.is_wide && !self.reducer.showed_wide() {
            log::warn!(
                "[ambilight-capture/windows] no picture came in floating point; captures are in 8 bits from here on"
            );
            SETTLED.refuse_wide();
        }
    }

    fn display_size(&self) -> Option<(u32, u32)> {
        size_of_display(self.monitor)
    }
}

struct HandlerParts {
    frames: SessionWriter,
    reducer: FrameReducer,
    size: Option<(u32, u32)>,
    device: CaptureDevice,
}

struct WindowsLiveCaptureHandler {
    frames: SessionWriter,
    reducer: FrameReducer,
}

impl GraphicsCaptureApiHandler for WindowsLiveCaptureHandler {
    type Flags = HandlerParts;
    type Error = &'static str;

    fn new(ctx: windows_capture::capture::Context<Self::Flags>) -> Result<Self, Self::Error> {
        let HandlerParts {
            frames,
            mut reducer,
            size,
            device,
        } = ctx.flags;
        if let Some(size) = size {
            reducer.prepare(&ctx.device, &ctx.device_context, size)?;
        }
        let _ = device.set(ctx.device);
        Ok(Self { reducer, frames })
    }

    /// An `Err` ends the capture thread, and `windows-capture` hands it back
    /// only from a join, so it is left in the slot for the worker.
    fn on_frame_arrived(
        &mut self,
        frame: &mut Frame,
        _capture_control: InternalCaptureControl,
    ) -> Result<(), Self::Error> {
        let taken = self.reducer.take(frame);
        if let Err(code) = taken {
            self.frames.fail(AmbilightCaptureError::InvalidFrame(code));
        }
        taken
    }

    fn on_closed(&mut self) -> Result<(), Self::Error> {
        log::warn!("[ambilight-capture/windows] the captured display closed");
        self.frames.fail(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        ));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::super::{CapturedFrame, LatestFrame};
    use super::*;

    #[test]
    fn a_display_is_opened_by_the_handle_it_is_given() {
        let native = NativeDisplay::Monitor(0x1234);
        for target in [
            CaptureTarget::FollowMain(native.clone()),
            CaptureTarget::Chosen {
                key: "tv".into(),
                native: native.clone(),
            },
            CaptureTarget::StandIn {
                missing: "tv".into(),
                native,
            },
        ] {
            let monitor = monitor_of(&target).expect("a handle needs no lookup");
            assert_eq!(monitor.as_raw_hmonitor().addr(), 0x1234, "{target:?}");
        }
        assert!(monitor_of(&CaptureTarget::Waiting).is_err());
    }

    type Failure = GraphicsCaptureApiError<&'static str>;

    fn windows_error(code: u32) -> windows::core::Error {
        windows::core::Error::from_hresult(windows::core::HRESULT(code.cast_signed()))
    }

    fn session(error: CaptureApiError) -> StartError {
        StartError::new(Failure::GraphicsCaptureApiError(error), 0)
    }

    #[test]
    fn a_refused_setting_is_told_from_a_refused_display() {
        let refusal = |error| session(error).refusal();
        assert_eq!(
            refusal(CaptureApiError::BorderConfigUnsupported),
            Refusal::Borderless
        );
        assert_eq!(
            refusal(CaptureApiError::MinimumUpdateIntervalUnsupported),
            Refusal::Pacing
        );
        assert_eq!(
            refusal(CaptureApiError::CursorConfigUnsupported),
            Refusal::Pointer
        );
        assert_eq!(refusal(CaptureApiError::Unsupported), Refusal::Final);
        assert_eq!(
            refusal(CaptureApiError::WindowsError(windows_error(0x8000_4005))),
            Refusal::Unnamed
        );
        assert_eq!(
            refusal(CaptureApiError::WindowsError(windows_error(0x887A_0005))),
            Refusal::Final
        );
        assert_eq!(
            StartError::new(Failure::ItemConvertFailed, ACCESS_DENIED.cast_signed()).refusal(),
            Refusal::Final
        );
        // The graphics card said no to an HDR picture, or was gone when it was asked.
        let handler = |code| StartError::new(Failure::NewHandlerError(code), 0).refusal();
        assert_eq!(
            handler("AMBILIGHT_CAPTURE_FRAME_BUFFER_FAILED"),
            Refusal::Wide
        );
        assert_eq!(handler(reasons::DEVICE_LOST), Refusal::Final);
    }

    #[test]
    fn each_failed_start_is_told_by_the_systems_own_number() {
        let item = |code: u32| StartError::new(Failure::ItemConvertFailed, code.cast_signed());
        let device = |code| {
            StartError::new(
                Failure::DirectXError(DeviceError::WindowsError(windows_error(code))),
                0,
            )
        };
        let in_session = |code| session(CaptureApiError::WindowsError(windows_error(code)));
        let rows = [
            (item(0x8007_0005), "AMBILIGHT_CAPTURE_ACCESS_REFUSED"),
            (item(0x8007_0057), "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"),
            (item(0x8007_05B5), "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"),
            (item(0x887A_0005), "AMBILIGHT_CAPTURE_DEVICE_LOST"),
            (
                item(0x8000_4005),
                "AMBILIGHT_CAPTURE_ITEM_CONVERSION_FAILED",
            ),
            (item(0), "AMBILIGHT_CAPTURE_ITEM_CONVERSION_FAILED"),
            (device(0x887A_0007), "AMBILIGHT_CAPTURE_DEVICE_LOST"),
            (device(0x8000_4005), "AMBILIGHT_CAPTURE_D3D_INIT_FAILED"),
            (in_session(0x887A_0006), "AMBILIGHT_CAPTURE_DEVICE_LOST"),
            (in_session(0x887A_0020), "AMBILIGHT_CAPTURE_DEVICE_LOST"),
            // Refused to one setting, not to the app.
            (
                in_session(0x8007_0005),
                "AMBILIGHT_CAPTURE_SESSION_START_FAILED",
            ),
            (
                session(CaptureApiError::Unsupported),
                "AMBILIGHT_CAPTURE_UNSUPPORTED_PLATFORM",
            ),
        ];
        for (error, reason) in rows {
            assert_eq!(
                error.reason(),
                reason,
                "{:?} {:#x?}",
                error.error,
                error.system
            );
        }
    }

    /// What Windows answers for a handle that names no display, through the wrapper the library is
    /// handed.
    #[test]
    fn a_display_that_is_gone_is_told_by_windows_itself() {
        let refused = Arc::new(AtomicI32::new(0));
        let nowhere = GraphicsCaptureItemType::try_from(AskedMonitor {
            monitor: Monitor::from_raw_hmonitor(std::ptr::without_provenance_mut(1)),
            refused: Arc::clone(&refused),
        });
        assert!(nowhere.is_err(), "a handle that names nothing was accepted");
        let error = StartError::new(Failure::ItemConvertFailed, refused.load(Ordering::SeqCst));
        assert_eq!(error.reason(), "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND");
    }

    /// A session with no capture behind it, that has shown nothing yet.
    fn silent(is_wide: bool, hdr: HdrWatch) -> WindowsCaptureSession {
        let frames = LatestFrame::new().begin_session();
        let reducer = FrameReducer::new(frames, Duration::from_millis(33), Some(2.5), &SETTLED);
        WindowsCaptureSession {
            capture_control: None,
            monitor: Monitor::from_raw_hmonitor(std::ptr::without_provenance_mut(1)),
            device: Arc::default(),
            hdr,
            reducer: reducer.handle(),
            is_wide,
        }
    }

    /// An HDR display that lights nothing in floating point is captured in 8 bits the next time. One
    /// closed for another reason, however long it was silent, proves nothing.
    #[test]
    fn a_capture_in_floating_point_that_ends_for_its_silence_is_the_last_of_its_kind() {
        let refused = |is_wide, for_its_silence| {
            SETTLED.forget();
            let mut session = silent(is_wide, HdrWatch::of(1));
            if for_its_silence {
                session.gave_nothing();
            }
            drop(session);
            SETTLED.refuses_wide()
        };
        assert!(refused(true, true));
        assert!(!refused(true, false), "a new display list, or an Off");
        assert!(!refused(false, true));
        SETTLED.forget();
    }

    #[test]
    fn hdr_switched_on_asks_for_floating_point_again() {
        SETTLED.forget();
        SETTLED.refuse_wide();
        assert!(silent(false, HdrWatch::just_switched()).is_outdated());
        assert!(!SETTLED.refuses_wide());
        SETTLED.forget();
    }

    #[test]
    fn a_closed_display_fails_the_frame_slot() {
        let latest_frame = LatestFrame::new();
        let frames = latest_frame.begin_session();
        frames.publish(CapturedFrame::new(1, 1, vec![[1, 2, 3]]));
        let mut handler = WindowsLiveCaptureHandler {
            reducer: FrameReducer::new(frames.clone(), Duration::from_millis(33), None, &SETTLED),
            frames,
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

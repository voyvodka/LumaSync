//! Opens a ScreenCaptureKit stream on a display, and keeps its filter.

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use screencapturekit::cv::CVPixelBufferLockFlags;
use screencapturekit::error::SCStreamErrorCode;
use screencapturekit::prelude::*;

use super::super::screen_capture_permission::{
    ensure_screen_capture_access, preflight_screen_capture_access,
};
use super::slot::SessionWriter;
use super::supervised::{CaptureSession, OpenCapture, OpenOrder, OpenedCapture, StartedBy};
use super::target::{select_display_index, CaptureTarget, DisplayCandidate, NativeDisplay};
use super::{reasons, AmbilightCaptureError, CapturedFrame};

#[repr(C)]
struct MachTimebaseInfo {
    numer: u32,
    denom: u32,
}

extern "C" {
    fn mach_absolute_time() -> u64;
    fn mach_timebase_info(info: *mut MachTimebaseInfo) -> i32;
}

/// How long ago a host-clock time (`mach_absolute_time` ticks, as
/// `SCStreamFrameInfo.displayTime` is) was. `None` for a time not in the
/// past, or one too far back to be a frame's (a clock the frame does not
/// share would read as seconds).
fn host_time_age(then: u64) -> Option<Duration> {
    static TIMEBASE: std::sync::OnceLock<(u64, u64)> = std::sync::OnceLock::new();
    let &(numer, denom) = TIMEBASE.get_or_init(|| {
        let mut info = MachTimebaseInfo { numer: 0, denom: 0 };
        // SAFETY: fills the struct it is given; it cannot fail on macOS.
        unsafe { mach_timebase_info(&mut info) };
        (u64::from(info.numer.max(1)), u64::from(info.denom.max(1)))
    });
    // SAFETY: reads the host clock.
    let now = unsafe { mach_absolute_time() };
    let ticks = now.checked_sub(then)?;
    let age = Duration::from_nanos(ticks.saturating_mul(numer) / denom);
    (age < Duration::from_millis(500)).then_some(age)
}

/// The `SCDisplay` a target names. A saved id matches by the hint in it,
/// falling back to the primary (main) display on any mismatch.
///
/// `DisplayInfoPayload.id` on macOS is `"<tao-name>:<x>:<y>"` where
/// `tao-name` is `"Monitor #<model>"`. `SCDisplay` does not expose
/// model number, so we use the trailing `"<x>:<y>"` portion as the
/// stable key — logical origin coordinates are available on both
/// `SCDisplay.frame()` and Tauri's `available_monitors()` and remain
/// stable while a display stays connected. On unplug/replug the
/// persisted id stops matching and we revert to primary via
/// `CGMainDisplayID`.
fn select_display(
    target: &CaptureTarget,
    started_by: StartedBy,
) -> Result<SCDisplay, AmbilightCaptureError> {
    // The only caller allowed to prompt, and only for a start somebody asked for — see
    // screen_capture_permission.
    let access = if started_by.may_ask() {
        ensure_screen_capture_access()
    } else {
        preflight_screen_capture_access()
    };
    if access.blocks_capture() {
        return Err(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_PERMISSION_DENIED",
        ));
    }

    // Permission is granted, so a failure here is ScreenCaptureKit itself
    // (typically a wedged `replayd`), never consent.
    let content = SCShareableContent::get().map_err(|_| {
        AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_SHAREABLE_CONTENT_FAILED")
    })?;

    let displays = content.displays();
    if displays.is_empty() {
        return Err(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        ));
    }

    let display_id = match target {
        CaptureTarget::Saved(id) => id.as_deref(),
        CaptureTarget::FollowMain(NativeDisplay::Display { id, .. })
        | CaptureTarget::Chosen {
            native: NativeDisplay::Display { id, .. },
            ..
        }
        | CaptureTarget::StandIn {
            native: NativeDisplay::Display { id, .. },
            ..
        } => {
            return displays
                .into_iter()
                .find(|display| display.display_id() == *id)
                .ok_or(AmbilightCaptureError::InvalidFrame(
                    "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
                ));
        }
        _ => {
            return Err(AmbilightCaptureError::InvalidFrame(
                "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
            ));
        }
    };

    let main_id = unsafe { main_display_id_ffi() };

    let candidates: Vec<DisplayCandidate> = displays
        .iter()
        .map(|display| {
            let frame = display.frame();
            let origin = frame.origin();
            let x = origin.x.round() as i32;
            let y = origin.y.round() as i32;
            let is_primary = display.display_id() == main_id;
            DisplayCandidate {
                id: format!("{}:{}", x, y),
                is_primary,
            }
        })
        .collect();

    // Reduce the incoming Tauri id to `"<x>:<y>"` so it matches our
    // position-keyed candidates.
    let hint_key = display_id.and_then(|raw| {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return None;
        }
        let tokens: Vec<&str> = trimmed.rsplitn(3, ':').collect();
        // rsplitn yields tokens in reverse order; when `name:x:y`
        // is supplied, tokens = ["y", "x", "name"] so the first two
        // entries form the stable key.
        if tokens.len() >= 2 {
            Some(format!("{}:{}", tokens[1], tokens[0]))
        } else {
            None
        }
    });

    let index = select_display_index(hint_key.as_deref(), &candidates).ok_or(
        AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"),
    )?;

    displays
        .into_iter()
        .nth(index)
        .ok_or(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        ))
}

/// Thin wrapper over CoreGraphics `CGMainDisplayID`. Declared inline
/// to keep the macOS capture surface self-contained; the same call
/// is used by tao/winit for primary detection so behaviour matches
/// what `read_displays` considers primary.
unsafe fn main_display_id_ffi() -> u32 {
    extern "C" {
        fn CGMainDisplayID() -> u32;
    }
    unsafe { CGMainDisplayID() }
}

pub(super) struct PlatformCapture;

impl OpenCapture for PlatformCapture {
    fn open(
        &self,
        order: &OpenOrder,
        frames: SessionWriter,
    ) -> Result<OpenedCapture, AmbilightCaptureError> {
        start_stream(order, frames).map(|session| OpenedCapture::Pushed(Box::new(session)))
    }

    fn has_consent(&self) -> bool {
        !preflight_screen_capture_access().blocks_capture()
    }

    /// Listing the shareable content, which every open does, can raise the system's question, and a
    /// refused one says so in words alone.
    fn can_ask(&self) -> bool {
        true
    }
}

fn start_stream(
    order: &OpenOrder,
    frames: SessionWriter,
) -> Result<MacOSCaptureSession, AmbilightCaptureError> {
    // Taken before the start, which can take seconds: a newer stream that is up by then stays the one
    // the filter goes to.
    let id = NEXT_STREAM_ID.fetch_add(1, Ordering::Relaxed);
    let display = select_display(&order.target, order.started_by)?;

    let start_failed =
        |_| AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_SESSION_START_FAILED");

    // Read, not held: a start can take seconds, and the main thread waits
    // on this lock when a preview opens or closes. A flag that changes
    // while the stream starts is reconciled when it registers.
    let wanted = FILTER_STATE
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .wanted;
    let (filter, applied) = build_filter(&display, wanted).map_err(start_failed)?;

    // Downscale to ~640px max dimension for ambilight color sampling.
    // SCStream performs hardware-accelerated scaling on the GPU — zero extra CPU cost.
    // Full resolution (e.g. 2560x1600) wastes CPU on BGRA→RGB conversion,
    // frame cloning, and pixel iteration. ~640x400 is more than sufficient
    // for averaging colors in screen regions.
    let native_w = display.width();
    let native_h = display.height();
    let (capture_width, capture_height) = if native_w.max(native_h) > super::MAX_CAPTURE_DIM {
        let scale = native_w.max(native_h) / super::MAX_CAPTURE_DIM;
        ((native_w / scale).max(1), (native_h / scale).max(1))
    } else {
        (native_w, native_h)
    };

    // The output plan's rate (20 Hz for Hue alone, 30 with a strip).
    let frame_interval = CMTime::new(order.interval.as_millis().clamp(1, 1000) as i64, 1000);

    let config = SCStreamConfiguration::new()
        .with_width(capture_width)
        .with_height(capture_height)
        .with_pixel_format(PixelFormat::BGRA)
        .with_shows_cursor(false)
        .with_minimum_frame_interval(&frame_interval);

    let stopped = frames.clone();
    let on_stop = ErrorHandler::new(move |error: SCError| {
        log::warn!("[ambilight-capture/macos] the stream stopped: {error}");
        stopped.fail(AmbilightCaptureError::InvalidFrame(stop_reason(&error)));
    });
    let mut stream =
        SCStream::new_with_delegate(&filter, &config, on_stop).map_err(start_failed)?;

    let registered = stream.add_output_handler(
        move |sample: CMSampleBuffer, of_type: SCStreamOutputType| {
            if of_type != SCStreamOutputType::Screen {
                return;
            }
            // Stamped before the conversion below, which takes a few
            // milliseconds, and moved back to when the display showed the
            // frame where ScreenCaptureKit says.
            let arrived = Instant::now();
            let captured_at = sample
                .display_time()
                .and_then(host_time_age)
                .and_then(|age| arrived.checked_sub(age))
                .unwrap_or(arrived);

            let buffer = match sample.pixel_buffer() {
                Some(buf) => buf,
                None => return,
            };

            let guard = match buffer.lock(CVPixelBufferLockFlags::READ_ONLY) {
                Ok(g) => g,
                Err(_) => return,
            };

            let width = guard.width() as u32;
            let height = guard.height() as u32;
            let bytes_per_row = guard.bytes_per_row();
            // SAFETY: the READ_ONLY lock is held by `guard` for the slice's whole
            // lifetime, we never unlock manually, and nothing here writes to it.
            let raw_data = match unsafe { guard.as_slice() } {
                Some(data) => data,
                None => return,
            };

            if width == 0 || height == 0 || raw_data.is_empty() {
                return;
            }

            let pixel_count = (width as usize).saturating_mul(height as usize);
            let mut pixels_rgb = Vec::with_capacity(pixel_count);

            // BGRA pixel data — rows may have padding (bytes_per_row > width * 4)
            for y in 0..height as usize {
                let row_start = y * bytes_per_row;
                for x in 0..width as usize {
                    let offset = row_start + x * 4;
                    if offset + 3 <= raw_data.len() {
                        // BGRA → RGB
                        pixels_rgb.push([
                            raw_data[offset + 2], // R
                            raw_data[offset + 1], // G
                            raw_data[offset],     // B
                        ]);
                    }
                }
            }

            let mut frame = CapturedFrame::new(width, height, pixels_rgb);
            frame.captured_at = captured_at;
            frames.publish(frame);
        },
        SCStreamOutputType::Screen,
    );
    // A refused handler would start a stream that never delivers a frame.
    registered.map_err(start_failed)?;

    stream.start_capture().map_err(start_failed)?;

    let mut state = FILTER_STATE.lock().unwrap_or_else(|e| e.into_inner());
    if state.live.as_ref().is_none_or(|live| live.id < id) {
        state.live = Some(LiveStream {
            id,
            stream: stream.clone(),
            display,
            applied,
        });
        let wanted = state.wanted;
        reconcile(&mut state, wanted);
    }
    drop(state);

    Ok(MacOSCaptureSession { stream, id })
}

/// Why ScreenCaptureKit ended a running stream. Apple's words: a stop from the menu bar is what the
/// user wants, not an error.
fn stop_reason(error: &SCError) -> &'static str {
    match error.stream_error_code() {
        Some(SCStreamErrorCode::UserStopped) => reasons::STOPPED_BY_USER,
        Some(SCStreamErrorCode::UserDeclined) => "AMBILIGHT_CAPTURE_PERMISSION_DENIED",
        _ if preflight_screen_capture_access().blocks_capture() => {
            "AMBILIGHT_CAPTURE_PERMISSION_DENIED"
        }
        _ => reasons::STREAM_STOPPED,
    }
}

/// The running stream and what it should leave out of the display. An
/// update never reaches a stream its source has let go of: both go through
/// this lock.
struct FilterState {
    wanted: OwnWindows,
    live: Option<LiveStream>,
}

/// Whether this app's windows are left out, and the one still captured.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
struct OwnWindows {
    exclude: bool,
    except: Option<u32>,
}

struct LiveStream {
    id: u64,
    stream: SCStream,
    display: SCDisplay,
    /// What the stream's filter actually does, which can fall short of
    /// `wanted` when the app or the window was not found.
    applied: OwnWindows,
}

static FILTER_STATE: Mutex<FilterState> = Mutex::new(FilterState {
    wanted: OwnWindows {
        exclude: false,
        except: None,
    },
    live: None,
});
static NEXT_STREAM_ID: AtomicU64 = AtomicU64::new(1);

/// The whole display, or the whole display less this app's windows, and
/// whether it left the app out. The app is looked up among off-screen
/// windows too, since the main window may be hidden; whether a windowless
/// moment still lists it is unverified, so the caller retries once the
/// overlay exists.
fn build_filter(
    display: &SCDisplay,
    wanted: OwnWindows,
) -> Result<(SCContentFilter, OwnWindows), SCError> {
    if wanted.exclude {
        let own_pid = std::process::id() as i32;
        let content = SCShareableContent::create()
            .with_on_screen_windows_only(false)
            .get()?;
        if let Some(app) = content
            .applications()
            .into_iter()
            .find(|app| app.process_id() == own_pid)
        {
            let excepted = wanted.except.and_then(|id| {
                let found = content.windows().into_iter().find(|w| w.window_id() == id);
                if found.is_none() {
                    log::warn!(
                        "[capture] window {id} is not shareable yet; it stays out of the capture"
                    );
                }
                found
            });
            let filter = SCContentFilter::create()
                .with_display(display)
                .with_excluding_applications(&[&app], &excepted.iter().collect::<Vec<_>>())
                .build()?;
            let applied = OwnWindows {
                exclude: true,
                except: excepted.as_ref().map(|w| w.window_id()),
            };
            log::info!(
                "[capture] filter leaves out this app's windows (pid {own_pid}) except {:?}",
                applied.except
            );
            return Ok((filter, applied));
        }
        log::warn!(
            "[capture] this app is not among the shareable applications; its windows stay in the capture"
        );
    }
    let filter = SCContentFilter::create()
        .with_display(display)
        .with_excluding_windows(&[])
        .build()?;
    Ok((filter, OwnWindows::default()))
}

/// Bring the running stream's filter to `wanted`, if it is not there.
fn reconcile(state: &mut FilterState, wanted: OwnWindows) {
    let Some(live) = state.live.as_mut() else {
        return;
    };
    if live.applied == wanted {
        return;
    }
    let applied = build_filter(&live.display, wanted).and_then(|(filter, applied)| {
        live.stream.update_content_filter(&filter)?;
        Ok(applied)
    });
    match applied {
        Ok(applied) => {
            live.applied = applied;
            log::info!("[capture] own windows {applied:?} on the running stream");
        }
        Err(error) => {
            log::warn!("[capture] own windows {wanted:?} not applied: {error:?}")
        }
    }
}

/// Applied to the running stream at once, blocking until ScreenCaptureKit
/// confirms, so a window shown after this returns is never in a frame.
/// With no stream running nothing is asked of ScreenCaptureKit: listing
/// the shareable content is what raises the Screen Recording prompt, which
/// only a capture start may do. Calling it again with the same value
/// retries a filter that could not leave the app out.
pub(super) fn set_own_windows_excluded(excluded: bool) {
    let mut state = FILTER_STATE.lock().unwrap_or_else(|e| e.into_inner());
    state.wanted.exclude = excluded;
    let wanted = state.wanted;
    reconcile(&mut state, wanted);
}

/// Applied like `set_own_windows_excluded`, blocking until it is.
pub(super) fn set_capture_excepted_window(window: Option<u32>) {
    let mut state = FILTER_STATE.lock().unwrap_or_else(|e| e.into_inner());
    state.wanted.except = window;
    let wanted = state.wanted;
    reconcile(&mut state, wanted);
}

struct MacOSCaptureSession {
    stream: SCStream,
    id: u64,
}

impl Drop for MacOSCaptureSession {
    fn drop(&mut self) {
        {
            let mut state = FILTER_STATE.lock().unwrap_or_else(|e| e.into_inner());
            if state.live.as_ref().is_some_and(|live| live.id == self.id) {
                state.live = None;
            }
        }
        // SCStream::Drop only calls sc_stream_release (not sc_stream_stop_capture).
        // Releasing a capturing stream without stopping it first causes a macOS crash.
        //
        // We clone the stream (Swift retain +1) and stop it on a dedicated thread so
        // this Drop returns immediately and does not freeze the Tauri command thread.
        //
        // RACE CONDITION: after stop_capture() returns, the macOS DispatchQueue may
        // still have in-flight sample_handler callbacks that reference StreamContext.
        // If we drop the clone immediately after stop_capture(), StreamContext reaches
        // ref-count 0 and is freed while those callbacks are still running → SIGBUS.
        //
        // Fix: sleep 150 ms after stop_capture() so the DispatchQueue drains before
        // StreamContext is freed (clone dropped at end of closure).
        let stream = self.stream.clone();
        let _ = std::thread::Builder::new()
            .name("sc-stream-stop".into())
            .spawn(move || {
                let _ = stream.stop_capture();
                // Grace period: let macOS DispatchQueue drain any pending
                // sample_handler callbacks before StreamContext is freed.
                std::thread::sleep(std::time::Duration::from_millis(150));
                // stream dropped here → StreamContext ref 0 → safe.
            });
    }
}

impl CaptureSession for MacOSCaptureSession {}

// Safety: SCStream is created and owned; the frame slot it writes to is Send+Sync.
// The closure handler is moved into SCStream which manages its own dispatch queue.
unsafe impl Send for MacOSCaptureSession {}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_stop_by_the_user_is_told_from_one_by_the_system() {
        let reason = |code| stop_reason(&SCError::from_stream_error_code(code));
        assert_eq!(
            reason(SCStreamErrorCode::UserStopped),
            "AMBILIGHT_CAPTURE_STOPPED_BY_USER"
        );
        assert_eq!(
            reason(SCStreamErrorCode::UserDeclined),
            "AMBILIGHT_CAPTURE_PERMISSION_DENIED"
        );
        // Where the machine that runs this may not capture, every other stop reads as that.
        let system = reason(SCStreamErrorCode::SystemStoppedStream);
        let expected = if preflight_screen_capture_access().blocks_capture() {
            "AMBILIGHT_CAPTURE_PERMISSION_DENIED"
        } else {
            "AMBILIGHT_CAPTURE_STREAM_STOPPED"
        };
        assert_eq!(system, expected);
    }
}

//! Keeping the app's own windows out of the live capture while a session is
//! open, so neither the twin and the popup nor the app itself, which stays open
//! beside them, lights the strip.
//!
//! - macOS: the capture filter leaves out every window of this app while a
//!   session is open (`ambilight_capture::set_own_windows_excluded`), and lets
//!   them back in when it ends, so outside a preview the app is captured as
//!   before.
//! - Windows 10 2004 and later: each preview window is excluded from capture
//!   (`WDA_EXCLUDEFROMCAPTURE`, via tao's content protection), and the main
//!   window too, only while a session is open: for that time it is also missing
//!   from screenshots and screen sharing. Earlier builds treat that flag as
//!   `WDA_MONITOR` and show the window black in the capture, so there it is
//!   never set.
//! - Linux, and Windows before 2004: nothing can exclude a window, so the twin
//!   is hidden while Ambilight captures. The popup stays: hiding the remote
//!   would leave nothing to stop the preview with.
//!
//! Whether the twin and the popup are on screen is decided in one place,
//! `sync_visibility`: not held for LED Setup, on a display that is there, and
//! the twin not held for capture.

use tauri::{AppHandle, Manager, Runtime, WebviewWindow};

use super::session::PreviewSessionState;
use crate::commands::ambilight_capture;
use crate::commands::window_visibility::{hide_page_over_others, show_page_over_others};

/// Whether a preview window can be kept out of the capture on this machine.
pub fn supported() -> bool {
    #[cfg(target_os = "windows")]
    {
        static SUPPORTED: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
        *SUPPORTED.get_or_init(|| windows_build() >= 19041)
    }
    #[cfg(not(target_os = "windows"))]
    {
        cfg!(target_os = "macos")
    }
}

#[cfg(target_os = "windows")]
pub(crate) fn windows_build() -> u32 {
    use windows_sys::Wdk::System::SystemServices::RtlGetVersion;
    use windows_sys::Win32::System::SystemInformation::OSVERSIONINFOW;

    // `GetVersionEx` answers what the manifest claims; `RtlGetVersion` the truth.
    let mut info = OSVERSIONINFOW {
        dwOSVersionInfoSize: std::mem::size_of::<OSVERSIONINFOW>() as u32,
        ..Default::default()
    };
    if unsafe { RtlGetVersion(&mut info) } == 0 {
        info.dwBuildNumber
    } else {
        0
    }
}

/// Called on a preview window as soon as it is built. The twin is built
/// through the shared overlay builder, so it is protected a moment after its
/// first show, while its page is still empty and transparent.
pub(super) fn protect<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(target_os = "windows")]
    if supported() {
        if let Err(error) = window.set_content_protected(true) {
            log::warn!(
                "[preview] {} not excluded from capture: {error}",
                window.label()
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// The main window, which stays on screen beside the preview: out of the
/// capture for the session, and back in it after.
fn protect_main<R: Runtime>(app: &AppHandle<R>, protected: bool) {
    #[cfg(target_os = "windows")]
    if supported() {
        if let Some(main) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) {
            if let Err(error) = main.set_content_protected(protected) {
                log::warn!(
                    "[preview] the main window's place in the capture (out={protected}) \
                     did not change: {error}"
                );
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, protected);
}

/// Before any preview window is shown.
pub(super) fn session_opening<R: Runtime>(app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(true);
    protect_main(app, true);
}

/// After every preview window is gone.
pub(super) fn session_ended<R: Runtime>(app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(false);
    protect_main(app, false);
}

/// Once the session is registered: retry an exclusion that could not find the
/// app before it had a window, and match what is on screen to the capture and to
/// LED Setup as they are now — a change between the build and the registration
/// found no session to act on.
pub(super) fn session_opened<R: Runtime>(app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(true);
    sync_visibility(app);
}

/// The twin is off screen because Ambilight captures and nothing here can
/// keep it out of the frame.
pub(super) fn twin_held_for_capture() -> bool {
    !supported() && ambilight_capture::capture_active()
}

/// Puts the twin and the popup on screen or takes them off, from the session and the
/// capture as they are when this runs on the main thread — not as they were
/// when it was asked for. LED Setup and a capture start on two threads
/// can ask in either order; whichever runs last leaves the current state.
pub(super) fn sync_visibility<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let posted = app.run_on_main_thread(move || {
        let Some(windows) = handle
            .try_state::<PreviewSessionState>()
            .and_then(|state| state.windows_off_screen())
        else {
            return;
        };
        let twin_off = windows.off || twin_held_for_capture();
        for (label, off) in [
            (&windows.twin_label, twin_off),
            (&windows.popup_label, windows.off),
        ] {
            let Some(window) = handle.get_webview_window(label) else {
                continue;
            };
            if window.is_visible().unwrap_or(off) != off {
                continue;
            }
            let moved = if off {
                hide_page_over_others(&window)
            } else {
                show_page_over_others(&window)
            };
            if let Err(error) = moved {
                log::warn!("[preview] {label} did not come or go: {error}");
            }
        }
        // A twin shown again came up over the popup.
        if !windows.off {
            super::windows::raise_over_scene(&handle, &[windows.popup_label]);
        }
    });
    if let Err(error) = posted {
        log::warn!("[preview] what is on screen not updated: {error}");
    }
}

/// Where nothing can exclude the twin, hide it while Ambilight captures and
/// bring it back when capture stops. The capture starts and stops on the
/// worker, under the lighting lock, so the window call is posted to the main
/// thread rather than made here.
pub fn install<R: Runtime>(app: &AppHandle<R>) {
    if supported() {
        return;
    }
    let app = app.clone();
    ambilight_capture::on_capture_active_changed(Box::new(move |_| {
        sync_visibility(&app);
        super::session::emit_session(&app);
    }));
}

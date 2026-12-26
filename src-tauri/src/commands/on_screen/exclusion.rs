//! Keeping the overlay out of the live capture, or the lights would follow the veil over the picture.
//!
//! - Windows 10 2004 and later: the overlay is excluded from every capture
//!   (`WDA_EXCLUDEFROMCAPTURE`, via tao's content protection), and the main
//!   window with it while a session is open, where it stands on the lit screen.
//!   Before 2004 the same call falls back to
//!   `WDA_MONITOR` and shows the window black in the capture, so there it is
//!   never set.
//! - macOS: the capture filter leaves the whole app out while a session is open.
//! - Linux, and Windows before 2004: nothing can exclude a window, so no light is
//!   set on the screen there. The delay is, its overlay being a bar alone.

#[cfg(target_os = "windows")]
use tauri::Manager;
use tauri::{AppHandle, Runtime, WebviewWindow};

use crate::commands::ambilight_capture;

/// Whether a window of ours can be kept out of the capture on this machine.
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

/// Called on the overlay as soon as it is built: a moment after its first show, while its page is still empty
/// and transparent.
pub(super) fn protect<R: Runtime>(window: &WebviewWindow<R>) {
    #[cfg(target_os = "windows")]
    if supported() {
        if let Err(error) = window.set_content_protected(true) {
            log::warn!(
                "[on-screen] {} not excluded from capture: {error}",
                window.label()
            );
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = window;
}

/// The main window, which may stay beside it on the lit screen: out of the
/// capture for the session, and back in it after.
fn protect_main<R: Runtime>(app: &AppHandle<R>, protected: bool) {
    #[cfg(target_os = "windows")]
    if supported() {
        if let Some(main) = app.get_webview_window(crate::MAIN_WINDOW_LABEL) {
            if let Err(error) = main.set_content_protected(protected) {
                log::warn!(
                    "[on-screen] the main window's place in the capture (out={protected}) \
                     did not change: {error}"
                );
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (app, protected);
}

/// Before any window of ours is shown.
pub(super) fn session_opening<R: Runtime>(app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(true);
    protect_main(app, true);
}

/// After every one of them is gone.
pub(super) fn session_ended<R: Runtime>(app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(false);
    protect_main(app, false);
}

/// Once the session is registered: retry an exclusion that could not find the
/// app before it had a window.
pub(super) fn session_opened<R: Runtime>(_app: &AppHandle<R>) {
    ambilight_capture::set_own_windows_excluded(true);
}

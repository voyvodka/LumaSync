//! How this process was launched, for the parts of the shell that behave
//! differently at login.

use std::ffi::OsStr;

use serde::Serialize;
use tauri::{AppHandle, Manager, Runtime};

use crate::tray::host::shows_icons;

/// Passed by the autostart entry (`tauri_plugin_autostart::init` in `lib.rs`).
/// A login launch stays in the tray instead of opening a window over whatever
/// the user is doing.
pub const AUTOSTART_TRAY_ARG: &str = "--tray";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchContext {
    pub start_hidden: bool,
    pub start_minimized: bool,
}

impl LaunchContext {
    /// Hidden needs an icon to come back from. The desktop is asked only at a login launch.
    fn of(to_tray: bool, has_tray: impl FnOnce() -> bool) -> Self {
        let start_hidden = to_tray && has_tray();
        Self {
            start_hidden,
            start_minimized: to_tray && !start_hidden,
        }
    }
}

/// `args` is a full argv, program name first.
pub fn launched_to_tray<I, S>(args: I) -> bool
where
    I: IntoIterator<Item = S>,
    S: AsRef<OsStr>,
{
    args.into_iter()
        .skip(1)
        .any(|arg| arg.as_ref() == AUTOSTART_TRAY_ARG)
}

/// Read by `showAtLaunch` before the launch's one `show()`.
#[tauri::command]
pub async fn get_launch_context<R: Runtime>(app: AppHandle<R>) -> Result<LaunchContext, String> {
    let to_tray = launched_to_tray(&app.env().args_os);
    tauri::async_runtime::spawn_blocking(move || LaunchContext::of(to_tray, shows_icons))
        .await
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::{launched_to_tray, LaunchContext};

    /// On a desktop without a tray a hidden window could never be opened again.
    #[test]
    fn a_login_launch_hides_only_where_an_icon_brings_the_window_back() {
        let start = |to_tray, has_tray| {
            let context = LaunchContext::of(to_tray, || has_tray);
            (context.start_hidden, context.start_minimized)
        };
        assert_eq!(start(true, true), (true, false));
        assert_eq!(start(true, false), (false, true));
        assert_eq!(start(false, true), (false, false));
        assert_eq!(start(false, false), (false, false));
        LaunchContext::of(false, || {
            panic!("an ordinary launch asks the desktop nothing")
        });
    }

    #[test]
    fn the_autostart_flag_starts_hidden() {
        assert!(launched_to_tray([
            "/Applications/LumaSync.app/Contents/MacOS/lumasync",
            "--tray"
        ]));
    }

    #[test]
    fn a_plain_launch_shows_the_window() {
        assert!(!launched_to_tray(["lumasync"]));
        assert!(!launched_to_tray(Vec::<String>::new()));
    }

    /// argv[0] is the program, never a flag — an install path ending in
    /// `--tray` must not hide the window.
    #[test]
    fn the_program_name_is_not_read_as_the_flag() {
        assert!(!launched_to_tray(["--tray"]));
    }

    #[test]
    fn only_the_exact_flag_counts() {
        assert!(!launched_to_tray(["lumasync", "--tray=false"]));
        assert!(!launched_to_tray(["lumasync", "--TRAY"]));
    }
}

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

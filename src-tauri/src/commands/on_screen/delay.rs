//! How long the lights are held back, tried against a flashing screen: the slider of the main window, which is
//! hidden while the flash is on its screen.

use serde::Deserialize;
use tauri::{AppHandle, Manager, Runtime};

use super::looks::ON_SCREEN_SAVE_FAILED;
use super::session::{OnScreenState, ON_SCREEN_NOT_OPEN, ON_SCREEN_UPDATED};
use crate::commands::lighting_mode::preview_scene::hold_lights_back;
use crate::commands::status::CommandStatus;

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetOnScreenDelayPayload {
    pub delay_ms: u16,
    /// The user has let go, so it is saved.
    pub keep: bool,
}

#[tauri::command]
pub async fn set_on_screen_delay<R: Runtime>(
    app: AppHandle<R>,
    payload: SetOnScreenDelayPayload,
) -> CommandStatus {
    let state = app.state::<OnScreenState>();
    if !state.touch() || state.area_id().is_some() {
        return CommandStatus::ok(ON_SCREEN_NOT_OPEN, "No delay is being tried on the screen.");
    }
    let handle = app.clone();
    let held = tauri::async_runtime::spawn_blocking(move || {
        hold_lights_back(&handle, payload.delay_ms, payload.keep)
    })
    .await
    .unwrap_or_else(|error| Err(format!("the write died: {error}")));
    match held {
        Ok(()) => CommandStatus::ok(ON_SCREEN_UPDATED, "The lights are held back for so long."),
        Err(reason) => {
            log::error!("[on-screen] the delay was not saved: {reason}");
            CommandStatus::new(
                ON_SCREEN_SAVE_FAILED,
                "The delay was not saved.",
                Some(reason),
            )
        }
    }
}

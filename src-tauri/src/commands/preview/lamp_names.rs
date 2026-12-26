//! The Hue lamps' names, for the twin of a user with no strip: a dot for each lamp says little
//! without them. Read from the bridge once per session and lamp, off the frame's way.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use tauri::{AppHandle, Manager, Runtime};

use super::session::PreviewSessionState;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::hue::hue_config::hue_start_request;
use crate::commands::hue::lights::get_hue_light_names;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::shell_state;

#[derive(Default)]
struct Names {
    by_light: HashMap<String, String>,
    asked: HashSet<String>,
}

#[derive(Default)]
pub struct LampNames(Mutex<Names>);

impl LampNames {
    fn with<T>(&self, change: impl FnOnce(&mut Names) -> T) -> T {
        change(&mut self.0.lock().unwrap_or_else(|e| e.into_inner()))
    }

    /// The channel's light; a light with many channels names each of them.
    pub(super) fn of(&self, channel: &HueAreaChannel) -> Option<String> {
        self.with(|names| {
            channel
                .light_ids
                .iter()
                .find_map(|id| names.by_light.get(id).cloned())
        })
    }

    /// The lights whose names were not asked for yet, marked as asked.
    fn to_ask(&self, channels: &[HueAreaChannel]) -> Vec<String> {
        self.with(|names| {
            channels
                .iter()
                .flat_map(|channel| &channel.light_ids)
                .filter(|id| names.asked.insert((*id).clone()))
                .cloned()
                .collect()
        })
    }

    fn learn(&self, read: impl IntoIterator<Item = (String, String)>) {
        self.with(|names| names.by_light.extend(read));
    }

    /// The next session asks again: a lamp may have a new name, or the bridge an answer.
    pub(super) fn ask_again(&self) {
        self.with(|names| names.asked.clear());
    }
}

/// Asks the bridge for the names still missing and draws the twin again with them.
pub(super) fn read_missing<R: Runtime>(app: &AppHandle<R>, channels: &[HueAreaChannel]) {
    let Some(state) = app.try_state::<PreviewSessionState>() else {
        return;
    };
    let lights = state.feed.names.to_ask(channels);
    if lights.is_empty() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let reader = app.clone();
        let bridge = tauri::async_runtime::spawn_blocking(move || {
            shell_state::persisted(&reader)
                .and_then(|saved| hue_start_request(&saved, HueRuntimeTriggerSource::System))
        })
        .await;
        let Ok(Some(bridge)) = bridge else {
            return;
        };
        let Ok(read) = get_hue_light_names(bridge.bridge_ip, bridge.username, lights).await else {
            return;
        };
        if read.lights.is_empty() {
            log::info!("[preview] no lamp names: {}", read.status.code);
            return;
        }
        if let Some(state) = app.try_state::<PreviewSessionState>() {
            state
                .feed
                .names
                .learn(read.lights.into_iter().map(|light| (light.id, light.name)));
        }
        let _ = tauri::async_runtime::spawn_blocking(move || super::feed::refresh(&app)).await;
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::commands::hue::frame::HueScreenRegion;

    fn channel(lights: &[&str]) -> HueAreaChannel {
        HueAreaChannel {
            channel_id: 0,
            light_ids: lights.iter().map(ToString::to_string).collect(),
            screen_region: HueScreenRegion::Center,
            position_x: 0.0,
            position_y: 0.0,
            position_z: None,
            bridge_position: None,
            light_key: None,
            fixture: None,
        }
    }

    #[test]
    fn each_light_is_asked_for_once_a_session() {
        let names = LampNames::default();
        let lamps = [channel(&["a"]), channel(&["b"]), channel(&["b"])];
        assert_eq!(names.to_ask(&lamps), ["a", "b"]);
        assert!(names.to_ask(&lamps).is_empty());
        names.learn([("b".to_string(), "Lamp".to_string())]);
        assert_eq!(names.of(&lamps[2]).as_deref(), Some("Lamp"));
        assert_eq!(names.of(&lamps[0]), None);
        names.ask_again();
        assert_eq!(names.to_ask(&lamps[..1]), ["a"]);
    }
}

//! Where the user has a light look, while it is dragged and once it is let go. A live one lies over the saved room
//! for as long as the session is open; one that is kept is saved as well.

use serde::Deserialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, Runtime};

use super::scene::lights_follow;
use super::session::{OnScreenState, ON_SCREEN_NOT_OPEN, ON_SCREEN_UPDATED};
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::shell_state::{update_from_rust, StateMap};
use crate::commands::status::CommandStatus;
use crate::models::room_map::{known_look, HueLookAt};

pub(super) const ON_SCREEN_SAVE_FAILED: &str = "ON_SCREEN_SAVE_FAILED";

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetOnScreenLookPayload {
    /// Every part of one lamp.
    pub channel_ids: Vec<u8>,
    /// `None` for where they look by themselves.
    #[serde(default, deserialize_with = "known_look")]
    pub look_at: Option<HueLookAt>,
    /// The user has let go, so it is saved.
    pub keep: bool,
}

/// A channel and the light behind it, as the running stream has them.
struct Told {
    channel_id: u8,
    light_key: Option<String>,
}

/// Writes `look` to the records of `told` in `area_id`. `false` when one of them has none: nothing is written
/// then, or a lamp would look two ways.
fn write_looks(
    state: &mut StateMap,
    area_id: &str,
    told: &[Told],
    look: Option<HueLookAt>,
) -> bool {
    let Some(records) = state
        .get_mut("roomMap")
        .and_then(|room| room.get_mut("hueChannels"))
        .and_then(Value::as_array_mut)
    else {
        return false;
    };
    let area_of = |record: &Value| record["entertainmentAreaId"].as_str().map(str::to_string);
    let key_of = |record: &Value| record["lightKey"].as_str().map(str::to_string);
    let record_of = |one: &Told| {
        let mut own = records.iter().enumerate().filter(|(_, record)| {
            area_of(record).is_none_or(|area| area.is_empty() || area == area_id)
        });
        let by_key = own
            .clone()
            .find(|(_, record)| one.light_key.is_some() && key_of(record) == one.light_key);
        by_key
            .or_else(|| own.find(|(_, record)| record["channelId"] == json!(one.channel_id)))
            .map(|(at, _)| at)
    };
    let Some(found) = told.iter().map(record_of).collect::<Option<Vec<_>>>() else {
        return false;
    };
    for at in found {
        records[at]["lookAt"] = json!(look);
    }
    true
}

fn told_in_stream<R: Runtime>(app: &AppHandle<R>, channel_ids: &[u8]) -> Vec<Told> {
    let context = app.state::<HueRuntimeStateStore>().output_live().current();
    channel_ids
        .iter()
        .map(|&channel_id| {
            let channel = context
                .iter()
                .flat_map(|context| &context.channels)
                .find(|channel| channel.channel_id == channel_id);
            Told {
                channel_id,
                light_key: channel.and_then(|channel| channel.light_key.clone()),
            }
        })
        .collect()
}

/// Has the parts of a lamp look there: at once, and with `keep` for good. Every drag asks once a frame.
#[tauri::command]
pub async fn set_on_screen_look<R: Runtime>(
    app: AppHandle<R>,
    payload: SetOnScreenLookPayload,
) -> CommandStatus {
    let not_open = || CommandStatus::ok(ON_SCREEN_NOT_OPEN, "Nothing is being set on the screen.");
    let state = app.state::<OnScreenState>();
    let Some(area_id) = state.area_id() else {
        return not_open();
    };
    let SetOnScreenLookPayload {
        channel_ids,
        look_at,
        keep,
    } = payload;
    state.touch();
    if !state.set_looks(&channel_ids, look_at) {
        return not_open();
    }
    lights_follow(&app);
    if !keep {
        return CommandStatus::ok(ON_SCREEN_UPDATED, "The lamp looks there.");
    }
    let handle = app.clone();
    let done = tauri::async_runtime::spawn_blocking(move || {
        let saved = save(&handle, &area_id, &channel_ids, look_at);
        if saved.is_err() {
            handle.state::<OnScreenState>().drop_looks(&channel_ids);
            lights_follow(&handle);
        }
        saved
    })
    .await
    .unwrap_or_else(|error| Err(format!("the write died: {error}")));
    match done {
        Ok(()) => CommandStatus::ok(ON_SCREEN_UPDATED, "The lamp looks there."),
        Err(reason) => {
            log::error!("[on-screen] where the lamp looks was not saved: {reason}");
            CommandStatus::new(
                ON_SCREEN_SAVE_FAILED,
                "Where the lamp looks was not saved.",
                Some(reason),
            )
        }
    }
}

fn save<R: Runtime>(
    app: &AppHandle<R>,
    area_id: &str,
    channel_ids: &[u8],
    look: Option<HueLookAt>,
) -> Result<(), String> {
    let told = told_in_stream(app, channel_ids);
    let mut is_known = false;
    update_from_rust(app, |state| {
        is_known = write_looks(state, area_id, &told, look);
        is_known
    })?;
    if is_known {
        Ok(())
    } else {
        Err("the room has no record of the light".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn room() -> StateMap {
        let state = json!({ "roomMap": { "zones": [], "hueChannels": [
            { "channelIndex": 0, "channelId": 0, "lightKey": "a:0", "entertainmentAreaId": "one", "x": 0.1 },
            { "channelIndex": 1, "channelId": 1, "lightKey": "a:1", "entertainmentAreaId": "one", "x": 0.2 },
            { "channelIndex": 0, "channelId": 0, "lightKey": "b:0", "entertainmentAreaId": "two", "x": 0.3 },
            { "channelIndex": 2, "channelId": 5, "x": 0.4 }
        ]}});
        serde_json::from_value(state).unwrap()
    }

    fn looks(state: &StateMap) -> Vec<Value> {
        let records = state["roomMap"]["hueChannels"].as_array().unwrap();
        records.iter().map(|one| one["lookAt"].clone()).collect()
    }

    const UP: Option<HueLookAt> = Some(HueLookAt {
        dx: 0.0,
        dy: -0.5,
        reach: None,
    });

    fn told(channel_id: u8, light_key: Option<&str>) -> Told {
        Told {
            channel_id,
            light_key: light_key.map(str::to_string),
        }
    }

    #[test]
    fn a_look_goes_to_the_light_and_not_to_its_number() {
        let mut state = room();
        // The bridge numbers the light anew: 0 is another's by now.
        assert!(write_looks(&mut state, "one", &[told(0, Some("a:1"))], UP));
        let up = json!({ "dx": 0.0, "dy": -0.5 });
        assert_eq!(
            looks(&state),
            [json!(null), up.clone(), json!(null), json!(null)]
        );
        assert_eq!(state["roomMap"]["hueChannels"][1]["x"], json!(0.2));
        assert!(write_looks(&mut state, "one", &[told(5, None)], UP));
        assert!(write_looks(
            &mut state,
            "one",
            &[told(1, Some("a:1"))],
            None
        ));
        assert_eq!(looks(&state), [json!(null), json!(null), json!(null), up]);
    }

    #[test]
    fn a_lamp_with_a_part_nobody_knows_is_left_whole() {
        let mut state = room();
        let parts = [told(0, Some("a:0")), told(9, Some("a:9"))];
        assert!(!write_looks(&mut state, "one", &parts, UP));
        assert!(looks(&state).iter().all(Value::is_null));
        assert!(!write_looks(&mut StateMap::new(), "one", &parts, UP));
    }
}

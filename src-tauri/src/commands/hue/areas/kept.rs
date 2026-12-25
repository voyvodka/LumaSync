//! What the app keeps under an area's id: the list of areas this computer may
//! change, the chosen area, and the places of its lights in every room.

use serde_json::{json, Map, Value};
use tauri::{AppHandle, Runtime};

use super::super::super::shell_state::{self, update_as_user};

type StateMap = Map<String, Value>;

pub(super) const CHANGEABLE_AREAS: &str = "hueChangeableAreas";
const CHOSEN_AREA: &str = "lastHueAreaId";
const SYNCED_POSITIONS: &str = "hueBridgeSyncedPositions";
/// Every list of a room whose records name their area.
const SCOPED_LISTS: [&str; 4] = ["hueChannels", "hueLightsAside", "zones", "hueZones"];

/// A write to the settings, off the async workers: it waits for the disk. It ends
/// as a window's write does, since the running mode reads the room and the area.
pub(super) async fn keep<R: Runtime>(
    app: &AppHandle<R>,
    edit: impl FnOnce(&mut StateMap) -> bool + Send + 'static,
) -> Result<(), String> {
    let app = app.clone();
    let write = move || update_as_user(&app, edit).map(|_| ());
    tauri::async_runtime::spawn_blocking(write)
        .await
        .unwrap_or_else(|error| Err(format!("the write died: {error}")))
}

pub(super) fn may_change<R: Runtime>(app: &AppHandle<R>, area_id: &str) -> bool {
    shell_state::persisted(app)
        .is_some_and(|state| state.hue_changeable_areas().iter().any(|id| id == area_id))
}

fn listed(state: &StateMap) -> Vec<String> {
    let ids = state.get(CHANGEABLE_AREAS).and_then(Value::as_array);
    let ids = ids.into_iter().flatten().filter_map(Value::as_str);
    ids.map(str::to_string).collect()
}

pub(super) fn allow(state: &mut StateMap, area_id: &str) -> bool {
    let mut ids = listed(state);
    if ids.iter().any(|id| id == area_id) {
        return false;
    }
    ids.push(area_id.to_string());
    state.insert(CHANGEABLE_AREAS.to_string(), json!(ids));
    true
}

/// The area is gone from the bridge. Its places in the rooms stay: they are the
/// user's, and an undo moves them.
pub(super) fn drop_area(state: &mut StateMap, area_id: &str) -> bool {
    let mut ids = listed(state);
    let before = ids.len();
    ids.retain(|id| id != area_id);
    let was_listed = ids.len() != before;
    if was_listed {
        state.insert(CHANGEABLE_AREAS.to_string(), json!(ids));
    }
    unchoose(state, area_id) || was_listed
}

pub(super) fn is_chosen(state: &StateMap, area_id: &str) -> bool {
    state.get(CHOSEN_AREA).and_then(Value::as_str) == Some(area_id)
}

pub(super) fn unchoose(state: &mut StateMap, area_id: &str) -> bool {
    is_chosen(state, area_id) && state.remove(CHOSEN_AREA).is_some()
}

/// Never over a choice made meanwhile.
pub(super) fn choose_again(state: &mut StateMap, area_id: &str) -> bool {
    let is_free = state
        .get(CHOSEN_AREA)
        .and_then(Value::as_str)
        .is_none_or(str::is_empty);
    if is_free {
        state.insert(CHOSEN_AREA.to_string(), json!(area_id));
    }
    is_free
}

/// Whatever is kept under `old` goes under `new`: the places and zones of the open
/// room and of every room kept beside it, the lights set aside, the bridge's
/// positions as last known, and the leave to change it.
pub(super) fn move_area(state: &mut StateMap, old: &str, new: &str) {
    let move_room = |room: &mut Value| {
        for list in SCOPED_LISTS {
            let records = room.get_mut(list).and_then(Value::as_array_mut);
            for record in records.into_iter().flatten() {
                if record.get("entertainmentAreaId").and_then(Value::as_str) == Some(old) {
                    record["entertainmentAreaId"] = json!(new);
                }
            }
        }
    };
    if let Some(room) = state.get_mut("roomMap") {
        move_room(room);
    }
    let kept = state
        .get_mut("roomLayouts")
        .and_then(|layouts| layouts.get_mut("rooms"))
        .and_then(Value::as_array_mut);
    for room in kept.into_iter().flatten() {
        if let Some(config) = room.get_mut("config") {
            move_room(config);
        }
    }
    let positions = state
        .get_mut(SYNCED_POSITIONS)
        .and_then(Value::as_object_mut);
    if let Some(positions) = positions {
        if let Some(last_known) = positions.remove(old) {
            positions.insert(new.to_string(), last_known);
        }
    }
    let mut ids = listed(state);
    ids.retain(|id| id != old && id != new);
    ids.push(new.to_string());
    state.insert(CHANGEABLE_AREAS.to_string(), json!(ids));
}

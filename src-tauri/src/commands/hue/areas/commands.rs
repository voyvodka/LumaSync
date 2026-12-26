//! The six commands. None rejects; each says what came of it in codes of its own.

use tauri::{AppHandle, Manager, Runtime};

use super::super::super::hue_onboarding::areas_in;
use super::super::super::shell_state;
use super::super::super::status::CommandStatus;
use super::super::credential_store::effective_hue_app_key;
use super::super::transport::{is_safe_resource_id, is_valid_bridge_addr};
use super::change::{is_ours, Came, HueAreaChanges, Report, Work};
use super::clip::{ids_of, Area, Bridge, Unread};
use super::kept::{allow, keep, may_change};
use super::offer::{lights_for, rooms_of, Household};
use super::wire::{
    HueAreaChange, HueAreaChangeResult, HueAreaDraft, HueAreaReadResult, HueAreaState,
    HueAreaStreamer,
};

// One constructor for each command: the contract check reads its codes there.

fn read_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn create_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn save_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn delete_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn undo_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn allow_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

const NO_KEY: &str = "No key in the keychain or the request; the bridge was not asked.";

/// The bridge, or why no command gets as far as that.
fn bridge_at(bridge_ip: &str, username: &str) -> Result<Bridge, Report> {
    if !is_valid_bridge_addr(bridge_ip) {
        return Err(Report::new(Came::BadAddress, None));
    }
    let key = effective_hue_app_key(username);
    if key.is_empty() {
        return Err(Report::new(Came::Auth, None).saying(NO_KEY.to_string()));
    }
    Bridge::new(bridge_ip, &key).map_err(|why| Report::new(Came::NotReached, None).saying(why))
}

fn state_of<R: Runtime>(app: &AppHandle<R>, area: &Area) -> HueAreaState {
    let streamer = if is_ours(app, &area.id) {
        HueAreaStreamer::Ours
    } else if area.is_streamed {
        HueAreaStreamer::OtherApp
    } else {
        HueAreaStreamer::None
    };
    HueAreaState {
        id: area.id.clone(),
        name: area.name.clone(),
        kind: area.kind.clone(),
        revision: area.revision(),
        streamer,
        may_change: may_change(app, &area.id),
        channels: area.channels.clone(),
    }
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

/// One area, or none for a new one, with every light that can be in it.
#[tauri::command]
pub async fn read_hue_area<R: Runtime>(
    app: AppHandle<R>,
    bridge_ip: String,
    username: String,
    area_id: Option<String>,
) -> HueAreaReadResult {
    match bridge_at(&bridge_ip, &username) {
        Ok(bridge) => read_with(&app, &bridge, area_id.as_deref()).await,
        Err(report) => nothing_read(say_unread(report.came, report.details)),
    }
}

fn say_unread(came: Came, details: Option<String>) -> CommandStatus {
    match came {
        Came::BadAddress => read_status(
            "HUE_IP_INVALID",
            "The bridge's address is not one of the local network.",
            details,
        ),
        Came::Auth => read_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "The Hue bridge has to be paired again.",
            details,
        ),
        Came::Gone => read_status(
            "HUE_AREA_GONE",
            "The bridge has no such area any more.",
            details,
        ),
        _ => read_status(
            "HUE_AREA_NOT_REACHED",
            "The bridge could not be read.",
            details,
        ),
    }
}

fn nothing_read(status: CommandStatus) -> HueAreaReadResult {
    HueAreaReadResult {
        status,
        area: None,
        lights: Vec::new(),
        rooms: Vec::new(),
        suggested_name: None,
        area_ids: Vec::new(),
    }
}

pub(super) async fn read_with<R: Runtime>(
    app: &AppHandle<R>,
    bridge: &Bridge,
    area_id: Option<&str>,
) -> HueAreaReadResult {
    let read = async {
        let areas = bridge.areas().await?;
        Ok::<_, Unread>((areas, Household::read(bridge).await?))
    };
    let (areas, household) = match read.await {
        Ok(read) => read,
        Err(why) => {
            let report = Report::unread(why);
            return nothing_read(say_unread(report.came, report.details));
        }
    };
    let area = area_id.map(|id| Area::find(&areas, id));
    if let Some(None) = area {
        return HueAreaReadResult {
            area_ids: ids_of(&areas),
            ..nothing_read(say_unread(Came::Gone, None))
        };
    }
    let area = area.flatten();
    let saved = shell_state::persisted(app);
    let room = saved.as_ref().and_then(|state| state.room_placement_view());
    // The chosen area's places first, then those of any other.
    let mut placed_in: Vec<String> = saved
        .as_ref()
        .and_then(|state| state.hue_start_view().area_id)
        .into_iter()
        .collect();
    let scoped = room.iter().flat_map(|room| &room.hue_channels);
    for id in scoped.filter_map(|record| record.entertainment_area_id.clone()) {
        if !placed_in.contains(&id) {
            placed_in.push(id);
        }
    }
    let placed_in: Vec<&str> = placed_in.iter().map(String::as_str).collect();
    let mut lights = lights_for(&household, area.as_ref(), room.as_ref(), &placed_in);
    let rooms = if area.is_none() {
        let taken: Vec<String> = areas.iter().map(|item| Area::read(item).name).collect();
        rooms_of(&household, &mut lights, &taken)
    } else {
        Vec::new()
    };
    let suggested = rooms.first().filter(|room| room.light_count > 0);
    for light in &mut lights {
        light.suggested =
            suggested.is_some_and(|room| room.service_ids.contains(&light.service_id));
    }
    let suggested_name = suggested.and_then(|room| room.area_name.clone());
    HueAreaReadResult {
        status: read_status("HUE_AREA_READ", "The bridge was read.", None),
        area: area.map(|area| state_of(app, &area)),
        lights,
        rooms,
        suggested_name,
        area_ids: ids_of(&areas),
    }
}

// ---------------------------------------------------------------------------
// The changes
// ---------------------------------------------------------------------------

/// The answer to a change: what came of it, and what can be taken back by now.
pub(super) fn answer<R: Runtime>(
    app: &AppHandle<R>,
    report: Report,
    say: fn(Came, Option<String>) -> CommandStatus,
) -> HueAreaChangeResult {
    let areas = report.areas.map(|areas| {
        let mut areas = areas_in(&areas);
        for area in &mut areas {
            area.active_streamer &= !is_ours(app, &area.id);
        }
        areas
    });
    HueAreaChangeResult {
        status: say(report.came, report.details),
        area: report.area.map(|area| state_of(app, &area)),
        areas,
        not_saved: report.not_saved,
        undo: app.state::<HueAreaChanges>().on_offer(app),
        replaced_area_id: report.replaced,
    }
}

pub(super) fn say_create(came: Came, details: Option<String>) -> CommandStatus {
    match came {
        Came::BadAddress => create_status(
            "HUE_IP_INVALID",
            "The bridge's address is not one of the local network.",
            details,
        ),
        Came::Done => create_status("HUE_AREA_CREATED", "The area was made.", details),
        Came::InPart => create_status(
            "HUE_AREA_IN_PART",
            "The area was made, but not all as asked.",
            details,
        ),
        Came::ListChanged => create_status(
            "HUE_AREA_LIST_CHANGED",
            "The bridge has an area that was not there before; nothing was made.",
            details,
        ),
        Came::Invalid => create_status(
            "HUE_AREA_CHANGE_INVALID",
            "The area cannot be made like this.",
            details,
        ),
        Came::Refused => create_status(
            "HUE_AREA_REFUSED",
            "The bridge did not make the area.",
            details,
        ),
        Came::Full => create_status(
            "HUE_AREA_BRIDGE_FULL",
            "The bridge holds no more areas.",
            details,
        ),
        Came::Auth => create_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "The Hue bridge has to be paired again.",
            details,
        ),
        Came::NotReached => create_status(
            "HUE_AREA_NOT_REACHED",
            "The bridge did not answer, and no area was made.",
            details,
        ),
        _ => create_status(
            "HUE_AREA_OUTCOME_UNKNOWN",
            "The bridge could not be read after the area was sent.",
            details,
        ),
    }
}

pub(super) fn say_save(came: Came, details: Option<String>) -> CommandStatus {
    match came {
        Came::BadAddress => save_status(
            "HUE_IP_INVALID",
            "The bridge's address is not one of the local network.",
            details,
        ),
        Came::Done => save_status("HUE_AREA_SAVED", "The area was saved.", details),
        Came::InPart => save_status(
            "HUE_AREA_IN_PART",
            "Only a part of the change is on the bridge.",
            details,
        ),
        Came::NothingToDo => save_status(
            "HUE_AREA_NOTHING_TO_SAVE",
            "The bridge has all of it already.",
            details,
        ),
        Came::Invalid => save_status(
            "HUE_AREA_CHANGE_INVALID",
            "The area cannot be changed like this.",
            details,
        ),
        Came::AskFirst => save_status(
            "HUE_AREA_ASK_FIRST",
            "The area was not made here; ask before changing it.",
            details,
        ),
        Came::ChangedElsewhere => save_status(
            "HUE_AREA_CHANGED_ELSEWHERE",
            "The area has changed since it was read.",
            details,
        ),
        Came::InUse => save_status("HUE_AREA_IN_USE", "Another app uses the area.", details),
        Came::StillLit => save_status(
            "HUE_AREA_STILL_LIT",
            "Hue did not let go of the area, so nothing was changed.",
            details,
        ),
        Came::Gone => save_status(
            "HUE_AREA_GONE",
            "The bridge has no such area any more.",
            details,
        ),
        Came::Refused => save_status(
            "HUE_AREA_REFUSED",
            "The bridge did not take the change.",
            details,
        ),
        Came::Auth => save_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "The Hue bridge has to be paired again.",
            details,
        ),
        Came::NotReached => save_status(
            "HUE_AREA_NOT_REACHED",
            "The bridge did not answer, and nothing changed.",
            details,
        ),
        _ => save_status(
            "HUE_AREA_OUTCOME_UNKNOWN",
            "The bridge could not be read after the change was sent.",
            details,
        ),
    }
}

pub(super) fn say_delete(came: Came, details: Option<String>) -> CommandStatus {
    match came {
        Came::BadAddress => delete_status(
            "HUE_IP_INVALID",
            "The bridge's address is not one of the local network.",
            details,
        ),
        Came::Done => delete_status("HUE_AREA_DELETED", "The area was deleted.", details),
        Came::AskFirst => delete_status(
            "HUE_AREA_ASK_FIRST",
            "The area was not made here; ask before deleting it.",
            details,
        ),
        Came::ChangedElsewhere => delete_status(
            "HUE_AREA_CHANGED_ELSEWHERE",
            "The area has changed since it was read.",
            details,
        ),
        Came::InUse => delete_status("HUE_AREA_IN_USE", "Another app uses the area.", details),
        Came::StillLit => delete_status(
            "HUE_AREA_STILL_LIT",
            "Hue did not let go of the area, so it was kept.",
            details,
        ),
        Came::Gone => delete_status(
            "HUE_AREA_GONE",
            "The bridge has no such area any more.",
            details,
        ),
        Came::Refused => delete_status(
            "HUE_AREA_REFUSED",
            "The bridge did not delete the area.",
            details,
        ),
        Came::Auth => delete_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "The Hue bridge has to be paired again.",
            details,
        ),
        Came::NotReached => delete_status(
            "HUE_AREA_NOT_REACHED",
            "The bridge did not answer, and the area is still there.",
            details,
        ),
        _ => delete_status(
            "HUE_AREA_OUTCOME_UNKNOWN",
            "The bridge could not be read after the delete was sent.",
            details,
        ),
    }
}

pub(super) fn say_undo(came: Came, details: Option<String>) -> CommandStatus {
    match came {
        Came::BadAddress => undo_status(
            "HUE_IP_INVALID",
            "The bridge's address is not one of the local network.",
            details,
        ),
        Came::Done | Came::NothingToDo => {
            undo_status("HUE_AREA_UNDONE", "The change was taken back.", details)
        }
        Came::InPart => undo_status(
            "HUE_AREA_IN_PART",
            "Only a part of the change was taken back.",
            details,
        ),
        Came::Expired => undo_status(
            "HUE_AREA_UNDO_EXPIRED",
            "There is no such change to take back.",
            details,
        ),
        Came::ChangedElsewhere => undo_status(
            "HUE_AREA_CHANGED_ELSEWHERE",
            "The area was changed since, so it was left as it is.",
            details,
        ),
        Came::InUse => undo_status("HUE_AREA_IN_USE", "Another app uses the area.", details),
        Came::StillLit => undo_status(
            "HUE_AREA_STILL_LIT",
            "Hue did not let go of the area, so it was kept.",
            details,
        ),
        Came::Gone => undo_status(
            "HUE_AREA_GONE",
            "The bridge has no such area any more.",
            details,
        ),
        Came::Refused => undo_status(
            "HUE_AREA_REFUSED",
            "The bridge did not take the change back.",
            details,
        ),
        Came::Full => undo_status(
            "HUE_AREA_BRIDGE_FULL",
            "The bridge holds no more areas.",
            details,
        ),
        Came::Auth => undo_status(
            "AUTH_INVALID_RE_PAIR_REQUIRED",
            "The Hue bridge has to be paired again.",
            details,
        ),
        Came::NotReached => undo_status(
            "HUE_AREA_NOT_REACHED",
            "The bridge did not answer, and nothing was taken back.",
            details,
        ),
        Came::NotKept => undo_status(
            "HUE_AREA_NOT_KEPT",
            "The area is back, but its places in the rooms could not be moved to it.",
            details,
        ),
        _ => undo_status(
            "HUE_AREA_OUTCOME_UNKNOWN",
            "The bridge could not be read after the change was sent.",
            details,
        ),
    }
}

/// Makes an area. Reads the list first: with one in it that is not among
/// `seen_area_ids`, nothing is made.
#[tauri::command]
pub async fn create_hue_area<R: Runtime>(
    app: AppHandle<R>,
    bridge_ip: String,
    username: String,
    draft: HueAreaDraft,
    seen_area_ids: Vec<String>,
) -> HueAreaChangeResult {
    let bridge = match bridge_at(&bridge_ip, &username) {
        Ok(bridge) => bridge,
        Err(report) => return answer(&app, report, say_create),
    };
    let work = Work { app: &app, bridge };
    let report = work.create(&draft, &seen_area_ids).await;
    answer(&app, report, say_create)
}

/// Writes what of `change` the bridge does not have, if the area is still the one
/// `revision` was read of.
#[tauri::command]
pub async fn save_hue_area<R: Runtime>(
    app: AppHandle<R>,
    bridge_ip: String,
    username: String,
    area_id: String,
    revision: String,
    change: HueAreaChange,
) -> HueAreaChangeResult {
    let bridge = match bridge_at(&bridge_ip, &username) {
        Ok(bridge) => bridge,
        Err(report) => return answer(&app, report, say_save),
    };
    let work = Work { app: &app, bridge };
    let report = work.save(&area_id, &revision, &change).await;
    answer(&app, report, say_save)
}

/// Deletes the area. Where this app lights it, Hue leaves the running mode first.
#[tauri::command]
pub async fn delete_hue_area<R: Runtime>(
    app: AppHandle<R>,
    bridge_ip: String,
    username: String,
    area_id: String,
    revision: String,
) -> HueAreaChangeResult {
    let bridge = match bridge_at(&bridge_ip, &username) {
        Ok(bridge) => bridge,
        Err(report) => return answer(&app, report, say_delete),
    };
    let work = Work { app: &app, bridge };
    let report = work.delete(&area_id, &revision).await;
    answer(&app, report, say_delete)
}

/// Takes back the change `undo_id` names.
#[tauri::command]
pub async fn undo_hue_area_change<R: Runtime>(
    app: AppHandle<R>,
    bridge_ip: String,
    username: String,
    undo_id: u64,
) -> HueAreaChangeResult {
    let bridge = match bridge_at(&bridge_ip, &username) {
        Ok(bridge) => bridge,
        Err(report) => return answer(&app, report, say_undo),
    };
    let work = Work { app: &app, bridge };
    let report = work.undo(undo_id).await;
    answer(&app, report, say_undo)
}

/// The user said yes to changing an area that was not made here.
#[tauri::command]
pub async fn allow_hue_area_change<R: Runtime>(
    app: AppHandle<R>,
    area_id: String,
) -> CommandStatus {
    if !is_safe_resource_id(&area_id) {
        return allow_status(
            "HUE_AREA_INVALID",
            "That is no area's id.",
            Some("areaId".to_string()),
        );
    }
    match keep(&app, move |state| allow(state, &area_id)).await {
        Ok(()) => allow_status("HUE_AREA_ALLOWED", "The area may be changed.", None),
        Err(error) => allow_status(
            "HUE_AREA_NOT_KEPT",
            "The answer could not be saved.",
            Some(error),
        ),
    }
}

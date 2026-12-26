//! What a window does to one light, by its id. Each answers with a code and the list as it is by then,
//! and none rejects.

use std::time::Duration;

use log::{info, warn};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::adding::{asks, follows};
use super::brand_rows;
use super::change::{update_in, Refusal};
use super::found_blink::{self, NoBlink};
use super::host::{Found, Hosted};
use super::list::{note_changed, note_hue_answered, snapshot};
use super::roster::Roster;
use super::saved::{self, address, Device, Hue, Saved};
use super::search::offers;
use super::switch::{forget_strip, put_back};
use super::wire::{LightBrand, LightBrandOffer, LightCommandResult, HUE_LIGHT_ID};
use crate::commands::device_connection::connect_port;
use crate::commands::hue::health::HueHealthMonitor;
use crate::commands::hue::state_store::{
    acquire_hue_runtime, HueRuntimeState, HueRuntimeStateStore,
};
use crate::commands::lighting_mode::hue_driver::hue_output_for;
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, follow_saved_strips, output_connected, prepare_hue_restart,
    run_hue_restart, ApplyOutputsRequest, ConnectedBy, LightingOrigin,
};
use crate::commands::lighting_mode::snapshot::LightingPhase;
use crate::commands::lighting_mode::tuning::ScenePlay;
use crate::commands::lighting_mode::{
    blink_strip, later, revive_borrowed_queued, BlinkRefusal, LightingModeConfig, LightingModeKind,
    LightingRuntimeState,
};
use crate::commands::local_outputs::{
    self, disconnect_serial_with, LocalOutputRegistry, NotLetGo, UsbOutputPlan,
};
use crate::commands::local_reconnect::{retry_wled, saved_wled};
use crate::commands::runtime_telemetry::{send_trouble, RuntimeTelemetryState};
use crate::commands::shell_state::{update_as_user, ShellStateStore};
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::{ask_wled, let_go_of_wled, WledDeviceInfo};

fn answer<R: Runtime>(app: &AppHandle<R>, status: CommandStatus) -> LightCommandResult {
    LightCommandResult {
        status,
        snapshot: snapshot(app),
    }
}

// One constructor for each command: the contract check reads its codes there.

fn update_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn blink_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn retry_status(code: &str, message: &str) -> CommandStatus {
    CommandStatus::new(code, message, None)
}

fn forget_status(code: &str, message: &str, details: Option<String>) -> CommandStatus {
    CommandStatus::new(code, message, details)
}

fn saved_lights<R: Runtime>(app: &AppHandle<R>) -> Saved {
    app.state::<ShellStateStore>()
        .with_state(|state| state.map(saved::read).unwrap_or_default())
}

/// Work that waits for the disk, off the async workers.
pub(super) async fn off_the_workers<R: Runtime, T: Send + 'static>(
    app: &AppHandle<R>,
    work: impl FnOnce(&AppHandle<R>) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let app = app.clone();
    tauri::async_runtime::spawn_blocking(move || work(&app))
        .await
        .unwrap_or_else(|error| Err(format!("the write died: {error}")))
}

/// Every brand there is, whether this computer can reach one, and what the user has to do for it.
#[tauri::command]
pub async fn get_light_brands<R: Runtime>(app: AppHandle<R>) -> Vec<LightBrandOffer> {
    LightBrand::all(&offers(&app))
}

/// Everything the user sets on a light, but not whether it is on.
#[tauri::command]
pub async fn update_light<R: Runtime>(
    app: AppHandle<R>,
    id: String,
    change: Value,
) -> LightCommandResult {
    let status = update_with(&app, id, change).await;
    answer(&app, status)
}

async fn update_with<R: Runtime>(app: &AppHandle<R>, id: String, change: Value) -> CommandStatus {
    let edited = off_the_workers(app, move |app| {
        let offered = offers(app);
        let mut edited = Ok(());
        update_as_user(app, |state| {
            edited = update_in(state, &id, &change, &offered);
            edited.is_ok()
        })?;
        Ok(edited)
    });
    match edited.await {
        Ok(Ok(())) => update_status("LIGHT_UPDATED", "The light was changed.", None),
        Ok(Err(Refusal::NotFound)) => {
            update_status("LIGHT_NOT_FOUND", "There is no such light.", None)
        }
        Ok(Err(Refusal::Invalid(field))) => update_status(
            "LIGHT_INVALID",
            "The change names a field or a value this light cannot have.",
            Some(field),
        ),
        Err(error) => update_status("LIGHT_NOT_SAVED", "The change was not saved.", Some(error)),
    }
}

/// Three beats of white on this light alone, over whatever runs. Answers once they are over.
#[tauri::command]
pub async fn blink_light<R: Runtime>(app: AppHandle<R>, id: String) -> LightCommandResult {
    let status = blink_with(&app, &id).await;
    answer(&app, status)
}

async fn blink_with<R: Runtime>(app: &AppHandle<R>, id: &str) -> CommandStatus {
    let saved = saved_lights(app);
    if id == HUE_LIGHT_ID && saved.hue.is_some() {
        return blink_status(
            "LIGHT_UNSUPPORTED",
            "The lights of a Hue area blink one by one, on its own page.",
            None,
        );
    }
    let is_a_brands = saved.brands.iter().any(|row| row.id == id);
    if is_a_brands && saved.driven_rows(&offers(app)).all(|row| row.id != id) {
        return blink_status("LIGHT_NOT_REACHED", "This build does not drive it.", None);
    }
    if !is_a_brands && saved.strips.iter().all(|strip| strip.id != id) {
        return blink_status("LIGHT_NOT_FOUND", "There is no such light.", None);
    }
    match blink_strip(app, id).await {
        Ok(()) => blink_status("LIGHT_BLINKED", "The light blinked.", None),
        Err(BlinkRefusal::Busy) => blink_status(
            "LIGHT_BUSY",
            "A test or a preview scene has the lights.",
            None,
        ),
        Err(BlinkRefusal::NotReached(details)) => {
            blink_status("LIGHT_NOT_REACHED", "The light took no picture.", details)
        }
    }
}

/// The same on a light that was found and is not in the list yet, by its `found_id`. It is as it was once this answers.
#[tauri::command]
pub async fn blink_found<R: Runtime>(app: AppHandle<R>, found_id: String) -> LightCommandResult {
    let blinked = found_blink::blink(&app, &found_id).await;
    info!("[blink] {found_id}, which is no light yet: {blinked:?}");
    let status = match blinked {
        Ok(()) => blink_status("LIGHT_BLINKED", "The light blinked.", None),
        Err(NoBlink::Gone) => blink_status("LIGHT_NOT_FOUND", "It is not there any more.", None),
        Err(NoBlink::Unsupported) => blink_status(
            "LIGHT_UNSUPPORTED",
            "It is a light already, or none that can blink before it is one.",
            None,
        ),
        Err(NoBlink::NotReached(details)) => {
            blink_status("LIGHT_NOT_REACHED", "The light took no picture.", details)
        }
    };
    answer(&app, status)
}

/// One try at a light now. Answers before it is over: the list says what it comes to.
#[tauri::command]
pub async fn retry_light<R: Runtime>(app: AppHandle<R>, id: String) -> LightCommandResult {
    let status = retry_with(&app, &id, ask_wled);
    answer(&app, status)
}

pub(super) fn retry_with<R, Ask>(app: &AppHandle<R>, id: &str, ask: Ask) -> CommandStatus
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + 'static,
{
    let saved = saved_lights(app);
    let tried = if id == HUE_LIGHT_ID {
        saved.hue.map(|hue| retry_hue(app, &hue))
    } else if let Some(row) = saved.brands.iter().find(|row| row.id == id) {
        let is_driven = saved.driven_rows(&offers(app)).any(|row| row.id == id);
        Some(row.on && is_driven && retry_a_thread(app, id))
    } else {
        let strip = saved.strips.into_iter().find(|strip| strip.id == id);
        strip.map(|strip| strip.on && retry_strip(app, strip.device, ask))
    };
    match tried {
        None => retry_status("LIGHT_NOT_FOUND", "There is no such light."),
        Some(false) => retry_status(
            "LIGHT_SWITCHED_OFF",
            "The light is off, so there is nothing to try.",
        ),
        Some(true) => {
            info!("[lights] {id}: one more try");
            retry_status("LIGHT_RETRYING", "The light is being tried again.")
        }
    }
}

/// What runs is asked for the light once more, as by a press of its switch. With nothing running the light is asked
/// how it is, and what comes of that stands in the list.
fn retry_a_thread<R: Runtime>(app: &AppHandle<R>, id: &str) -> bool {
    let Some(light) = app
        .try_state::<Roster>()
        .and_then(|roster| roster.light(id))
    else {
        return false;
    };
    let shown = app.state::<LightingRuntimeState>().snapshot.read();
    let runs = shown.active && shown.mode.kind != LightingModeKind::Off;
    let (of, id) = (app.clone(), id.to_string());
    if runs {
        // Its plug may be in again.
        light.slot.found(Found::Again);
        later(app, async move { follows(&of, &id, true).await });
        return true;
    }
    later(app, async move {
        let store = of.state::<ShellStateStore>();
        let row = store.with_state(|state| brand_rows::stored(state?, &id));
        let Some(row) = row else { return };
        // Through its own thread, which tells how it went.
        let looked = asks(&of, &row, |threads, light| threads.looks_at(light)).await;
        info!("[lights] {id} was asked: {:?}", looked.err());
        note_changed(&of);
    });
    true
}

/// False when there is nothing to try.
fn retry_strip<R, Ask>(app: &AppHandle<R>, device: Device, ask: Ask) -> bool
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send + 'static,
{
    let registry = app.state::<LocalOutputRegistry>();
    let facts = registry.facts();
    let app_now = app.clone();
    match device {
        Device::None | Device::Unknown(_) => false,
        Device::Serial(port) => {
            if facts.serial.get(&port).is_some_and(|entry| entry.connected) {
                ask_the_mode_again(app, &UsbOutputPlan::Serial(port));
            } else {
                later(app, async move {
                    connect_port(&app_now, &port, ConnectedBy::Retry).await;
                });
            }
            true
        }
        Device::Wled { ip, .. } => match facts.wled {
            None => {
                // The registry holds one device, the first of those that are on.
                if saved_wled(app).is_none_or(|first| first.ip.trim() != ip) {
                    return false;
                }
                let asked = facts.wled_restore.is_some_and(|told| told.status.is_none());
                if !asked {
                    later(app, async move { retry_wled(&app_now, ask).await });
                }
                true
            }
            Some(config) if Some(config.ip) != address(&ip) => false,
            Some(config) if facts.wled_reachable => {
                ask_the_mode_again(app, &UsbOutputPlan::Wled(config));
                true
            }
            Some(_) => {
                tauri::async_runtime::spawn_blocking(move || ask_silent_wled(&app_now, &ip, ask));
                true
            }
        },
    }
}

/// The run that asked the strip and did not get it counts as not having asked, and the running mode is
/// applied as when a strip joins.
fn ask_the_mode_again<R: Runtime>(app: &AppHandle<R>, output: &UsbOutputPlan) {
    let registry = app.state::<LocalOutputRegistry>();
    if registry.facts().run.writes(output) && worker_stopped(app) {
        return choose_the_mode_again(app);
    }
    if registry.forget_failure(output) {
        note_changed(app);
    }
    output_connected(app, output, ConnectedBy::Retry);
}

/// The bound WLED device answers, so it can be sent to again. One that the last run asked for and did not get is
/// asked for once more; false where there is none.
pub(crate) fn wled_can_be_reached<R: Runtime>(app: &AppHandle<R>) -> bool {
    let facts = app.state::<LocalOutputRegistry>().facts();
    let Some(output) = facts.wled.map(UsbOutputPlan::Wled) else {
        return false;
    };
    let failed = facts.run.failure_of(&output).is_some();
    if failed {
        ask_the_mode_again(app, &output);
    }
    failed
}

fn worker_stopped<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.try_state::<RuntimeTelemetryState>()
        .is_some_and(|telemetry| send_trouble(&telemetry.shared_snapshot()).worker_stopped)
}

/// A worker that ended on a panic is started anew by nothing but a request that names the mode it ran. It
/// picks no light: under an app's the kind is the app's, and saved it would be the user's own. The worker
/// of a picture or a test ran no mode, and the snapshot never shows it.
fn choose_the_mode_again<R: Runtime>(app: &AppHandle<R>) {
    let of = app.clone();
    later(app, async move {
        let app = of;
        match revive_borrowed_queued(app.clone()).await {
            Ok(false) => {}
            Ok(true) => return,
            Err(error) => return warn!("[lights] the picture did not start again: {error}"),
        }
        let shown = app.state::<LightingRuntimeState>().snapshot.read();
        let kind = shown.mode.kind;
        if kind == LightingModeKind::Off {
            return;
        }
        // Without a payload the mode keeps its own settings.
        let request = ApplyOutputsRequest {
            mode: Some(LightingModeConfig {
                kind,
                ..LightingModeConfig::default()
            }),
            targets: None,
            lights: None,
            origin: LightingOrigin::User,
            scene: Some(ScenePlay {
                level: None,
                adjusts: true,
            }),
        };
        if let Err(error) = apply_outputs_with(&app, request).await {
            warn!("[lights] the mode did not start again: {error}");
        }
    });
}

/// The bound device again, ahead of the next look at it. The mode has gone on sending to it.
fn ask_silent_wled<R, Ask>(app: &AppHandle<R>, ip: &str, ask: Ask)
where
    R: Runtime,
    Ask: Fn(&str) -> Result<WledDeviceInfo, CommandStatus>,
{
    let registry = app.state::<LocalOutputRegistry>();
    let Some((bound, generation)) = registry.wled_probe_target() else {
        return;
    };
    if Some(bound) == address(ip) && ask(ip).is_ok() {
        if let Some(snapshot) = registry.wled_reachability(bound, generation, true) {
            local_outputs::announce(app, snapshot);
        }
    }
}

/// What was against it is over, the bridge is asked at once, and the mode that runs gets a fresh stream,
/// also in place of one that is up: the lamps can be dark under it.
fn retry_hue<R: Runtime>(app: &AppHandle<R>, hue: &Hue) -> bool {
    if !hue.on {
        return false;
    }
    note_hue_answered(app);
    if let Some(monitor) = app.try_state::<HueHealthMonitor>() {
        monitor.retry();
    }
    let lights = app.state::<LightingRuntimeState>().snapshot.read();
    let live = hue_output_for(app).is_some_and(|output| output.current().is_some());
    let runtime = app
        .try_state::<HueRuntimeStateStore>()
        .map(|store| acquire_hue_runtime(&store.runtime).state.clone());
    // To start it over would begin the wait again.
    let starting =
        lights.phase == LightingPhase::StartingHue || runtime == Some(HueRuntimeState::Starting);
    if starting {
        return true;
    }
    if live && worker_stopped(app) {
        choose_the_mode_again(app);
    } else if hue.has_key && hue.has_area {
        if let Ok(restart) = prepare_hue_restart(app) {
            let of = app.clone();
            later(app, async move {
                if let Err(error) = run_hue_restart(&of, restart).await {
                    warn!("[lights] Hue did not start again: {error}");
                }
            });
        }
    }
    true
}

/// Off the light and out of the list, with its name, layout and hardware. What the room map drew of it
/// stays.
#[tauri::command]
pub async fn forget_light<R: Runtime>(app: AppHandle<R>, id: String) -> LightCommandResult {
    let status = forget_with(&app, id).await;
    answer(&app, status)
}

/// How long somebody who forgets a light waits for it to be put back. The host goes on with it after that.
const PUT_BACK: Duration = Duration::from_secs(3);

/// The write takes its thread, which puts it back. What runs has a turn, as after a switch-off: it ends with the
/// last light.
pub(super) async fn forget_brand_row<R: Runtime>(
    app: &AppHandle<R>,
    id: String,
    patience: Duration,
) -> CommandStatus {
    let forgotten = id.clone();
    let light = app
        .try_state::<Roster>()
        .and_then(|roster| roster.light(&id));
    let removed = off_the_workers(app, move |app| {
        update_as_user(app, |state| brand_rows::forget(state, &id))
    });
    match removed.await {
        Ok(Some(_)) => {
            info!("[lights] {forgotten} forgotten");
            if let Some(light) = light {
                follows(app, &forgotten, false).await;
                if !is_put_back(&light, patience).await {
                    return forget_status(
                        "LIGHT_FORGET_PARTIAL",
                        "The light was forgotten and is still being put back.",
                        Some("light".to_string()),
                    );
                }
            }
            forget_status("LIGHT_FORGOTTEN", "The light was forgotten.", None)
        }
        Ok(None) => forget_status("LIGHT_NOT_FOUND", "There is no such light.", None),
        Err(error) => forget_status(
            "LIGHT_NOT_SAVED",
            "The light was not forgotten.",
            Some(error),
        ),
    }
}

/// It shows nothing of ours, by the end of its thread or of `patience`.
async fn is_put_back(light: &Hosted, patience: Duration) -> bool {
    let (tells, is_over) = tokio::sync::oneshot::channel();
    light.when_over(move || {
        // Nobody may be waiting any more.
        let _ = tells.send(());
    });
    let _ = tokio::time::timeout(patience, is_over).await;
    !light.report().owes
}

async fn forget_with<R: Runtime>(app: &AppHandle<R>, id: String) -> CommandStatus {
    let not_found = || forget_status("LIGHT_NOT_FOUND", "There is no such light.", None);
    let not_saved = |error| {
        forget_status(
            "LIGHT_NOT_SAVED",
            "The light was not forgotten.",
            Some(error),
        )
    };
    if id == HUE_LIGHT_ID {
        return match saved_lights(app).hue {
            Some(_) => forget_status(
                "LIGHT_UNSUPPORTED",
                "The Hue Bridge is forgotten on its own page.",
                None,
            ),
            None => not_found(),
        };
    }
    if saved_lights(app).brands.iter().any(|row| row.id == id) {
        return forget_brand_row(app, id, PUT_BACK).await;
    }
    let forgotten = id.clone();
    // Out of the file first: a light that is let go of and still saved would come back at the launch.
    let removed = off_the_workers(app, move |app| {
        let mut removed = None;
        update_as_user(app, |state| {
            let device_of = |lights: Saved| {
                let strip = lights.strips.into_iter().find(|strip| strip.id == id);
                strip.map(|strip| strip.device)
            };
            let Some(device) = device_of(saved::read(state)) else {
                return false;
            };
            let Some(strip) = forget_strip(state, &id) else {
                return false;
            };
            let left = saved::read(state).strips;
            let shared = left.iter().any(|other| other.device.is_same(&device));
            removed = Some((strip, device, shared));
            true
        })?;
        Ok(removed)
    });
    let (strip, device, shared) = match removed.await {
        Ok(Some(removed)) => removed,
        Ok(None) => return not_found(),
        Err(error) => return not_saved(error),
    };
    let ran = app
        .try_state::<LightingRuntimeState>()
        .is_some_and(|lighting| lighting.snapshot.read().active);
    let kept = if shared {
        None
    } else {
        let_go_of(app, &device).await.err()
    };
    if let Some(error) = kept {
        let back = off_the_workers(app, move |app| {
            update_as_user(app, |state| put_back(state, strip)).map(|_| ())
        });
        if let Err(error) = back.await {
            warn!(
                "[lights] {forgotten} is still lit and could not be put back in the list: {error}"
            );
        }
        return not_saved(error);
    }
    follow_saved_strips(app, ran).await;
    info!("[lights] {forgotten} forgotten");
    forget_status("LIGHT_FORGOTTEN", "The light was forgotten.", None)
}

/// `Err` when the lighting still writes to it.
async fn let_go_of<R: Runtime>(app: &AppHandle<R>, device: &Device) -> Result<(), String> {
    match device {
        Device::None | Device::Unknown(_) => Ok(()),
        Device::Serial(port) => match disconnect_serial_with(app, port).await {
            Err(NotLetGo::StillLit(error)) => Err(error),
            Ok(()) | Err(NotLetGo::NotConnected) => Ok(()),
        },
        Device::Wled { ip, .. } => match address(ip) {
            Some(addr) => let_go_of_wled(app, addr).await,
            None => Ok(()),
        },
    }
}

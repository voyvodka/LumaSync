//! What plays while something is set on the screen: Ambilight, on the user's settings, for the picture that is
//! there or for one of the app's own. A scene owns the lights while it plays and gives them back when it is
//! over: the mode it interrupted returns with the settings as saved, and a user's mode change from anywhere
//! ends the scene and wins. The session is over with its scene.
//!
//! One of the app's own pictures is a full-screen window under the overlay, built and shown before Ambilight
//! starts. On macOS the capture leaves the whole app out during a session; that window is excepted, and only
//! once it is on screen, since ScreenCaptureKit lists no window that is not. Its page draws black until the
//! session says what plays, which happens after both.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime};

use super::session::{
    answer, emit_session, end_session, end_session_of, not_open, refusal, EndedBy, EndedScene,
    OnScreenResult, OnScreenState, SceneSet, ON_SCREEN_NOT_OPEN, ON_SCREEN_OPEN_FAILED,
    ON_SCREEN_UPDATED,
};
use super::windows::{
    build_picture, next_picture_label, picture_window_number, raise_in_order, reuse_on_display,
};
use crate::commands::ambilight_capture;
use crate::commands::lighting_mode::latency::LatencyResult;
use crate::commands::lighting_mode::later;
use crate::commands::lighting_mode::outputs::{
    borrow_hue_for_picture, latest_choice, return_hue_from_pictures, wake_bridge_waits, PictureHue,
};
use crate::commands::lighting_mode::preview_scene::{
    publish_dragged, scene_wants_hue, start_scene_queued_for, stop_scenes_queued, SceneLighting,
    ScenePress, SceneRestore,
};
use crate::commands::main_thread::on_main;
use crate::commands::status::CommandStatus;
use crate::commands::window_visibility::hide_page_over_others;
use crate::events::ON_SCREEN_DELAY_EVENT;

const ON_SCREEN_CLOSED: &str = "ON_SCREEN_CLOSED";
const ON_SCREEN_NO_OUTPUT: &str = "ON_SCREEN_NO_OUTPUT";
const ON_SCREEN_CAPTURE_DENIED: &str = "ON_SCREEN_CAPTURE_DENIED";
const ON_SCREEN_RESTORE_FAILED: &str = "ON_SCREEN_RESTORE_FAILED";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SceneKind {
    /// What the user has on the screen.
    Screen,
    /// A picture of many colours, for a screen that has none.
    Colour,
    /// A flashing one, for the delay to be seen and measured.
    Delay,
}

/// `TEST_SCENES` in `src/shared/contracts/onScreen.ts`: what the app's own picture draws. The page draws it, and the
/// lights are the same for each.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TestScene {
    #[default]
    EdgeTour,
    Spiral,
    Sunset,
    ColorFields,
    Letterbox,
}

impl SceneKind {
    pub(super) fn has_window(self) -> bool {
        self != Self::Screen
    }
}

/// The capture filter waits for ScreenCaptureKit, so off the async workers.
async fn except_from_exclusion(window: Option<u32>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        ambilight_capture::set_capture_excepted_window(window);
    })
    .await;
}

/// Hidden for the next scene rather than destroyed, as the overlay is kept: a
/// destroyed webview window is never freed.
pub(super) fn park_scene_window<R: Runtime>(
    app: &AppHandle<R>,
    state: &OnScreenState,
    label: String,
) {
    if let Some(window) = app.get_webview_window(&label) {
        match hide_page_over_others(&window) {
            Ok(()) => state.set_idle_scene(label),
            Err(error) => {
                log::warn!("[on-screen] scene window {label} not hidden: {error}");
                let _ = window.destroy();
            }
        }
    }
}

/// What a scene that is over leaves on the screen goes, and its session with it. The session has let go of the
/// scene already, so one started meanwhile has a window of its own. Blocks on the capture filter.
fn clear_screen_blocking<R: Runtime>(
    app: &AppHandle<R>,
    window: Option<String>,
    session: Option<u64>,
    by: EndedBy,
) {
    let state = app.state::<OnScreenState>();
    if let Some(label) = window {
        park_scene_window(app, &state, label);
    }
    if !state.has_scene_window() {
        ambilight_capture::set_capture_excepted_window(None);
    }
    if !state.has_scene() {
        end_session_of(app, session, by);
    }
    emit_session(app);
}

async fn clear_screen<R: Runtime>(app: &AppHandle<R>, ended: EndedScene, by: EndedBy) {
    let app = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        clear_screen_blocking(&app, ended.window, ended.session, by);
    })
    .await;
}

/// The filter waits for ScreenCaptureKit, and the end of a session can run on the main thread.
pub(super) fn except_no_window_later<R: Runtime>(app: &AppHandle<R>) {
    later(app, async { except_from_exclusion(None).await });
}

/// The scene of press `press` does not play after all: what it put on the screen goes, then what
/// it took of the lights. A scene pressed since goes on in the same window.
async fn abandon<R: Runtime>(app: &AppHandle<R>, press: u64) {
    let state = app.state::<OnScreenState>();
    if let Some(ended) = state.abandon_scene(press) {
        clear_screen(app, ended, EndedBy::Failed).await;
        // Not waited for: it can stand behind a slow bridge, and the page waits for the answer.
        give_lights_back_later(app, press);
    }
}

/// A start that did not take: why, in the codes of the wire.
fn scene_start_failure(status: CommandStatus) -> (&'static str, &'static str, Option<String>) {
    let details = Some(format!(
        "{}: {} {}",
        status.code,
        status.message,
        status.details.as_deref().unwrap_or_default()
    ));
    let denied = status
        .details
        .as_deref()
        .is_some_and(|d| d.contains("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    if denied {
        (
            ON_SCREEN_CAPTURE_DENIED,
            "Screen recording is not allowed, so Ambilight cannot see the picture.",
            details,
        )
    } else {
        (
            ON_SCREEN_OPEN_FAILED,
            "Ambilight could not start for it.",
            details,
        )
    }
}

/// Another press came while this start was on its way; what it asks for is up to it.
fn overtaken<R: Runtime>(app: &AppHandle<R>) -> OnScreenResult {
    answer(
        app.state::<OnScreenState>().session(),
        ON_SCREEN_NOT_OPEN,
        "Another press came before the lights were there.",
    )
}

/// Why a scene has no window.
enum NoWindow {
    Overtaken,
    NotOpen,
    Refused(String),
}

/// The scene's place on the lit screen: its window under the overlay, or the user's own picture with no window
/// of ours on it. One start at a time, or two would each build a window and one of them would belong to nobody.
async fn take_place<R: Runtime>(
    app: &AppHandle<R>,
    kind: SceneKind,
    press: u64,
) -> Result<(), NoWindow> {
    let state = app.state::<OnScreenState>();
    let _building = state.scene_build.lock().await;
    if !state.is_last_press(press) {
        return Err(NoWindow::Overtaken);
    }
    let Some(target) = state.scene_target() else {
        return Err(NoWindow::NotOpen);
    };
    if !kind.has_window() {
        let left = state.take_scene_window();
        if !state.adopt_scene_window(None) {
            return Err(NoWindow::NotOpen);
        }
        if let Some(label) = left {
            park_scene_window(app, &state, label);
            except_from_exclusion(None).await;
        }
        if state.show_next_scene(kind) {
            emit_session(app);
        }
        return Ok(());
    }
    if let Some(label) = target.scene_label {
        // The next one in place: whatever came up over it since goes under it again.
        let order = [label, target.over_scene];
        let handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || raise_in_order(&handle, &order)) {
            log::warn!("[on-screen] the picture was not raised: {error}");
        }
        if state.show_next_scene(kind) {
            emit_session(app);
        }
        return Ok(());
    }
    let (display, over_scene) = (target.display, target.over_scene);
    let idle = state.take_idle_scene();
    let reused = idle.clone();
    // The kept window when it is still there; a fresh label otherwise, since
    // a label stays reserved until its destroy completes.
    let built = on_main(app, move |app| {
        let built = match idle.and_then(|label| app.get_webview_window(&label)) {
            Some(window) => reuse_on_display(&window, &display)
                .map(|()| (window.label().to_string(), picture_window_number(&window))),
            None => {
                let label = next_picture_label();
                build_picture(app, &label, &display).map(|number| (label, number))
            }
        };
        if let Ok((label, _)) = &built {
            raise_in_order(app, &[label.clone(), over_scene]);
        }
        built
    })
    .await
    .and_then(|built| built);
    let (label, number) = match built {
        Ok(built) => built,
        Err(reason) => {
            if let Some(label) = reused {
                park_scene_window(app, &state, label);
            }
            return Err(NoWindow::Refused(reason));
        }
    };
    if !state.adopt_scene_window(Some(&label)) {
        park_scene_window(app, &state, label);
        return Err(NoWindow::NotOpen);
    }
    if state.show_next_scene(kind) {
        emit_session(app);
    }
    // Before the next look at the presses: a scene pressed meanwhile plays in this window.
    except_from_exclusion(number).await;
    if !state.is_last_press(press) {
        return Err(NoWindow::Overtaken);
    }
    Ok(())
}

/// What a start of the lights came to, on the wire: the scene is playing, or what it had is given
/// back.
async fn settle_start<R: Runtime>(
    app: &AppHandle<R>,
    kind: SceneKind,
    press: u64,
    outcome: Result<SceneLighting, String>,
) -> Result<OnScreenResult, String> {
    let state = app.state::<OnScreenState>();
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => {
            abandon(app, press).await;
            return Err(error);
        }
    };
    let (code, message, details) = match outcome {
        SceneLighting::Running { .. } => {
            return match state.set_scene(press, kind) {
                SceneSet::Playing(session) => {
                    emit_session(app);
                    // What was dragged after it had read the room.
                    lights_follow(app);
                    Ok(answer(session, ON_SCREEN_UPDATED, "Ambilight runs for it."))
                }
                // Its place went while its lights came up. A mode change took both, and
                // then there is no scene to stop; an end of the session can have come
                // before the lights were there to give back.
                SceneSet::Superseded => {
                    stop_scenes_queued(app.clone(), press).await?;
                    emit_session(app);
                    Ok(overtaken(app))
                }
                SceneSet::Closed => {
                    stop_scenes_queued(app.clone(), press).await?;
                    Ok(not_open())
                }
            };
        }
        SceneLighting::Overtaken => {
            abandon(app, press).await;
            return Ok(overtaken(app));
        }
        SceneLighting::NoOutput => (
            ON_SCREEN_NO_OUTPUT,
            "No strip, WLED panel or Hue stream to light.",
            None,
        ),
        SceneLighting::NobodyThere => (
            ON_SCREEN_OPEN_FAILED,
            "The lights are off for a user who is away.",
            Some("away".to_string()),
        ),
        SceneLighting::Failed(status) => scene_start_failure(status),
    };
    abandon(app, press).await;
    Ok(refusal(state.session(), code, message, details))
}

/// Whatever the scenes up to press `press` borrowed goes back, behind the change of the lights that
/// ended them.
fn return_hue_later<R: Runtime>(app: &AppHandle<R>, press: u64) {
    let of = app.clone();
    later(app, async move {
        return_hue_from_pictures(&of, press).await;
    });
}

/// The lights back to the mode the scenes up to press `press` interrupted, then Hue.
async fn give_lights_back<R: Runtime>(app: &AppHandle<R>, press: u64) {
    if let Err(error) = stop_scenes_queued(app.clone(), press).await {
        log::warn!("[on-screen] the lights did not come back after the scene: {error}");
    }
    return_hue_from_pictures(app, press).await;
}

/// The session is over, whatever became of its windows.
pub(super) fn lights_go_back_later<R: Runtime>(app: &AppHandle<R>, press: u64) {
    wake_bridge_waits(app);
    give_lights_back_later(app, press);
}

fn give_lights_back_later<R: Runtime>(app: &AppHandle<R>, press: u64) {
    let of = app.clone();
    later(app, async move { give_lights_back(&of, press).await });
}

/// A light test was asked for (`start_led_test_pattern`). Counted now, not in its turn, or a scene that
/// waits for the bridge would start its lights over it.
pub(crate) fn test_pressed<R: Runtime>(app: &AppHandle<R>) {
    if let Some(state) = app.try_state::<OnScreenState>() {
        state.press_test();
        wake_bridge_waits(app);
    }
}

/// The user chose the lights: the scene leaves the screen now, where the choice itself can wait on a slow
/// bridge. Its lights go in the choice's turn. The press, for `choice_answered`, when there was a scene.
pub(crate) fn choice_pressed<R: Runtime>(app: &AppHandle<R>) -> Option<u64> {
    let ended = app.try_state::<OnScreenState>()?.end_scene_for_choice()?;
    wake_bridge_waits(app);
    let (of, press) = (app.clone(), ended.press);
    later(app, async move {
        clear_screen(&of, ended, EndedBy::ModeChosen).await;
    });
    Some(press)
}

/// The choice behind `choice_pressed` had its turn. One that was refused, or overtaken, left the scene its
/// lights.
pub(crate) fn choice_answered<R: Runtime>(app: &AppHandle<R>, press: Option<u64>) {
    if let Some(press) = press {
        give_lights_back_later(app, press);
    }
}

/// Play `kind` for the open session: its place on the screen, then Ambilight on the user's settings. With a scene
/// already playing it switches in place, keeping the mode the first one interrupted. The strip does not wait for
/// a Hue bridge: with its stream down, Hue joins once it is up.
pub(crate) async fn start_scene<R: Runtime>(
    app: AppHandle<R>,
    kind: SceneKind,
) -> Result<OnScreenResult, String> {
    let app = &app;
    let state = app.state::<OnScreenState>();
    let choice = latest_choice(app);
    let Some(number) = state.press_start() else {
        return Ok(not_open());
    };
    emit_session(app);
    let press = ScenePress { number, choice };
    if let Err(none) = take_place(app, kind, number).await {
        abandon(app, number).await;
        return Ok(match none {
            NoWindow::Overtaken => overtaken(app),
            NoWindow::NotOpen => not_open(),
            NoWindow::Refused(reason) => refusal(
                state.session(),
                ON_SCREEN_OPEN_FAILED,
                "The picture's window could not be opened.",
                Some(reason),
            ),
        });
    }
    let reader = app.clone();
    let wants_hue = tauri::async_runtime::spawn_blocking(move || scene_wants_hue(&reader))
        .await
        .map_err(|error| format!("LIGHTING_TRANSITION_WORKER_FAILED: {error}"))?;

    // Past here a window is up: no way out may leave it over the display.
    let outcome = start_scene_queued_for(app.clone(), kind, press).await;
    if !wants_hue {
        return settle_start(app, kind, number, outcome).await;
    }
    // Asked of the start, since a stream that was up can have gone with the end of the scene before.
    let on_hue = matches!(outcome, Ok(SceneLighting::Running { on_hue: true, .. }));
    let started = match outcome {
        // Hue is all there is: nothing plays until its stream is up.
        Ok(SceneLighting::NoOutput) => None,
        outcome => {
            let started = settle_start(app, kind, number, outcome).await?;
            if started.status.code != ON_SCREEN_UPDATED {
                return Ok(started);
            }
            Some(started)
        }
    };
    let presses = app.clone();
    let hue = borrow_hue_for_picture(app, number, choice, move || {
        let state = presses.state::<OnScreenState>();
        !state.scene_ended_since(number)
    })
    .await;
    // Held from here on, by the press that is the last one; an overtaking one has its own.
    Ok(match (hue, started) {
        (PictureHue::Up, started) if !on_hue => {
            let outcome = start_scene_queued_for(app.clone(), kind, press).await;
            match (outcome, started) {
                (Ok(SceneLighting::Overtaken), Some(_)) => still_playing_or_over(app, number).await,
                (outcome, _) => settle_start(app, kind, number, outcome).await?,
            }
        }
        (PictureHue::Overtaken, Some(_)) => still_playing_or_over(app, number).await,
        (_, Some(started)) => started,
        (PictureHue::Without, None) => {
            settle_start(app, kind, number, Ok(SceneLighting::NoOutput)).await?
        }
        (_, None) => settle_start(app, kind, number, Ok(SceneLighting::Overtaken)).await?,
    })
}

/// Overtaken with its lights on. What ended it, a test above all, had nothing to end but these. A
/// choice behind it takes the lights and the window in its own turn, and is refused with both left.
async fn still_playing_or_over<R: Runtime>(app: &AppHandle<R>, press: u64) -> OnScreenResult {
    if app.state::<OnScreenState>().scene_ended_since(press) {
        abandon(app, press).await;
    }
    overtaken(app)
}

/// The session is done: its windows go at once, and the mode it interrupted comes back in its turn. The other
/// way round, a change of the lights that waits on a slow bridge kept the screen dark for as long.
pub(crate) async fn stop_scene<R: Runtime>(app: AppHandle<R>) -> Result<OnScreenResult, String> {
    let app = &app;
    let state = app.state::<OnScreenState>();
    if !state.has_scene() {
        return Ok(end_session(app, EndedBy::Done));
    }
    let ended = state.end_scene();
    let press = ended.press;
    wake_bridge_waits(app);
    clear_screen(app, ended, EndedBy::Done).await;
    let restore = stop_scenes_queued(app.clone(), press).await;
    return_hue_later(app, press);
    Ok(match restore? {
        SceneRestore::Off(status) => refusal(
            state.session(),
            ON_SCREEN_RESTORE_FAILED,
            "The lights could not go back to their mode.",
            Some(format!("{}: {}", status.code, status.message)),
        ),
        SceneRestore::Restored | SceneRestore::NotRunning => {
            answer(state.session(), ON_SCREEN_CLOSED, "Closed.")
        }
    })
}

/// Has the lights follow what is dragged, off the caller's thread: a start of the lights holds them for as long as a
/// bridge or a capture takes, and neither the save nor the end of the session waits for that.
pub(super) fn lights_follow<R: Runtime>(app: &AppHandle<R>) {
    if app.state::<OnScreenState>().ask_to_follow() {
        let app = app.clone();
        tauri::async_runtime::spawn_blocking(move || publish_dragged(&app));
    }
}

/// One of the app's own pictures under the overlay, for a screen that has nothing to follow, or the user's again.
#[tauri::command]
pub async fn set_on_screen_picture<R: Runtime>(
    app: AppHandle<R>,
    scene: Option<TestScene>,
) -> Result<OnScreenResult, String> {
    let state = app.state::<OnScreenState>();
    if !state.touch() || state.area_id().is_none() {
        return Ok(not_open());
    }
    let kind = match scene {
        Some(scene) => {
            if state.choose_test_scene(scene) {
                emit_session(&app);
                return Ok(answer(
                    state.session(),
                    ON_SCREEN_UPDATED,
                    "Another picture is drawn.",
                ));
            }
            SceneKind::Colour
        }
        None => SceneKind::Screen,
    };
    start_scene(app.clone(), kind).await
}

/// One sample of the delay, to the session's windows. From the worker thread.
pub fn send_latency<R: Runtime>(app: &AppHandle<R>, result: &LatencyResult) {
    let Some(state) = app.try_state::<OnScreenState>() else {
        return;
    };
    let Some(target) = state.scene_target() else {
        return;
    };
    let overlay = EventTarget::webview_window(target.over_scene.as_str());
    if let Err(error) = app.emit_to(overlay, ON_SCREEN_DELAY_EVENT, result) {
        log::warn!("[on-screen] the delay was not sent: {error}");
    }
}

/// A mode, or a test, took the lights of the scene of press `lit`. Run in that change's turn of the
/// mode-change queue, so a scene start queued behind it finds the session without one.
pub(crate) fn scene_superseded<R: Runtime>(app: &AppHandle<R>, lit: u64, by: EndedBy) {
    let state = app.state::<OnScreenState>();
    match state.supersede_scene(lit) {
        Some(ended) => {
            return_hue_later(app, ended.press);
            clear_screen_blocking(app, ended.window, ended.session, by);
        }
        None => emit_session(app),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_capture_refused_by_the_os_says_so() {
        let denied = CommandStatus::new(
            "AMBILIGHT_MODE_START_FAILED",
            "Ambilight runtime could not start.",
            Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED: SCShareableContent".to_string()),
        );
        assert_eq!(scene_start_failure(denied).0, ON_SCREEN_CAPTURE_DENIED);

        let other = CommandStatus::new(
            "AMBILIGHT_MODE_START_FAILED",
            "Ambilight runtime could not start.",
            Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND".to_string()),
        );
        let (code, _, details) = scene_start_failure(other);
        assert_eq!(code, ON_SCREEN_OPEN_FAILED);
        assert!(details
            .unwrap()
            .contains("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"));
    }
}

//! Test scenes, the "pictures" of the bar: a full-screen window on the captured
//! display, under the twin and the bar, playing a scene that Ambilight captures — the app's own
//! stand-in for an Ambilight test video. A scene owns the lights while it
//! plays and gives them back when it stops: the mode it interrupted returns
//! with the settings as saved, and a user's mode change from anywhere ends the
//! scene and wins.
//!
//! It covers everything, the app included, so it is never up without a way out
//! that needs no other window: a press anywhere on it stops it. The bar, Escape in
//! it, the app's card and the tray stop it as well.
//!
//! The window is built and shown before Ambilight starts. On macOS the capture
//! leaves the whole app out during a session; the scene window is excepted,
//! and only once it is on screen, since ScreenCaptureKit lists no window that
//! is not. The page draws black until the session names its scene, which
//! happens after both.

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, EventTarget, Manager, Runtime};

use super::session::{
    answer, emit_session, not_open, refusal, PreviewSession, PreviewSessionResult,
    PreviewSessionState, SceneSet, PREVIEW_DISPLAY_NOT_FOUND,
};
use super::windows::{
    build_scene, next_scene_label, raise_in_order, reuse_on_display, scene_window_number,
};
use crate::commands::ambilight_capture;
use crate::commands::displays::read_displays;
use crate::commands::lighting_mode::latency::LatencyResult;
use crate::commands::lighting_mode::outputs::{
    borrow_hue_for_picture, latest_choice, return_hue_from_pictures, PictureHue,
};
use crate::commands::lighting_mode::preview_scene::{
    hue_streams, scene_wants_hue, set_scene_black_borders, set_scene_brightness,
    start_scene_queued, stop_scene_queued, SceneLighting, SceneRestore,
};
use crate::commands::lighting_mode::LightingRuntimeState;
use crate::commands::main_thread::on_main;
use crate::commands::status::CommandStatus;
use crate::commands::window_visibility::hide_page_over_others;
use crate::events::PREVIEW_LATENCY_EVENT;

const PREVIEW_SCENE_STARTED: &str = "PREVIEW_SCENE_STARTED";
const PREVIEW_SCENE_STOPPED: &str = "PREVIEW_SCENE_STOPPED";
const PREVIEW_SCENE_UPDATED: &str = "PREVIEW_SCENE_UPDATED";
const PREVIEW_SCENE_NOT_RUNNING: &str = "PREVIEW_SCENE_NOT_RUNNING";
const PREVIEW_SCENE_NO_OUTPUT: &str = "PREVIEW_SCENE_NO_OUTPUT";
const PREVIEW_SCENE_CAPTURE_DENIED: &str = "PREVIEW_SCENE_CAPTURE_DENIED";
const PREVIEW_SCENE_START_FAILED: &str = "PREVIEW_SCENE_START_FAILED";
const PREVIEW_RESTORE_FAILED: &str = "PREVIEW_RESTORE_FAILED";

/// `SceneKind` in `src/shared/contracts/preview.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SceneKind {
    EdgeTour,
    Spiral,
    Sunset,
    ColorFields,
    Letterbox,
    Latency,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartPreviewScenePayload {
    pub kind: SceneKind,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPreviewSceneBrightnessPayload {
    pub brightness: f32,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SetPreviewSceneBlackBordersPayload {
    pub enabled: bool,
}

/// The capture filter waits for ScreenCaptureKit, so off the async workers.
async fn except_from_exclusion(window: Option<u32>) {
    let _ = tauri::async_runtime::spawn_blocking(move || {
        ambilight_capture::set_capture_excepted_window(window);
    })
    .await;
}

/// Hidden for the next scene rather than destroyed, as the twin is kept: a
/// destroyed webview window is never freed.
fn park_scene_window<R: Runtime>(app: &AppHandle<R>, state: &PreviewSessionState, label: String) {
    if let Some(window) = app.get_webview_window(&label) {
        match hide_page_over_others(&window) {
            Ok(()) => state.set_idle_scene(label),
            Err(error) => {
                log::warn!("[preview] scene window {label} not hidden: {error}");
                let _ = window.destroy();
            }
        }
    }
}

/// The scene window goes and the session says no scene plays, at once: a
/// scene started right after finds no window to reuse and builds its own. The
/// lights are the caller's — restored by a stop, or already the user's after a
/// mode change. Blocks on the capture filter.
fn take_down_scene_blocking<R: Runtime>(app: &AppHandle<R>) -> PreviewSession {
    let state = app.state::<PreviewSessionState>();
    let (label, session) = state.clear_scene();
    if let Some(label) = label {
        park_scene_window(app, &state, label);
    }
    ambilight_capture::set_capture_excepted_window(None);
    emit_session(app);
    // Another program may be in front now that nothing holds the bar open.
    super::bar::follow_front_later(app);
    session
}

async fn take_down_scene<R: Runtime>(app: &AppHandle<R>) -> PreviewSession {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || take_down_scene_blocking(&handle))
        .await
        .unwrap_or(PreviewSession::Closed)
}

/// A start that did not take: why, in the popup's codes.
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
            PREVIEW_SCENE_CAPTURE_DENIED,
            "Screen recording is not allowed, so Ambilight cannot see the scene.",
            details,
        )
    } else {
        (
            PREVIEW_SCENE_START_FAILED,
            "Ambilight could not start for the scene.",
            details,
        )
    }
}

/// Another press came while this start was on its way; what it asks for is up to it.
fn overtaken<R: Runtime>(app: &AppHandle<R>) -> PreviewSessionResult {
    let session = app.state::<PreviewSessionState>().listeners_and_session().1;
    answer(
        session,
        PREVIEW_SCENE_NOT_RUNNING,
        "Another press came before the scene started.",
    )
}

/// The scene's window up over the lit screen, with the twin and the bar over it.
/// `Err` is the answer of a start that ends here. One start at a time, or two would
/// each build a window and one of them would belong to nobody.
async fn bring_scene_window<R: Runtime>(
    app: &AppHandle<R>,
    press: u64,
) -> Result<Result<(), PreviewSessionResult>, String> {
    let state = app.state::<PreviewSessionState>();
    let _building = state.scene_build.lock().await;
    if !state.is_last_press(press) {
        return Ok(Err(overtaken(app)));
    }
    let Some(target) = state.scene_target()? else {
        return Ok(Err(not_open()));
    };
    if let Some(label) = target.scene_label {
        // The next one in place: whatever came up over it since goes under it again.
        let mut order = target.over_scene;
        order.insert(0, label);
        let handle = app.clone();
        if let Err(error) = app.run_on_main_thread(move || raise_in_order(&handle, &order)) {
            log::warn!("[preview] the scene was not raised: {error}");
        }
        return Ok(Ok(()));
    }
    let displays = read_displays(app).unwrap_or_default();
    let Some(display) = displays.into_iter().find(|d| d.id == target.display_id) else {
        return Ok(Err(refusal(
            target.session,
            PREVIEW_DISPLAY_NOT_FOUND,
            "The display the preview is on is gone.",
            Some(target.display_id),
        )));
    };
    let idle = state.take_idle_scene();
    let reused = idle.clone();
    let mut over_scene = target.over_scene;
    // The kept window when it is still there; a fresh label otherwise, since
    // a label stays reserved until its destroy completes.
    let built = on_main(app, move |app| {
        let built = match idle.and_then(|label| app.get_webview_window(&label)) {
            Some(window) => reuse_on_display(&window, &display)
                .map(|()| (window.label().to_string(), scene_window_number(&window))),
            None => {
                let label = next_scene_label();
                build_scene(app, &label, &display).map(|(_, number)| (label, number))
            }
        };
        if let Ok((label, _)) = &built {
            over_scene.insert(0, label.clone());
            raise_in_order(app, &over_scene);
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
            return Ok(Err(refusal(
                target.session,
                PREVIEW_SCENE_START_FAILED,
                "The scene window could not be opened.",
                Some(reason),
            )));
        }
    };
    if !state.adopt_scene_window(&label)? {
        park_scene_window(app, &state, label);
        return Ok(Err(not_open()));
    }
    // A stop that came meanwhile found no window to take down.
    if !state.is_last_press(press) {
        take_down_scene(app).await;
        return Ok(Err(overtaken(app)));
    }
    except_from_exclusion(number).await;
    Ok(Ok(()))
}

/// What a start of the lights came to, on the wire: the scene is playing, or its window is
/// taken down again.
async fn settle_start<R: Runtime>(
    app: &AppHandle<R>,
    kind: SceneKind,
    outcome: Result<SceneLighting, String>,
) -> Result<PreviewSessionResult, String> {
    let state = app.state::<PreviewSessionState>();
    let outcome = match outcome {
        Ok(outcome) => outcome,
        Err(error) => {
            take_down_scene(app).await;
            return Err(error);
        }
    };
    let failed = match outcome {
        SceneLighting::Running {
            brightness,
            black_borders,
        } => {
            return match state.set_scene(kind, brightness, black_borders)? {
                SceneSet::Playing(session) => {
                    emit_session(app);
                    Ok(answer(session, PREVIEW_SCENE_STARTED, "Scene started."))
                }
                // Its window went while its lights came up. A mode change took both, and
                // then there is no scene to stop; a stop of the scene can have come
                // before the lights were there to give back.
                SceneSet::Superseded(session) => {
                    stop_scene_queued(app.clone()).await?;
                    emit_session(app);
                    Ok(answer(
                        session,
                        PREVIEW_SCENE_NOT_RUNNING,
                        "A mode change took the lights before the scene started.",
                    ))
                }
                // The session ended while Ambilight started, and found no
                // scene yet to give the lights back from.
                SceneSet::Closed => {
                    stop_scene_queued(app.clone()).await?;
                    Ok(not_open())
                }
            };
        }
        SceneLighting::NoOutput => (
            PREVIEW_SCENE_NO_OUTPUT,
            "No strip, WLED panel or Hue stream to light.",
            None,
        ),
        SceneLighting::NobodyThere => (
            PREVIEW_SCENE_START_FAILED,
            "The scene does not start while the lights are off for a user who is away.",
            Some("away".to_string()),
        ),
        SceneLighting::Failed(status) => scene_start_failure(status),
    };
    let session = take_down_scene(app).await;
    let (code, message, details) = failed;
    Ok(refusal(session, code, message, details))
}

/// Hue's stream for the scene of press `press`, opened when it is down. The bar does not
/// call Hue left out meanwhile.
async fn borrow_hue<R: Runtime>(
    app: &AppHandle<R>,
    press: u64,
    choice: u64,
) -> Result<PictureHue, String> {
    let state = app.state::<PreviewSessionState>();
    state.set_hue_opening(true);
    let hue = borrow_hue_for_picture(app, press, choice, || state.is_last_press(press)).await;
    state.set_hue_opening(false);
    super::feed::refresh_awaited(app).await?;
    Ok(hue)
}

/// Whatever the scenes up to press `press` borrowed goes back, behind the change of the lights that
/// ended them.
fn return_hue_later<R: Runtime>(app: &AppHandle<R>, press: u64) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move { return_hue_from_pictures(&app, press).await });
}

/// The scene ends by something else than its own stop, so a start on its way is overtaken.
/// Counted at once, not behind the lights: a scene pressed after it is not over.
fn end_scenes<R: Runtime>(app: &AppHandle<R>) -> u64 {
    app.state::<PreviewSessionState>()
        .press_scene()
        .unwrap_or_else(|error| {
            log::warn!("[preview] a scene on its way was not called off: {error}");
            0
        })
}

/// The lights back to the mode the scenes up to press `press` interrupted, then Hue.
async fn give_lights_back<R: Runtime>(app: &AppHandle<R>, press: u64) {
    if let Err(error) = stop_scene_queued(app.clone()).await {
        log::warn!("[preview] the lights did not come back after the scene: {error}");
    }
    return_hue_from_pictures(app, press).await;
}

/// Play `kind`: the scene window over the captured display, then Ambilight on
/// the user's settings for it. With a scene already playing it switches in
/// place, keeping the mode the first one interrupted. The strip does not wait for a
/// Hue bridge: with its stream down, Hue joins once it is up.
#[tauri::command]
pub async fn start_preview_scene<R: Runtime>(
    app: AppHandle<R>,
    payload: StartPreviewScenePayload,
) -> Result<PreviewSessionResult, String> {
    let state = app.state::<PreviewSessionState>();
    let choice = latest_choice(&app);
    let press = state.press_scene()?;
    if state.scene_target()?.is_none() {
        return Ok(not_open());
    }
    if let Err(answered) = bring_scene_window(&app, press).await? {
        return Ok(answered);
    }
    let kind = payload.kind;
    let reader = app.clone();
    let (wants_hue, hue_was_up) = tauri::async_runtime::spawn_blocking(move || {
        (scene_wants_hue(&reader), hue_streams(&reader))
    })
    .await
    .map_err(|error| format!("LIGHTING_TRANSITION_WORKER_FAILED: {error}"))?;

    // Past here a window is up: no way out may leave it over the display.
    let outcome = start_scene_queued(app.clone(), kind).await;
    if !wants_hue {
        return settle_start(&app, kind, outcome).await;
    }
    let started = match outcome {
        // Hue is all there is: nothing plays until its stream is up.
        Ok(SceneLighting::NoOutput) => None,
        outcome => {
            let started = settle_start(&app, kind, outcome).await?;
            if started.status.code != PREVIEW_SCENE_STARTED {
                return Ok(started);
            }
            Some(started)
        }
    };
    let hue = borrow_hue(&app, press, choice).await?;
    // Held from here on, by the press that is the last one; an overtaking one has its own.
    let plays_on = state.is_last_press(press) && state.has_scene_window();
    let joined = match (hue, plays_on) {
        (PictureHue::Up, true) if !hue_was_up || started.is_none() => {
            let outcome = start_scene_queued(app.clone(), kind).await;
            settle_start(&app, kind, outcome).await?
        }
        (PictureHue::Without, true) if started.is_none() => {
            settle_start(&app, kind, Ok(SceneLighting::NoOutput)).await?
        }
        (_, true) => match started {
            Some(started) => started,
            None => {
                take_down_scene(&app).await;
                overtaken(&app)
            }
        },
        (_, false) => overtaken(&app),
    };
    // A choice came first, or the lights would not start: nobody else hands it back.
    if state.is_last_press(press) && joined.status.code != PREVIEW_SCENE_STARTED {
        return_hue_later(&app, press);
    }
    Ok(joined)
}

/// Stop the scene: its window goes at once, and the mode it interrupted comes back
/// in its turn. The other way round, a change of the lights that waits on a slow
/// bridge kept the picture over the screen for as long.
#[tauri::command]
pub async fn stop_preview_scene<R: Runtime>(
    app: AppHandle<R>,
) -> Result<PreviewSessionResult, String> {
    let press = app.state::<PreviewSessionState>().press_scene()?;
    let session = take_down_scene(&app).await;
    let restore = stop_scene_queued(app.clone()).await;
    return_hue_later(&app, press);
    Ok(match restore? {
        SceneRestore::Restored => answer(session, PREVIEW_SCENE_STOPPED, "Scene stopped."),
        SceneRestore::Off(status) => refusal(
            session,
            PREVIEW_RESTORE_FAILED,
            "The lights could not go back to their mode.",
            Some(format!("{}: {}", status.code, status.message)),
        ),
        SceneRestore::NotRunning if matches!(session, PreviewSession::Closed) => not_open(),
        SceneRestore::NotRunning => answer(session, PREVIEW_SCENE_NOT_RUNNING, "No scene plays."),
    })
}

/// The scene's brightness, live; never saved, since the scene is not the
/// user's mode. Outside 0..1 it is clamped.
#[tauri::command]
pub async fn set_preview_scene_brightness<R: Runtime>(
    app: AppHandle<R>,
    payload: SetPreviewSceneBrightnessPayload,
) -> Result<PreviewSessionResult, String> {
    let brightness = if payload.brightness.is_finite() {
        payload.brightness.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let lighting_app = app.clone();
    let applied = tauri::async_runtime::spawn_blocking(move || {
        set_scene_brightness(&lighting_app.state::<LightingRuntimeState>(), brightness)
    })
    .await
    .map_err(|error| {
        format!("LIGHTING_TRANSITION_WORKER_FAILED: the brightness change died: {error}")
    })?;
    let state = app.state::<PreviewSessionState>();
    let updated = if applied {
        state.set_scene_brightness(brightness)?
    } else {
        None
    };
    if applied {
        // The popup holds a dragged value only while the drag lasts; after it,
        // the session's is the one it shows.
        emit_session(&app);
        super::feed::refresh_awaited(&app).await?;
    }
    Ok(match updated {
        Some(session) => answer(session, PREVIEW_SCENE_UPDATED, "Scene brightness changed."),
        None => match state.scene_target()? {
            Some(target) => answer(target.session, PREVIEW_SCENE_NOT_RUNNING, "No scene plays."),
            None => not_open(),
        },
    })
}

/// The scene's black-bar switch, live; never saved, since the scene is not
/// the user's mode. The latency scene keeps it off and answers with the
/// session unchanged.
#[tauri::command]
pub async fn set_preview_scene_black_borders<R: Runtime>(
    app: AppHandle<R>,
    payload: SetPreviewSceneBlackBordersPayload,
) -> Result<PreviewSessionResult, String> {
    let lighting_app = app.clone();
    let applied = tauri::async_runtime::spawn_blocking(move || {
        set_scene_black_borders(
            &lighting_app.state::<LightingRuntimeState>(),
            payload.enabled,
        )
    })
    .await
    .map_err(|error| {
        format!("LIGHTING_TRANSITION_WORKER_FAILED: the black-bar change died: {error}")
    })?;
    let state = app.state::<PreviewSessionState>();
    let updated = match applied {
        Some(black_borders) => state.set_scene_black_borders(black_borders)?,
        None => None,
    };
    if updated.is_some() {
        emit_session(&app);
        super::feed::refresh_awaited(&app).await?;
    }
    Ok(match updated {
        Some(session) => answer(session, PREVIEW_SCENE_UPDATED, "Scene black bars changed."),
        None => match state.scene_target()? {
            Some(target) => answer(target.session, PREVIEW_SCENE_NOT_RUNNING, "No scene plays."),
            None => not_open(),
        },
    })
}

/// One latency sample's result, to the popup. From the worker thread.
pub fn send_latency<R: Runtime>(app: &AppHandle<R>, result: &LatencyResult) {
    let Some(popup) = app
        .try_state::<PreviewSessionState>()
        .and_then(|state| state.popup_label())
    else {
        return;
    };
    if let Err(error) = app.emit_to(
        EventTarget::webview_window(popup.as_str()),
        PREVIEW_LATENCY_EVENT,
        result,
    ) {
        log::warn!("[preview] latency not sent to {popup}: {error}");
    }
}

/// A user's mode change ended the scene; the lights are already theirs. Run
/// in that change's turn of the mode-change queue, so a scene start queued
/// behind it finds the session without one.
pub fn scene_superseded<R: Runtime>(app: &AppHandle<R>) {
    return_hue_later(app, end_scenes(app));
    take_down_scene_blocking(app);
}

/// The session ended with a scene playing: the lights go back to the mode it
/// interrupted, in the mode-change queue. Its window goes with the session's.
pub(super) fn stop_scene_lights_later<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let press = end_scenes(app);
    tauri::async_runtime::spawn(async move {
        give_lights_back(&handle, press).await;
        except_from_exclusion(None).await;
    });
}

/// The scene window went away on its own.
pub(super) fn scene_window_lost<R: Runtime>(app: &AppHandle<R>) {
    let handle = app.clone();
    let press = end_scenes(app);
    tauri::async_runtime::spawn(async move {
        give_lights_back(&handle, press).await;
        take_down_scene(&handle).await;
    });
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
        assert_eq!(scene_start_failure(denied).0, PREVIEW_SCENE_CAPTURE_DENIED);

        let other = CommandStatus::new(
            "AMBILIGHT_MODE_START_FAILED",
            "Ambilight runtime could not start.",
            Some("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND".to_string()),
        );
        let (code, _, details) = scene_start_failure(other);
        assert_eq!(code, PREVIEW_SCENE_START_FAILED);
        assert!(details
            .unwrap()
            .contains("AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND"));
    }
}

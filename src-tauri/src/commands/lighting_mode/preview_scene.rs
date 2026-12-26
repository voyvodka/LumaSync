//! What a scene does to the lights: Ambilight on the user's own
//! settings while something is set on the screen, and the mode it interrupted back after.
//! The scene is not the user's mode, so like a test pattern it is never saved
//! and the runtime snapshot keeps showing the mode it interrupted.

use std::collections::BTreeMap;
use std::sync::Arc;

use log::warn;
use tauri::{AppHandle, Manager, Runtime};

use super::borrowed::build_lamp_sink;
use super::config::{LightingModeConfig, LightingModeKind, OUTPUT_DELAY_RANGE_MS};
use super::hydrate::{hydrate_mode_payload, stamp_stand_in};
use super::latency::{LatencyResult, LatencySink};
use super::led_test_pattern::{
    accept_retunes_after_restore, apply_and_broadcast, is_ambilight_start_ok,
    restore_mode_after_test, settle_after_restore, start_led_test_pattern_blocking,
    stop_led_test_pattern_blocking,
};
use super::outputs::{
    ambilight_payload_for, chosen_targets, dark_while_away, join_local_sink, latest_choice,
};
use super::runtime::LightingRuntimeState;
use super::snapshot::{OutputTarget, OutputTargets, SnapshotSink};
use super::strip_set::{strips_from, StripSet};
use super::transition::{
    apply_mode_change, note_applied_mode, run_mode_transition, switch_off_left_strips, ApplyRequest,
};
use crate::commands::ambilight_capture::supervised::StartedBy;
use crate::commands::displays::aim_capture;
use crate::commands::hue::frame::HueAreaChannel;
use crate::commands::hue::hue_config::{hue_start_request, room_sampling_from_state};
use crate::commands::hue::sender::place_indices;
use crate::commands::hue::state_store::{
    HueChannelPlacementOverride, HueRuntimeStateStore, HueRuntimeTriggerSource, PlaceStanding,
};
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::on_screen::{EndedBy, OnScreenState, SceneKind};
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::shell_state;
use crate::commands::status::CommandStatus;
use crate::models::room_map::{HueLookAt, RoomSampling};

pub enum SceneLighting {
    Running {
        /// Hue shows it too, its stream being up.
        on_hue: bool,
    },
    /// Nothing to light: no strip or WLED panel, and no Hue stream up.
    NoOutput,
    /// The user is away, and the lights stay off until the return.
    NobodyThere,
    /// Something was pressed after it, before its turn came: it lit nothing.
    Overtaken,
    /// Ambilight did not start; the interrupted mode is back. The apply's status.
    Failed(CommandStatus),
}

pub enum SceneRestore {
    NotRunning,
    Restored,
    /// The interrupted mode could not come back — its output went away — so the
    /// lights are off. The refused apply's status.
    Off(CommandStatus),
}

/// Each sample of the delay, to the overlay.
fn latency_sink<R: Runtime>(app: &AppHandle<R>) -> LatencySink {
    let app = app.clone();
    Arc::new(move |result: &LatencyResult| {
        crate::commands::on_screen::scene::send_latency(&app, result);
    })
}

/// The outputs a scene lights: those of the lights that are on that can be driven now, or
/// every one that can where nobody ever chose. Hue only with its stream already
/// up: the session borrows one first (`borrow_hue_for_picture`), as a test pattern does.
fn scene_targets(chosen: Option<&OutputTargets>, usb: bool, hue: bool) -> Vec<OutputTarget> {
    let wants = |target: OutputTarget| chosen.is_none_or(|chosen| chosen.contains(&target));
    let mut targets = Vec::new();
    if usb && wants(OutputTarget::Usb) {
        targets.push(OutputTarget::Usb);
    }
    if hue && wants(OutputTarget::Hue) {
        targets.push(OutputTarget::Hue);
    }
    targets
}

/// The user lights Hue and it is set up, so a scene opens its stream too.
pub fn scene_wants_hue<R: Runtime>(app: &AppHandle<R>) -> bool {
    chosen_targets(app).is_none_or(|chosen| chosen.contains(&OutputTarget::Hue))
        && shell_state::persisted(app).is_some_and(|saved| {
            hue_start_request(&saved, HueRuntimeTriggerSource::System).is_some()
        })
}

pub fn hue_streams<R: Runtime>(app: &AppHandle<R>) -> bool {
    app.state::<HueRuntimeStateStore>()
        .output_live()
        .current()
        .is_some_and(|context| !context.channels.is_empty())
}

/// The press a scene starts for.
#[derive(Clone, Copy, Debug)]
pub struct ScenePress {
    /// Its place among the presses that start or end a scene.
    pub number: u64,
    /// The newest choice of the lights when it was made.
    pub choice: u64,
}

impl ScenePress {
    fn is_newest<R: Runtime>(self, app: &AppHandle<R>) -> bool {
        app.state::<OnScreenState>().is_last_press(self.number) && latest_choice(app) == self.choice
    }
}

/// Starts Ambilight for `kind`, or moves a running scene to it in place.
fn light_scene<R: Runtime>(
    app: &AppHandle<R>,
    kind: SceneKind,
    press: u64,
) -> Result<SceneLighting, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    if dark_while_away(app) {
        return Ok(SceneLighting::NobodyThere);
    }
    aim_capture(app);
    let persisted = shell_state::persisted(app);
    let strips = strips_from(&app.state::<LocalOutputRegistry>(), persisted.as_ref())?;
    let hue_runtime_state = app.state::<HueRuntimeStateStore>();
    let targets = scene_targets(
        chosen_targets(app).as_ref(),
        strips.primary().is_some(),
        hue_streams(app),
    );
    let measuring = kind == SceneKind::Delay;
    // The delay is measured on the strips and Hue alone.
    let shows_lights = !measuring && runtime_state.outputs.driven.any_on();
    if targets.is_empty() && !shows_lights {
        return Ok(SceneLighting::NoOutput);
    }

    // The scene was pressed last, so a running test ends. Its mode comes back first: that is
    // the one the scene's own stop restores.
    if runtime_state.test_pattern_active() {
        stop_led_test_pattern_blocking(app)?;
    }

    // The user's Ambilight as a choice of it would run — preset, display and
    // room map included — with the layout and output stamps filled after.
    let mut config = ambilight_payload_for(
        &targets,
        &runtime_state.tuning.stored(),
        persisted.as_ref(),
        hue_runtime_state.stream_area().as_deref(),
    );
    stamp_stand_in(&mut config, &strips);
    hydrate_mode_payload(&mut config, &|| persisted.clone());
    let looks = app.state::<OnScreenState>().looks();
    config.room_geometry = with_looks(config.room_geometry, &looks, hue_runtime_state.inner());
    if measuring {
        // A flip must reach the output as it is: unsmoothed — a saved preset
        // would win over the alpha, so it goes too — and the frame uncropped. It is held back as long as the
        // user has the lights held back, which is what is tried.
        let ambilight = config.ambilight.get_or_insert_with(Default::default);
        ambilight.smoothing_alpha = Some(1.0);
        ambilight.lighting_smoothing_preset = None;
        ambilight.hue_intensity_preset = None;
        ambilight.black_border_detection = false;
    }
    let telemetry_state = app.state::<RuntimeTelemetryState>();
    let preview_session = app.state::<OnScreenState>();

    runtime_state.tuning.close_blocking();
    let (result, failed_prior, replaced) = {
        let mut owner = runtime_state.lock_owner()?;
        // A second scene keeps the first one's prior, which is the user's mode.
        let previous = owner.preview.scene;
        let replaced = previous.map(|_| owner.active_mode.clone());
        if previous.is_none() {
            owner.preview.session_prior = Some(owner.active_mode.clone());
        }
        owner.preview.scene = Some(kind);
        owner.preview.scene_press = press;
        let result = apply_mode_change(
            &mut owner,
            ApplyRequest {
                mode: config,
                strips,
                lights_on: shows_lights,
                lights: runtime_state.outputs.driven.all(),
                hue_output: Some(hue_runtime_state.output_live()),
                waive_hue_gate: false,
                // Pressed again, a scene starts anew where its worker or its capture died.
                restart_dead_worker: true,
                started_by: StartedBy::Press,
                test_pattern: None,
                test_tape: None,
                preview_scene: true,
                latency_sink: measuring.then(|| latency_sink(app)),
                telemetry: telemetry_state.shared_snapshot(),
                lamp_sink: Some(build_lamp_sink(app)),
                preview_gate: Some(preview_session.lamp_gate()),
            },
        );
        if is_ambilight_start_ok(&result.status.code) {
            (result, None, replaced)
        } else {
            owner.preview.scene = None;
            let prior = owner.preview.session_prior.take();
            (result, Some(prior), replaced)
        }
    };
    note_applied_mode(app, &result.mode);
    // The outputs can have been switched since the scene that played, or this start have failed: a strip
    // that scene lit, and nothing lights now, is not to stay on its last frame.
    let darken_what_was_lit = || {
        if let Some(replaced) = &replaced {
            switch_off_left_strips(app, replaced);
        }
    };
    match failed_prior {
        None => {
            darken_what_was_lit();
            let on_hue = targets.contains(&OutputTarget::Hue);
            if on_hue {
                runtime_state.outputs.hold_hue_for_picture(press);
            }
            Ok(SceneLighting::Running { on_hue })
        }
        Some(prior) => {
            let restored = restore_interrupted(app, prior);
            darken_what_was_lit();
            restored?;
            Ok(SceneLighting::Failed(result.status))
        }
    }
}

/// Test hook called in the turn of a start that is still the newest press, before it reads the outputs:
/// whether the scene plays already.
#[cfg(test)]
pub(super) struct SceneStartProbe(pub(super) Box<dyn Fn(bool) + Send + Sync>);

/// `light_scene` in the mode-change queue. Whether it is still the newest press is asked in the turn:
/// what was pressed while it waited may have had its own turn already, or stand right behind it.
pub async fn start_scene_queued_for<R: Runtime>(
    app: AppHandle<R>,
    kind: SceneKind,
    press: ScenePress,
) -> Result<SceneLighting, String> {
    run_mode_transition(app, move |app| {
        if press.is_newest(app) {
            #[cfg(test)]
            if let Some(probe) = app.try_state::<SceneStartProbe>() {
                (probe.0)(app.state::<LightingRuntimeState>().scene_active());
            }
            light_scene(app, kind, press.number)
        } else {
            Ok(SceneLighting::Overtaken)
        }
    })
    .await
}

/// A scene of no press, for the tests of the lights alone.
#[cfg(test)]
pub fn start_scene_lighting<R: Runtime>(
    app: &AppHandle<R>,
    kind: SceneKind,
) -> Result<SceneLighting, String> {
    light_scene(app, kind, 0)
}

#[cfg(test)]
pub async fn start_scene_queued<R: Runtime>(
    app: AppHandle<R>,
    kind: SceneKind,
) -> Result<SceneLighting, String> {
    run_mode_transition(app, move |app| start_scene_lighting(app, kind)).await
}

/// One more try for a scene, or a test, whose worker ended on a panic. The scene plays on; a test has
/// its window, which hears that it ended, and the interrupted mode comes back. `false` with neither.
pub(crate) async fn revive_borrowed_queued<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    run_mode_transition(app, |app| {
        let (scene, test) = {
            let state = app.state::<LightingRuntimeState>();
            let owner = state.lock_owner_recovered();
            let preview = &owner.preview;
            let scene = preview.scene.map(|kind| (kind, preview.scene_press));
            (scene, preview.active_test_pattern.is_some())
        };
        if let Some((kind, press)) = scene {
            play_again(app, kind, press)?;
        } else if test {
            stop_led_test_pattern_blocking(app)?;
        }
        Ok(scene.is_some() || test)
    })
    .await
}

fn play_again<R: Runtime>(app: &AppHandle<R>, kind: SceneKind, press: u64) -> Result<(), String> {
    let lit = light_scene(app, kind, press)?;
    if !matches!(lit, SceneLighting::Running { .. }) {
        stop_scene_lighting(app)?;
        crate::commands::on_screen::scene_superseded(app, press, EndedBy::Failed);
    }
    Ok(())
}

/// Test hook called as a test is about to be drawn anew: a blink can paint into the running one until then.
#[cfg(test)]
pub(super) struct RedrawProbe(pub(super) Box<dyn Fn() + Send + Sync>);

/// Starts the test or the scene that has the lights once more, where a light with a thread of its own was
/// added, placed anew or changed since: its worker draws for the ones there were. A user who places a light
/// has a test on to see where it is. In the turn at the lights.
pub(super) fn draw_borrowed_anew<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let state = app.state::<LightingRuntimeState>();
    let lights = state.outputs.driven.all();
    let (scene, test) = {
        let owner = state.lock_owner_recovered();
        let preview = &owner.preview;
        // The delay is measured on none of them.
        if owner.draws_for(&lights) || preview.latency_worker {
            return Ok(());
        }
        let test = preview.test_payload.clone();
        let test = test.filter(|_| preview.active_test_pattern.is_some());
        let scene = preview.scene.map(|kind| (kind, preview.scene_press));
        (scene, test)
    };
    if dark_while_away(app) {
        return Ok(());
    }
    if let Some((kind, press)) = scene {
        play_again(app, kind, press)?;
    } else if let Some(test) = test {
        state.lock_owner_recovered().preview.test_goes_on = true;
        #[cfg(test)]
        if let Some(probe) = app.try_state::<RedrawProbe>() {
            (probe.0)();
        }
        let answer = start_led_test_pattern_blocking(app, test);
        state.lock_owner_recovered().preview.test_goes_on = false;
        let answer = answer?;
        if !answer.active {
            log::warn!("[preview] the test was not drawn anew: {:?}", answer.status);
        }
    }
    Ok(())
}

/// `stop_scenes_up_to` in the mode-change queue.
pub async fn stop_scenes_queued<R: Runtime>(
    app: AppHandle<R>,
    press: u64,
) -> Result<SceneRestore, String> {
    run_mode_transition(app, move |app| stop_scenes_up_to(app, press)).await
}

/// `stop_scene_lighting` for the presses up to `press`: a scene pressed since keeps the lights.
pub fn stop_scenes_up_to<R: Runtime>(
    app: &AppHandle<R>,
    press: u64,
) -> Result<SceneRestore, String> {
    let lit = app.state::<LightingRuntimeState>().lit_scene();
    if lit.is_some_and(|lit| lit > press) {
        return Ok(SceneRestore::NotRunning);
    }
    stop_scene_lighting(app)
}

/// Ends the scene's Ambilight and brings back the mode it interrupted.
pub fn stop_scene_lighting<R: Runtime>(app: &AppHandle<R>) -> Result<SceneRestore, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    let prior = {
        let mut owner = runtime_state.lock_owner()?;
        if owner.preview.end_scene().is_none() {
            return Ok(SceneRestore::NotRunning);
        }
        owner.preview.session_prior.take()
    };
    restore_interrupted(app, prior)
}

/// The interrupted mode, with the settings as saved now. Back to Off, the strip
/// is painted black and a WLED panel switched off, as a user's Off does: the
/// scene's last frame would otherwise stay on it.
fn restore_interrupted<R: Runtime>(
    app: &AppHandle<R>,
    mut prior: Option<LightingModeConfig>,
) -> Result<SceneRestore, String> {
    // Tried and saved meanwhile. A delay retuned in the main window is in the store, which goes over this one.
    if let Some(ambilight) = prior.as_mut().and_then(|prior| prior.ambilight.as_mut()) {
        let saved = shell_state::persisted(app).and_then(|saved| saved.ambilight());
        if let Some(delay_ms) = saved.and_then(|saved| saved.output_delay_ms) {
            ambilight.output_delay_ms = Some(delay_ms);
        }
    }
    let runtime_state = app.state::<LightingRuntimeState>();
    let hue_runtime_state = app.state::<HueRuntimeStateStore>();
    let telemetry_state = app.state::<RuntimeTelemetryState>();
    let preview_session = app.state::<OnScreenState>();
    let apply_with = |mode: LightingModeConfig, strips: &StripSet| {
        apply_and_broadcast(
            app,
            mode,
            runtime_state.inner(),
            strips,
            hue_runtime_state.inner(),
            telemetry_state.inner(),
            preview_session.inner(),
            None,
            None,
        )
    };
    // The scene's marker and prior are already gone: a restore that cannot
    // run must still end the scene's worker, or it lights on with no owner.
    let give_up = |error: String| {
        warn!("[preview-scene] restore failed ({error}) — the lights go off");
        if let Err(off) = apply_with(LightingModeConfig::default(), &StripSet::default()) {
            warn!("[preview-scene] the lights could not go off either: {off}");
        }
        error
    };
    let strips = strips_from(
        &app.state::<LocalOutputRegistry>(),
        shell_state::persisted(app).as_ref(),
    )
    .map_err(give_up)?;
    let scene_mode = runtime_state.lock_owner()?.active_mode.clone();
    let interrupted = prior
        .as_ref()
        .map_or(LightingModeKind::Off, |prior| prior.kind);
    let stored = runtime_state.tuning.stored();
    let restore = restore_mode_after_test(
        prior,
        &stored,
        &strips,
        &|| shell_state::persisted(app),
        hue_runtime_state.stream_area().as_deref(),
    );
    let apply = |mode: LightingModeConfig| apply_with(mode, &strips);
    let restored = apply(restore).map_err(give_up)?;
    // A gated restore (the strip unplugged mid-scene) returns before the
    // scene's worker is torn down, which would leave it running unowned.
    let scene_worker_left = runtime_state.lock_owner()?.preview.scene_worker;
    let outcome = if scene_worker_left {
        warn!(
            "[preview-scene] restore gated ({}) — the lights go off",
            restored.status.code
        );
        apply(LightingModeConfig::default())?;
        SceneRestore::Off(restored.status)
    } else {
        SceneRestore::Restored
    };
    accept_retunes_after_restore(app, stored.generation);
    settle_after_restore(app, interrupted);
    switch_off_left_strips(app, &scene_mode);
    join_local_sink(app);
    Ok(outcome)
}

/// `room` with where the open session has lights look over what is saved. A light with no place of its own there
/// has the one the stream has it at.
fn with_looks(
    room: Option<RoomSampling>,
    looks: &BTreeMap<u8, Option<HueLookAt>>,
    hue: &HueRuntimeStateStore,
) -> Option<RoomSampling> {
    if looks.is_empty() {
        return room;
    }
    let mut room = room.unwrap_or_else(|| RoomSampling::without_tv(None, Vec::new()));
    let context = hue.output_live().current();
    let channels = context.iter().flat_map(|context| &context.channels);
    let told: Vec<HueAreaChannel> = channels
        .filter(|channel| looks.contains_key(&channel.channel_id))
        .cloned()
        .collect();
    let placements = room.hue_placements_mut();
    let places = place_indices(&told, placements);
    for (channel, place) in told.iter().zip(places) {
        let look = looks[&channel.channel_id];
        match place {
            Some(at) => placements[at].look_at = look,
            None => placements.push(HueChannelPlacementOverride {
                channel_id: channel.channel_id,
                position_x: channel.position_x,
                position_y: channel.position_y,
                position_z: channel.position_z,
                light_key: channel.light_key.clone(),
                fixture: None,
                look_at: look,
                standing: PlaceStanding::Given,
            }),
        }
    }
    Some(room)
}

pub(crate) const MOST_HELD_BACK_MS: u16 = OUTPUT_DELAY_RANGE_MS.1;

/// Has the running scene follow what is dragged in the open session: where the lights look, over the room as it is
/// saved, and how long they are held back. Nothing starts anew.
pub fn publish_dragged<R: Runtime>(app: &AppHandle<R>) {
    let state = app.state::<LightingRuntimeState>();
    let hue = app.state::<HueRuntimeStateStore>();
    let session = app.state::<OnScreenState>();
    let saved = shell_state::persisted(app)
        .and_then(|saved| room_sampling_from_state(&saved, hue.stream_area().as_deref()));
    let mut owner = state.lock_owner_recovered();
    // Under the lock, so that what comes from here on is the next one's and this one has the newest.
    session.follows_now();
    let Some(scene) = owner.preview.scene else {
        return;
    };
    if scene == SceneKind::Delay {
        if let (Some(live), Some(delay_ms)) = (&owner.ambilight_live, session.held_back()) {
            live.hold_back(delay_ms);
        }
        return;
    }
    let room = with_looks(saved, &session.looks(), hue.inner());
    owner.active_mode.room_geometry.clone_from(&room);
    if let Some(cell) = &owner.room_geometry_live {
        cell.publish(room);
    }
}

/// Saves how long the lights are held back, as the slider in the main window does. Waits for no light: the mode under the scene
/// takes it from the file (`restore_interrupted`).
pub fn keep_delay<R: Runtime>(app: &AppHandle<R>, delay_ms: u16) -> Result<(), String> {
    let state = app.state::<LightingRuntimeState>();
    shell_state::keep_output_delay(app, delay_ms)?;
    state.tuning.keep_delay(delay_ms);
    let sink: Arc<dyn SnapshotSink> = Arc::new(app.clone());
    state.snapshot.publish_coalesced(sink, |snapshot| {
        if let Some(ambilight) = snapshot.mode.ambilight.as_mut() {
            ambilight.output_delay_ms = Some(delay_ms);
        }
    });
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_scene_lights_the_chosen_outputs_it_can_reach() {
        let usb_only: OutputTargets = [OutputTarget::Usb].into_iter().collect();
        assert_eq!(
            scene_targets(Some(&usb_only), true, true),
            vec![OutputTarget::Usb]
        );
        assert!(scene_targets(Some(&usb_only), false, true).is_empty());
        assert_eq!(
            scene_targets(None, true, true),
            vec![OutputTarget::Usb, OutputTarget::Hue]
        );
        assert_eq!(scene_targets(None, false, true), vec![OutputTarget::Hue]);
        assert!(scene_targets(None, false, false).is_empty());
        let all_off = OutputTargets::new();
        assert!(scene_targets(Some(&all_off), true, true).is_empty());
    }
}

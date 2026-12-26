//! The LED test pattern commands: a synthetic source run through the same
//! transition, and the restore of the mode it interrupted.

use std::sync::atomic::Ordering;

use log::warn;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Manager, Runtime};

use super::config::{
    AmbilightPayload, LightingModeCommandResult, LightingModeConfig, LightingModeKind,
};
use super::hydrate::{hydrate_mode_payload, maybe_hydrate_led_calibration, stamp_stand_in};
use super::outputs::{dark_while_away, join_local_sink, restore_payload_for};
use super::preview::build_twin_sink;
use super::preview_scene::stop_scene_lighting;
use super::runtime::LightingRuntimeState;
use super::snapshot;
use super::strip_set::{strips_from, StripSet};
use super::transition::{
    apply_mode_change, command_status, note_applied_mode, run_mode_transition,
    switch_off_left_strips, ApplyRequest,
};
use super::tuning::{accepting_for_running, StoredTuning};
use crate::commands::ambilight_capture::supervised::StartedBy;
use crate::commands::displays::{aim_capture, light_display};
use crate::commands::hue::hue_config::room_sampling_from_state;
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::led_calibration::{LedCalibrationConfig, LedSegmentCounts};
use crate::commands::led_output::LedColorOrder;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::preview::PreviewSessionState;
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::shell_state::{self, decode_strip, PersistedShellState};
use crate::commands::status::CommandStatus;
use crate::commands::test_pattern::{
    TestPatternConfig, TestPatternKind, TestPatternSpeed, DEFAULT_DISPLAY_ASPECT,
};
use crate::lights::wire::HUE_LIGHT_ID;
use crate::models::strip_tape::StripTape;

const LED_TEST_PATTERN_STARTED: &str = "LED_TEST_PATTERN_STARTED";
const LED_TEST_PATTERN_PREVIEW_ONLY: &str = "LED_TEST_PATTERN_PREVIEW_ONLY";
const LED_TEST_PATTERN_STOPPED: &str = "LED_TEST_PATTERN_STOPPED";
const LED_TEST_PATTERN_INVALID_PARAMS: &str = "LED_TEST_PATTERN_INVALID_PARAMS";
const LED_TEST_PATTERN_NO_CALIBRATION: &str = "LED_TEST_PATTERN_NO_CALIBRATION";
const LED_TEST_PATTERN_RUNTIME_ERROR: &str = "LED_TEST_PATTERN_RUNTIME_ERROR";

/// Aspect (width / height) of the display the strip surrounds, used to weight
/// the synthetic frame's perimeter. The one the light comes from, where the twin
/// overlay is too; falls back to 16:9.
fn resolve_display_aspect<R: Runtime>(app: &AppHandle<R>) -> f32 {
    match light_display(app).ok().flatten() {
        Some(d) if d.height > 0 => d.width as f32 / d.height as f32,
        _ => DEFAULT_DISPLAY_ASPECT,
    }
}

/// Apply a mode transition and publish the runtime snapshot. Shared by the
/// synthetic-test start/stop commands; `apply_config_blocking` inlines the
/// equivalent flow with its own hydration logging.
#[allow(clippy::too_many_arguments)]
pub(super) fn apply_and_broadcast<R: Runtime>(
    app: &AppHandle<R>,
    mut payload: LightingModeConfig,
    runtime_state: &LightingRuntimeState,
    // The whole "usb" channel, WLED included: collapsed to the serial one, a WLED-only session
    // ran preview-only and its restore was gated on stop.
    strips: &StripSet,
    hue_runtime_state: &HueRuntimeStateStore,
    telemetry_state: &RuntimeTelemetryState,
    preview_session: &PreviewSessionState,
    test_pattern: Option<TestPatternConfig>,
    test_tape: Option<StripTape>,
) -> Result<LightingModeCommandResult, String> {
    runtime_state.tuning.close_blocking();
    let starts_a_test = test_pattern.is_some();
    let named = payload.targets.as_ref();
    let is_for_lights_alone = payload.with_lights && named.is_none_or(Vec::is_empty);
    if !starts_a_test && is_for_lights_alone && !runtime_state.outputs.driven.any_on() {
        // The lights the interrupted mode ran on were switched off meanwhile, and it names no other.
        payload = LightingModeConfig::default();
    }
    stamp_stand_in(&mut payload, strips);
    hydrate_mode_payload(&mut payload, &|| shell_state::persisted(app));

    // The mode a test or a scene interrupted ran on Hue, and goes on through a reconnect as it would have:
    // the gate would refuse the whole of it, and leave the strip dark too.
    let waive_hue_gate = !starts_a_test && payload.kind != LightingModeKind::Off;
    if !starts_a_test && payload.kind == LightingModeKind::Ambilight {
        aim_capture(app);
    }
    let (result, borrowed_still) = {
        let mut owner = runtime_state.lock_owner()?;
        let result = apply_mode_change(
            &mut owner,
            ApplyRequest {
                mode: payload,
                strips: strips.clone(),
                // A test says itself whether it shows one.
                lights_on: !starts_a_test && runtime_state.outputs.driven.any_on(),
                lights: runtime_state.outputs.driven.all(),
                hue_output: Some(hue_runtime_state.output_live()),
                waive_hue_gate,
                restart_dead_worker: false,
                // Giving the lights back to the mode a test interrupted is no choice of that mode.
                started_by: StartedBy::Unattended,
                test_pattern,
                test_tape,
                preview_scene: false,
                latency_sink: None,
                telemetry: telemetry_state.shared_snapshot(),
                twin_sink: Some(build_twin_sink(app)),
                preview_gate: Some(preview_session.twin_open()),
            },
        );
        let preview = &owner.preview;
        let borrowed_still = preview.active_test_pattern.is_some() || preview.scene_worker;
        (result, borrowed_still)
    };

    note_applied_mode(app, &result.mode);
    // A test pattern is a preview, not the user's mode: every window's mirror
    // keeps showing the mode it interrupted, which the test's stop restores
    // and publishes. A restore the gate refused leaves the test or the scene running, which is no more
    // the user's mode than before.
    if !starts_a_test && !borrowed_still {
        snapshot::publish_running(app, &result.mode);
    }

    Ok(result)
}

/// The ambilight settings a test pattern runs under, whatever the user's are.
pub(super) fn test_pattern_ambilight(brightness: f32) -> AmbilightPayload {
    AmbilightPayload {
        brightness,
        // A pattern is painted on black: the detector reads the unlit part of
        // the frame as bars and crops it, and every LED lands somewhere else.
        black_border_detection: false,
        // Unsmoothed, unsaturated: the default 0.35 EWMA smears the chase
        // band across neighbours, which is the ordering it exists to prove.
        smoothing_alpha: Some(1.0),
        saturation: Some(1.0),
        ..AmbilightPayload::default()
    }
}

/// Request payload for `start_led_test_pattern` — which synthetic pattern to
/// run, at what speed/brightness, and which output channels to drive.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartLedTestPatternPayload {
    pub pattern: TestPatternKind,
    pub brightness: f32,
    #[serde(default)]
    pub speed: Option<TestPatternSpeed>,
    #[serde(default)]
    pub targets: Option<Vec<String>>,
    /// The lights it borrows, by id, in place of `targets`: these are lit and the other strips are held
    /// dark. One that is not connected is left out, and a test left with none runs on the screen alone.
    #[serde(default)]
    pub lights: Option<Vec<String>>,
    /// Layout to size the frame with. LED Setup sends its unsaved editor
    /// state here; absent falls through to `maybe_hydrate_led_calibration`.
    /// With `lights` it is the first strip's.
    #[serde(default)]
    pub led_calibration: Option<LedCalibrationConfig>,
    /// The tape of the strip `led_calibration` is for, as the draft has it: frames go to its end. Absent,
    /// the saved one. Read as a saved one is, so a damaged field of it stops no test.
    #[serde(default)]
    pub tape: Option<Value>,
}

/// The LEDs a test is drawn for where no strip has it.
const LEDS_ROUND_THE_SCREEN: LedSegmentCounts = LedSegmentCounts {
    top: 19,
    right: 11,
    bottom: 19,
    left: 11,
};

fn round_the_screen() -> LedCalibrationConfig {
    let counts = LEDS_ROUND_THE_SCREEN;
    LedCalibrationConfig {
        template_id: None,
        total_leds: counts.top + counts.right + counts.bottom + counts.left,
        counts,
        bottom_missing: 0,
        corner_ownership: "horizontal".to_string(),
        visual_preset: "subtle".to_string(),
        start_anchor: "top-start".to_string(),
        direction: "cw".to_string(),
        start_local_index: None,
    }
}

/// The layout of the first strip named. `Err` with the id no light has, or with none when nothing was
/// named.
fn first_named_layout(
    ids: &[String],
    is_a_strip: impl Fn(&str) -> bool,
    saved: Option<&PersistedShellState>,
) -> Result<Option<LedCalibrationConfig>, Option<String>> {
    if ids.is_empty() {
        return Err(None);
    }
    let saved = saved.map(PersistedShellState::strips).unwrap_or_default();
    let strips = ids
        .iter()
        .filter(|id| is_a_strip(id))
        .map(|id| {
            let strip = saved.iter().find(|strip| &strip.id == id);
            strip.ok_or_else(|| Some(id.clone()))
        })
        .collect::<Result<Vec<_>, _>>()?;
    Ok(strips.first().and_then(|strip| decode_strip(strip).layout))
}

/// Result of `start_led_test_pattern` / `stop_led_test_pattern` — whether the
/// pattern is running and whether it fell back to preview-only (no connected
/// output sink).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedTestPatternResult {
    pub active: bool,
    pub preview_only: bool,
    /// The run this start belongs to; `ended_test_run` in the snapshot reaches it when it ends.
    /// `None` when nothing started, and on every stop.
    pub run_id: Option<u64>,
    pub status: CommandStatus,
}

/// A test refused before anything was applied.
fn not_started(code: &str, message: &str, details: Option<String>) -> LedTestPatternResult {
    LedTestPatternResult {
        active: false,
        preview_only: false,
        run_id: None,
        status: command_status(code, message, details),
    }
}

/// Start a synthetic LED test pattern (LED Setup's guide, a channel probe)
/// — resolves available output targets, requires a real
/// strip calibration to size the pattern, and captures the prior live mode
/// so `stop_led_test_pattern` can restore it.
#[tauri::command]
pub async fn start_led_test_pattern<R: Runtime>(
    app: AppHandle<R>,
    payload: StartLedTestPatternPayload,
) -> Result<LedTestPatternResult, String> {
    crate::commands::preview::test_pressed(&app);
    run_mode_transition(app, move |app| {
        start_led_test_pattern_blocking(app, payload)
    })
    .await
}

pub(super) fn start_led_test_pattern_blocking<R: Runtime>(
    app: &AppHandle<R>,
    payload: StartLedTestPatternPayload,
) -> Result<LedTestPatternResult, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    let hue_runtime_state = app.state::<HueRuntimeStateStore>();
    let telemetry_state = app.state::<RuntimeTelemetryState>();
    let preview_session = app.state::<PreviewSessionState>();
    if dark_while_away(app) {
        return Ok(not_started(
            LED_TEST_PATTERN_RUNTIME_ERROR,
            "The test does not start while the lights are off for a user who is away.",
            Some("away".to_string()),
        ));
    }
    if !payload.brightness.is_finite() || !(0.0..=1.0).contains(&payload.brightness) {
        return Ok(not_started(
            LED_TEST_PATTERN_INVALID_PARAMS,
            "Test pattern brightness must be within 0..1.",
            None,
        ));
    }
    if let Some(Err(reason)) = payload.led_calibration.as_ref().map(|c| c.validate()) {
        return Ok(not_started(
            LED_TEST_PATTERN_INVALID_PARAMS,
            "The LED layout for the test is not valid.",
            Some(reason),
        ));
    }
    if matches!(payload.pattern, TestPatternKind::ChannelProbe { slot } if slot > 2) {
        return Ok(not_started(
            LED_TEST_PATTERN_INVALID_PARAMS,
            "Channel probe slot must be 0, 1 or 2.",
            None,
        ));
    }

    let test_config = TestPatternConfig {
        kind: payload.pattern.clone(),
        brightness: payload.brightness,
        speed: payload.speed.unwrap_or_default(),
        display_aspect: resolve_display_aspect(app),
    };

    // Resolve sink availability up front to choose targets + report
    // preview-only without re-deriving it from apply_mode_change.
    let saved = shell_state::persisted(app);
    let mut strips = strips_from(&app.state::<LocalOutputRegistry>(), saved.as_ref())?;
    let mut led_calibration = payload.led_calibration.clone();
    let mut test_tape = payload.tape.as_ref().map(StripTape::from_stored);
    let mut names_a_strip = false;
    let driven = &runtime_state.outputs.driven;
    // One that names no light is for all that are on.
    let shows_lights = match &payload.lights {
        Some(ids) => driven.any_on_of(ids),
        None => driven.any_on(),
    };
    if let Some(ids) = &payload.lights {
        let is_a_strip = |id: &str| id != HUE_LIGHT_ID && !driven.has(id);
        let first_layout = match first_named_layout(ids, is_a_strip, saved.as_ref()) {
            Ok(layout) => layout,
            Err(id) => {
                return Ok(not_started(
                    LED_TEST_PATTERN_INVALID_PARAMS,
                    "The test names no light, or one that is not there.",
                    id,
                ))
            }
        };
        strips = strips.only(ids);
        if let Some(order) = test_pattern_color_order(&payload.pattern) {
            strips.pin_color_order(order);
        }
        let first_strip = ids.iter().find(|id| is_a_strip(id));
        names_a_strip = first_strip.is_some();
        let drawn_on = strips.driven.first().map(|strip| &strip.strip_id);
        if drawn_on.is_some_and(|id| id.as_ref() != first_strip) {
            led_calibration = None;
            test_tape = None;
        }
        if strips.driven.is_empty() && led_calibration.is_none() {
            led_calibration = first_layout;
        }
        let names_one_of_them = ids.iter().any(|id| driven.has(id));
        if !names_a_strip && led_calibration.is_none() && names_one_of_them {
            // Alone it is drawn for as many as it has, so that none is passed over. Another light, or Hue, may
            // be where such a layout has no LED, and a picture has two at least.
            let own = match &ids[..] {
                [alone] => driven.light(alone).and_then(|light| light.layout()),
                _ => None,
            };
            let own = own.filter(|layout| layout.total_leds > 1);
            led_calibration = Some(own.unwrap_or_else(round_the_screen));
        }
    }
    let hue_available = hue_runtime_state
        .output_live()
        .current()
        .is_some_and(|context| !context.channels.is_empty());

    let requested = payload.targets.clone().unwrap_or_default();
    // Named strips are all that is left of `strips`.
    let want_usb = strips.named || requested.is_empty() || requested.iter().any(|t| t == "usb");
    let want_hue = payload
        .lights
        .as_ref()
        .unwrap_or(&requested)
        .iter()
        .any(|light| light == HUE_LIGHT_ID);
    // A bound WLED device IS the "usb" channel — see `UsbOutputPlan`.
    let use_usb = strips.primary().is_some() && want_usb;
    let use_hue = hue_available && want_hue;
    let preview_only = !use_usb && !use_hue && !shows_lights;

    let mut targets: Vec<String> = Vec::new();
    if use_usb {
        targets.push("usb".to_string());
    }
    if use_hue {
        targets.push("hue".to_string());
    }

    let mut config = LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        solid: None,
        ambilight: Some(test_pattern_ambilight(payload.brightness)),
        effect: None,
        targets: Some(targets),
        with_lights: shows_lights,
        display_id: None,
        led_calibration,
        color_correction: None,
        firmware_profile: None,
        chip_type: None,
        color_order: test_pattern_color_order(&payload.pattern),
        // Where Ambilight samples each lamp, so a test shows a side where the picture would.
        room_geometry: saved.as_ref().and_then(|state| {
            room_sampling_from_state(state, hue_runtime_state.stream_area().as_deref())
        }),
        ..LightingModeConfig::default()
    };

    // A synthetic test needs a real strip layout to size its frame. Resolve
    // the effective calibration up front: with no usable calibration the
    // worker would silently degrade to a single-LED twin (one dot) while the
    // guide is sized for FALLBACK_TOTAL_LEDS — a misleading single-dot
    // preview. Route the user to the calibration flow with a coded status
    // instead. (Never throws — coded status on the Ok result.)
    stamp_stand_in(&mut config, &strips);
    // The saved one is the first strip's, which a test that names others is not for. Hue alone is
    // sampled from the frame it sizes.
    if !names_a_strip {
        maybe_hydrate_led_calibration(&mut config, &|| shell_state::persisted(app));
    }
    // Not with a strip that is there: it would be lit at a length that is not its own.
    if shows_lights && strips.driven.is_empty() {
        config.led_calibration.get_or_insert_with(round_the_screen);
    }
    let effective_total_leds = config
        .led_calibration
        .as_ref()
        .map(|cal| cal.total_leds)
        .unwrap_or(0);
    if effective_total_leds <= 1 {
        return Ok(not_started(
            LED_TEST_PATTERN_NO_CALIBRATION,
            "No LED calibration is available to size the test pattern.",
            None,
        ));
    }

    make_way_for_a_test(app)?;

    // Capture the live mode to restore on stop — but never overwrite a real
    // prior mode with a test mode if we are already previewing.
    {
        let mut owner = runtime_state.lock_owner()?;
        if owner.preview.active_test_pattern.is_none() {
            // Fresh run — rewind the animation. A tweak to an already
            // running pattern keeps its phase instead.
            owner
                .preview
                .pattern_phase
                .store(0f32.to_bits(), Ordering::Relaxed);
            owner.preview.test_prior = Some(owner.active_mode.clone());
        }
        owner.preview.test_payload = Some(payload);
    }

    let result = apply_and_broadcast(
        app,
        config,
        runtime_state.inner(),
        &strips,
        hue_runtime_state.inner(),
        telemetry_state.inner(),
        preview_session.inner(),
        Some(test_config),
        test_tape,
    )?;

    Ok(start_answer(
        runtime_state.inner(),
        &result.status,
        preview_only,
    ))
}

/// The test was pressed last, so a playing scene ends. Its mode comes back first: that is
/// the one the test's own stop restores.
pub(super) fn make_way_for_a_test<R: Runtime>(app: &AppHandle<R>) -> Result<(), String> {
    let Some(scene) = app.state::<LightingRuntimeState>().lit_scene() else {
        return Ok(());
    };
    stop_scene_lighting(app)?;
    crate::commands::preview::scene_superseded(app, scene);
    Ok(())
}

/// What a start tells the window that asked, once the pattern was applied.
pub(super) fn start_answer(
    runtime_state: &LightingRuntimeState,
    applied: &CommandStatus,
    preview_only: bool,
) -> LedTestPatternResult {
    if !is_ambilight_start_ok(&applied.code) {
        return LedTestPatternResult {
            active: false,
            preview_only,
            run_id: None,
            status: command_status(
                LED_TEST_PATTERN_RUNTIME_ERROR,
                "LED test pattern could not start.",
                Some(format!("{}: {}", applied.code, applied.message)),
            ),
        };
    }
    let code = if preview_only {
        LED_TEST_PATTERN_PREVIEW_ONLY
    } else {
        LED_TEST_PATTERN_STARTED
    };
    LedTestPatternResult {
        active: true,
        preview_only,
        run_id: Some(runtime_state.lock_owner_recovered().preview.test_run),
        status: command_status(code, "LED test pattern started.", None),
    }
}

/// The colour order a test pattern pins, overriding the saved one (caller-wins
/// hydration keeps it). A channel probe lights one wire slot so the user can
/// say which colour appears, which only means something when nothing reorders
/// the slots. Every other pattern keeps the saved order, like any output.
pub(super) fn test_pattern_color_order(kind: &TestPatternKind) -> Option<LedColorOrder> {
    match kind {
        TestPatternKind::ChannelProbe { .. } => Some(LedColorOrder::Rgb),
        _ => None,
    }
}

/// A test pattern reaches the lights through either arm of `apply_mode_change`:
/// a fresh worker, or the in-place retune a running test takes. Accepting only
/// the former reported every change after the first as a failed start.
pub(super) fn is_ambilight_start_ok(code: &str) -> bool {
    code == "AMBILIGHT_MODE_STARTED" || code == "AMBILIGHT_MODE_UPDATED"
}

/// The pre-test mode as a choice of it would run now: its payload and the
/// shared brightness from the retune store, its output stamps and calibration
/// re-read from disk. The snapshot dates from test start and hydration is
/// caller-wins, so stale values would revert a retune, a chip / profile /
/// correction change made mid-test and the calibration editor's
/// save-then-stop. The snapshot's layout survives only when disk has none,
/// instead of dropping to one colour.
pub(super) fn restore_mode_after_test(
    prior: Option<LightingModeConfig>,
    stored: &StoredTuning,
    strips: &StripSet,
    load: &dyn Fn() -> Option<PersistedShellState>,
    stream_area: Option<&str>,
) -> LightingModeConfig {
    let prior = prior.unwrap_or_default();
    let mut restore = restore_payload_for(&prior, stored, load().as_ref(), stream_area);
    stamp_stand_in(&mut restore, strips);
    if let Some(snapshot_calibration) = prior.led_calibration {
        maybe_hydrate_led_calibration(&mut restore, load);
        if restore.led_calibration.is_none() && !restore.unplaced {
            restore.led_calibration = Some(snapshot_calibration);
        }
    }
    restore
}

/// What a transaction's commit does for retunes, after a restore that ran
/// outside one: the restored mode takes them again, and one that arrived
/// after the restore read the store at `generation` is applied now. Not
/// `carried`, so the next choice re-applies rather than trust it.
pub(super) fn accept_retunes_after_restore<R: Runtime>(app: &AppHandle<R>, generation: u64) {
    let hue_output = app.state::<HueRuntimeStateStore>().output_live();
    let accepting = accepting_for_running(app, hue_output);
    app.state::<LightingRuntimeState>()
        .tuning
        .commit_blocking(accepting, generation, false);
}

/// The mode a test or a scene interrupted could not come back and nothing runs: it is no longer what should
/// run either, or the next change of the outputs would light it.
pub(super) fn settle_after_restore<R: Runtime>(app: &AppHandle<R>, interrupted: LightingModeKind) {
    let state = app.state::<LightingRuntimeState>();
    if state.lock_owner_recovered().active_mode.kind == LightingModeKind::Off {
        state.outputs.mode_did_not_come_back(interrupted);
    }
}

/// Stop the running LED test pattern and restore the mode that was active
/// before it started (or force `Off` if that restore itself gets gated by a
/// disconnected sink, so the synthetic worker never gets stranded running).
#[tauri::command]
pub async fn stop_led_test_pattern<R: Runtime>(
    app: AppHandle<R>,
) -> Result<LedTestPatternResult, String> {
    run_mode_transition(app, |app| stop_led_test_pattern_blocking(app)).await
}

pub(super) fn stop_led_test_pattern_blocking<R: Runtime>(
    app: &AppHandle<R>,
) -> Result<LedTestPatternResult, String> {
    let runtime_state = app.state::<LightingRuntimeState>();
    let hue_runtime_state = app.state::<HueRuntimeStateStore>();
    let telemetry_state = app.state::<RuntimeTelemetryState>();
    let preview_session = app.state::<PreviewSessionState>();
    let strips = strips_from(
        &app.state::<LocalOutputRegistry>(),
        shell_state::persisted(app).as_ref(),
    )?;
    let (prior, test_mode) = {
        let mut owner = runtime_state.lock_owner()?;
        let prior = owner.preview.test_prior.take();
        // A user's choice that superseded the test dropped its prior and runs
        // now; the test's own stop still comes (LED Setup's dispose, a
        // Flash's timer) and must not apply Off around the transaction.
        if prior.is_none() && owner.preview.active_test_pattern.is_none() {
            return Ok(LedTestPatternResult {
                active: owner.active_mode.kind != LightingModeKind::Off,
                preview_only: false,
                run_id: None,
                status: command_status(
                    LED_TEST_PATTERN_STOPPED,
                    "No LED test pattern was running.",
                    None,
                ),
            });
        }
        (prior, owner.active_mode.clone())
    };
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
    let mut result = apply_and_broadcast(
        app,
        restore,
        runtime_state.inner(),
        &strips,
        hue_runtime_state.inner(),
        telemetry_state.inner(),
        preview_session.inner(),
        None,
        None,
    )?;

    // A gated restore (DEVICE_NOT_CONNECTED / HUE_NOT_READY) returns before
    // `apply_mode_change` tears the previous worker down, so the synthetic
    // pattern would keep running with no way to stop it. Fall back to Off.
    if runtime_state.test_pattern_active() {
        warn!(
            "[stop_led_test_pattern] restore gated ({}) — forcing Off so the synthetic worker stops",
            result.status.code
        );
        result = apply_and_broadcast(
            app,
            LightingModeConfig::default(),
            runtime_state.inner(),
            &strips,
            hue_runtime_state.inner(),
            telemetry_state.inner(),
            preview_session.inner(),
            None,
            None,
        )?;
    }
    accept_retunes_after_restore(app, stored.generation);
    settle_after_restore(app, interrupted);
    switch_off_left_strips(app, &test_mode);
    join_local_sink(app);

    Ok(LedTestPatternResult {
        active: result.active,
        preview_only: false,
        run_id: None,
        status: command_status(LED_TEST_PATTERN_STOPPED, "LED test pattern stopped.", None),
    })
}

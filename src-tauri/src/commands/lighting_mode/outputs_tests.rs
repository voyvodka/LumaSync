//! The lighting transaction, scenario by scenario. Each test drives the real
//! `apply_mode_change` over a still frame and a recording serial sender, a
//! fake Hue driver that publishes into a real `HueOutputLive`, and an
//! in-memory shell state, then reads what the hardware saw (one ordered event
//! log), what was published, and what was saved.
//!
//! Most scenarios port a case of the frontend orchestrator's suite
//! (`useLightingModeOrchestrator.test.ts`); the name says the behaviour, the
//! comment above it names the case it came from.

use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};
use tauri::{Listener, Manager};

use super::hue_driver::HueAreaVerdict;
use super::led_test_pattern::{
    apply_and_broadcast, start_led_test_pattern, stop_led_test_pattern, StartLedTestPatternPayload,
};
use super::outputs::{
    apply_outputs_with, borrow_hue_for_picture, drop_local_output, latest_choice,
    listen_hue_health, note_hue_reachable, note_settings_saved, output_connected,
    refresh_running_with, release_hue_of_its_area, release_hue_with, restart_hue_with,
    return_hue_from_pictures, wait_for_area_release, ApplyOutputsRequest, ApplyOutputsResult,
    CancelToken, ConnectedBy, Gone, LightingOrigin, PictureHue, ReleaseWait, StripsCheckProbe,
    BOOT_HUE_RETRY_POLL, BOOT_HUE_RETRY_WINDOW,
};
use super::preview_scene::{start_scene_queued, stop_scene_lighting};
use super::snapshot::{
    BootHueRetryState, HueLeftOutReason, LightingPhase, OutputTarget, UsbHeldOutReason,
    LIGHTING_RUNTIME_CHANGED_EVENT,
};
use super::strip_set::StripSet;
use super::test_support::{calibration, worker_test_guard, Rig, RigSetup, Watchdog};
use super::transition::{set_lighting_mode_blocking, stop_lighting};
use super::tuning::{retune_lighting, LightingTuning};
use super::usb_output::SOLID_HOLD_INTERVAL;
use super::{
    stop_lighting_blocking, AmbilightPayload, LightingModeConfig, LightingModeKind,
    SolidColorPayload, ACTIVE_AMBILIGHT_WORKERS,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::test_helpers::dummy_active_stream_context;
use crate::commands::hue::state_store::{
    HueActiveOutputContext, HueActiveStreamContext, HueRuntimeStateStore, HueRuntimeTriggerSource,
};
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType,
};
use crate::commands::local_outputs::{LocalOutputRegistry, UsbOutputPlan};
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternKind, TestPatternSpeed};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::shutdown::{app_cleanup_steps, run_cleanup, CleanupBudget};
use crate::test_wait::{eventually_by, wait_until, FAR_OFF};

use OutputTarget::{Hue, Usb};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

fn solid(r: u8) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r,
            g: 20,
            b: 30,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ..LightingModeConfig::default()
    }
}

fn ambilight(brightness: f32) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            brightness,
            ..AmbilightPayload::default()
        }),
        ..LightingModeConfig::default()
    }
}

fn off() -> LightingModeConfig {
    LightingModeConfig::default()
}

fn request(
    origin: LightingOrigin,
    mode: Option<LightingModeConfig>,
    targets: Option<&[OutputTarget]>,
) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|targets| targets.iter().map(|t| t.as_str().to_string()).collect()),
        lights: None,
        origin,
        scene: None,
    }
}

fn user(mode: Option<LightingModeConfig>, targets: Option<&[OutputTarget]>) -> ApplyOutputsRequest {
    request(LightingOrigin::User, mode, targets)
}

fn apply(rig: &Rig, request: ApplyOutputsRequest) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

fn spawn_apply(
    rig: &Rig,
    request: ApplyOutputsRequest,
) -> JoinHandle<Result<ApplyOutputsResult, String>> {
    let handle = rig.handle();
    spawn(async move { apply_outputs_with(&handle, request).await })
}

/// The strip every rig connects.
fn strip() -> UsbOutputPlan {
    UsbOutputPlan::Serial(super::TEST_PORT.to_string())
}

/// That strip as saved: one that is not connected is missing, rather than never added.
fn strip_saved() -> serde_json::Value {
    json!({ "ledStrips": [{
        "id": "strip-1",
        "enabled": true,
        "transport": { "kind": "serial", "portName": super::TEST_PORT },
        "hardware": {},
        "layout": calibration(),
    }] })
}

/// The watcher's half of a cable pulled, once the registry holds no other output.
fn unplug(rig: &Rig) -> Option<ApplyOutputsResult> {
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).expect("the drop resolves")
}

fn release(rig: &Rig, trigger: HueRuntimeTriggerSource) -> ApplyOutputsResult {
    block_on(release_hue_with(&rig.handle(), trigger)).expect("release resolves")
}

fn restart_hue(rig: &Rig) -> ApplyOutputsResult {
    block_on(restart_hue_with(&rig.handle())).expect("restart resolves")
}

fn spawn_restart_hue(rig: &Rig) -> JoinHandle<Result<ApplyOutputsResult, String>> {
    let handle = rig.handle();
    spawn(async move { restart_hue_with(&handle).await })
}

fn retune(rig: &Rig, tuning: LightingTuning) -> String {
    block_on(retune_lighting(rig.handle(), tuning))
        .expect("retune resolves")
        .status
        .code
}

/// Brings a mode up as a user choice and forgets what that took.
fn running(rig: &Rig, mode: LightingModeConfig, targets: &[OutputTarget]) {
    let started = apply(rig, user(Some(mode), Some(targets)));
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
}

fn events(rig: &Rig) -> Vec<String> {
    rig.log.events()
}

fn has(rig: &Rig, event: &str) -> bool {
    events(rig).iter().any(|e| e == event)
}

fn order(rig: &Rig, first: &str, then: &str) -> bool {
    match (rig.log.seq_of(first), rig.log.seq_of(then)) {
        (Some(a), Some(b)) => a < b,
        _ => false,
    }
}

fn mode_events(rig: &Rig) -> Vec<String> {
    events(rig)
        .into_iter()
        .filter(|e| e.starts_with("mode:"))
        .collect()
}

fn poison<T: Send>(mutex: &Mutex<T>) {
    let _ = std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let _guard = mutex.lock();
                panic!("poisoning the lock on purpose");
            })
            .join()
    });
}

// ---------------------------------------------------------------------------
// Starting point and target choices
// ---------------------------------------------------------------------------

/// "starts OFF on the default target set"
#[test]
fn a_fresh_runtime_reports_off_with_nothing_driven() {
    let rig = Rig::new(RigSetup::default());
    let snapshot = rig.state().snapshot.read();
    assert_eq!(snapshot.mode.kind, LightingModeKind::Off);
    assert!(!snapshot.active);
    assert!(snapshot.active_targets.is_empty());
    assert_eq!(snapshot.phase, LightingPhase::Idle);
}

/// "persists the target selection even while nothing is running (INV-17)"
#[test]
fn a_target_choice_is_saved_even_while_off_and_touches_nothing() {
    let rig = Rig::new(RigSetup::default());
    let result = apply(&rig, user(None, Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["hue"])));
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
}

// ---------------------------------------------------------------------------
// Removing a target from a running mode
// ---------------------------------------------------------------------------

/// "retains a target whose stop rejected and raises the notice"
#[test]
fn a_hue_removal_whose_stop_does_not_confirm_keeps_hue_listed() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);

    let result = apply(&rig, user(None, Some(&[Usb])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
    assert!(result.snapshot.active_targets.contains(&Hue));
    // The worker lets go of Hue before the stream stops.
    assert!(
        order(&rig, "mode:solid:usb", "hue:stop:system"),
        "{:?}",
        events(&rig)
    );
}

/// "drops USB by re-applying the mode on Hue, not by stopping the runtime"
#[test]
fn dropping_usb_re_applies_the_mode_on_hue() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);

    let result = apply(&rig, user(None, Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["mode:solid:hue"]);
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.mode.targets, Some(vec!["hue".to_string()]));
}

/// "falls back to stopping the runtime when the re-apply is refused with the
/// old mode still running"
#[test]
fn a_refused_usb_removal_stops_the_strip_rather_than_leave_it_lit() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    rig.hue.stream_drops();
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    let result = apply(&rig, user(None, Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert!(result.outcome.mode_ended);
    assert!(has(&rig, "mode:off:"), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!result.snapshot.active_targets.contains(&Usb));
}

/// "an unplug drops USB the same way without writing the saved targets"
#[test]
fn an_unplug_drops_usb_the_same_way_without_saving() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    let written_before = rig.written_keys().len();

    let result = unplug(&rig).expect("the mode follows");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["mode:solid:hue"]);
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
    assert_eq!(
        rig.written_keys().len(),
        written_before,
        "{:?}",
        rig.written_keys()
    );
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

#[test]
fn unplugging_the_only_target_ends_the_mode_and_keeps_the_selection() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    let written_before = rig.written_keys().len();

    let result = unplug(&rig).expect("the mode follows");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(result.outcome.mode_ended);
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert!(!rig.worker_running());
    assert_eq!(rig.written_keys().len(), written_before);
}

// ---------------------------------------------------------------------------
// The strip goes and comes back: the session, what is saved, what is said
// ---------------------------------------------------------------------------

fn usb_held_out(rig: &Rig) -> Option<UsbHeldOutReason> {
    rig.state().snapshot.read().usb_held_out_reason
}

fn plug_in(rig: &Rig) {
    rig.set_serial_connected(true);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
}

#[test]
fn an_unplug_ends_the_mode_and_says_so() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);

    unplug(&rig);

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(
        usb_held_out(&rig),
        Some(UsbHeldOutReason::UnpluggedLightsOff)
    );
    assert!(
        packets_after(&rig, "mode:off:").is_empty(),
        "a black frame would open the port again"
    );

    // Back: the lights stay as the unplug left them, and there is nothing more to say.
    plug_in(&rig);
    rig.wait_for_rest();
    assert_eq!(usb_held_out(&rig), None);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn an_unplug_beside_hue_says_the_others_carry_on() {
    let rig = running_on_both();

    unplug(&rig);
    assert_eq!(usb_held_out(&rig), Some(UsbHeldOutReason::Unplugged));

    plug_in(&rig);
    wait_until("the strip never came back into the mode", || {
        rig.state().snapshot.read().active_targets == vec![Usb, Hue]
    });
    assert_eq!(usb_held_out(&rig), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// Nothing ran, so nothing is told; the selection still follows the cable, both ways.
#[test]
fn an_unplug_while_off_says_nothing() {
    for (targets, rest) in [(vec![Usb], vec![Usb]), (vec![Usb, Hue], vec![Hue])] {
        let rig = Rig::new(RigSetup::default());
        running(&rig, solid(1), &targets);
        apply(&rig, user(Some(off()), None));

        unplug(&rig);
        let shown = rig.state().snapshot.read();
        assert_eq!(shown.usb_held_out_reason, None);
        assert_eq!(shown.selected_targets, rest);

        // No transaction follows with the mode Off, and Outputs must not go on showing USB off.
        plug_in(&rig);
        assert_eq!(rig.state().snapshot.read().selected_targets, targets);
    }
}

/// The strip came back before the unplug had its turn at the lights.
#[test]
fn a_replug_before_the_unplug_runs_keeps_the_mode() {
    for targets in [vec![Usb], vec![Usb, Hue]] {
        let rig = Rig::new(RigSetup::default());
        running(&rig, solid(1), &targets);
        let state = rig.state();
        let turn = block_on(state.transitions.lock());
        rig.set_serial_connected(false);
        state.lose_serial_port(super::TEST_PORT);
        let handle = rig.handle();
        let unplug = spawn(async move { drop_local_output(&handle, Gone::Unplugged).await });
        wait_until("the unplug was recorded", || {
            !state.outputs.intent().targets.contains(&Usb)
        });

        plug_in(&rig);
        drop(turn);
        block_on(unplug).unwrap().unwrap();

        wait_until("the strip left the mode", || {
            let shown = state.snapshot.read();
            shown.active_targets == targets && shown.selected_targets == targets
        });
        assert_eq!(rig.running().kind, LightingModeKind::Solid);
        assert_eq!(usb_held_out(&rig), None);
        // The controller started again without a frame, and Solid sends none by itself.
        wait_until("the strip got its colour again", || {
            !rig.log.packets().is_empty()
        });
    }
}

/// The unplug's transaction is past planning when the strip returns: the mode runs without it, and
/// takes it in after.
#[test]
fn a_replug_while_the_unplug_runs_brings_the_strip_back() {
    let rig = running_on_both();
    let state = rig.state();
    let held = state.runtime.lock().unwrap();
    rig.set_serial_connected(false);
    let handle = rig.handle();
    let unplug = spawn(async move { drop_local_output(&handle, Gone::Unplugged).await });
    wait_until("the unplug has its turn", || {
        state.snapshot.read().phase == LightingPhase::Applying
    });
    plug_in(&rig);
    drop(held);
    block_on(unplug).unwrap().unwrap();

    wait_until("the strip never came back into the mode", || {
        state.snapshot.read().active_targets == vec![Usb, Hue]
    });
}

/// It used to switch itself back on, and save that.
#[test]
fn a_deselected_strip_reconnects_dark() {
    let rig = running_on_both();
    apply(&rig, user(None, Some(&[Hue])));
    rig.set_serial_connected(false);
    assert!(unplug(&rig).is_none(), "nothing the user has on went away");
    rig.log.clear();

    plug_in(&rig);

    rig.wait_for_rest();
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.state().snapshot.read().selected_targets, vec![Hue]);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["hue"])));
}

/// A window builds its list from the session's selection, which an outage changes: only what the
/// request changes against that is the user's.
#[test]
fn a_choice_made_while_the_strip_is_missing_keeps_it_saved() {
    let rig = running_on_both();
    unplug(&rig);
    // Hue is all the session has, so a window that sends it back changes nothing.
    apply(&rig, user(None, Some(&[Hue])));
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
    plug_in(&rig);
    wait_until("the strip was taken for one turned off", || {
        rig.state().snapshot.read().active_targets == vec![Usb, Hue]
    });
}

/// Hue the session took up by itself is not saved by a choice about the strip.
#[test]
fn a_choice_about_the_strip_does_not_save_a_hue_the_session_took_up() {
    let rig = running_on_both();
    rig.seed(json!({ "lastOutputTargets": ["usb"] }));
    unplug(&rig);

    // What the user's Connect sends: the session's selection, and the strip.
    rig.set_serial_connected(true);
    apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
    assert_eq!(
        rig.state().snapshot.read().active_targets,
        vec![Usb, Hue],
        "the session goes on as it is"
    );

    // Turning Hue on or off is about Hue, and saved.
    apply(&rig, user(None, Some(&[Usb])));
    apply(&rig, user(None, Some(&[Usb, Hue])));
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// A strip that would not start drops from the session like one unplugged, and its next connect is
/// what brings it back.
#[test]
fn a_strip_a_choice_found_missing_joins_when_it_connects() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: strip_saved(),
        ..RigSetup::default()
    });
    let chosen = apply(&rig, user(Some(solid(1)), Some(&[Usb, Hue])));
    assert_eq!(chosen.outcome.dropped_targets, vec![Usb]);

    plug_in(&rig);

    wait_until("the strip never joined", || {
        rig.state().snapshot.read().active_targets == vec![Usb, Hue]
    });
}

// ---------------------------------------------------------------------------
// Off
// ---------------------------------------------------------------------------

/// "routes the OFF transition to stopLighting and clears active targets"
#[test]
fn off_stops_the_worker_and_clears_the_outputs() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);

    let result = apply(&rig, user(Some(off()), None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(has(&rig, "mode:off:"));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(result.snapshot.active_targets.is_empty());
    assert_eq!(result.snapshot.phase, LightingPhase::Idle);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

/// The power button turns the lights back on in the last lit kind, which an Off
/// must not overwrite.
#[test]
fn a_lit_choice_saves_its_kind_and_an_off_keeps_it() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    assert_eq!(rig.saved("lastLitKind"), Some(json!("solid")));

    apply(&rig, user(Some(off()), None));

    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
    assert_eq!(rig.saved("lastLitKind"), Some(json!("solid")));
}

/// The worker holds a handle on the Hue sender; the stream stops second.
#[test]
fn off_stops_the_worker_before_the_hue_stream() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);

    apply(&rig, user(Some(off()), None));

    assert!(
        order(&rig, "mode:off:", "hue:stop:mode_control"),
        "{:?}",
        events(&rig)
    );
    assert!(!rig.hue.streaming());
}

/// "still asks the other target to stop" and "drops the target that stopped
/// and keeps the one that did not"
#[test]
fn off_still_stops_hue_when_the_strip_stop_fails() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    poison(&rig.state().runtime);

    let result = apply(&rig, user(Some(off()), None));

    assert!(has(&rig, "hue:stop:mode_control"), "{:?}", events(&rig));
    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.stop_failed, vec![Usb]);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.snapshot.phase, LightingPhase::Idle);
}

// ---------------------------------------------------------------------------
// Off turns the lights off — a user's Off only
// ---------------------------------------------------------------------------

/// What a blank of the rig's 59-LED strip puts on the wire.
fn black_frame() -> Vec<u8> {
    encode_packet_for_output(
        FirmwareProfile::default(),
        LedChipType::default(),
        1.0,
        &[[0, 0, 0]; 59],
        &EncoderPlan::new(&ColorCorrectionConfig::default()),
        0,
    )
}

/// Strip packets sent after `event`.
fn packets_after(rig: &Rig, event: &str) -> Vec<Vec<u8>> {
    let at = rig.log.seq_of(event).expect("the event happened");
    rig.log
        .packets()
        .into_iter()
        .filter(|(seq, _)| *seq > at)
        .map(|(_, packet)| packet)
        .collect()
}

fn hue_stops(rig: &Rig) -> Vec<HueLightsAfterStop> {
    rig.hue.stop_lights()
}

/// A strip holds the last frame it was sent, so stopping the worker alone
/// left Ambilight's last colours up.
#[test]
fn off_paints_the_strip_black_once_the_worker_has_stopped() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    wait_until("the worker never drove the strip", || {
        !rig.log.packets().is_empty()
    });

    apply(&rig, user(Some(off()), None));

    assert_eq!(packets_after(&rig, "mode:off:"), vec![black_frame()]);
    assert!(!rig.worker_running());
}

/// Solid writes once; nothing but Off's black frame ever replaced it.
#[test]
fn off_from_solid_paints_the_strip_black() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(200), &[Usb]);

    apply(&rig, user(Some(off()), None));

    assert_eq!(packets_after(&rig, "mode:off:"), vec![black_frame()]);
}

#[test]
fn off_switches_the_hue_lights_off_by_default() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);

    apply(&rig, user(Some(off()), None));

    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::TurnOff]);
    assert!(
        order(&rig, "mode:off:", "hue:stop:mode_control"),
        "{:?}",
        events(&rig)
    );
}

/// The choice is read when Off runs, so a change made after the mode started
/// — in any window — counts.
#[test]
fn off_reads_the_hue_choice_when_it_runs() {
    let rig = Rig::new(RigSetup {
        state: json!({ "hueOffBehavior": "turnOff" }),
        ..RigSetup::default()
    });
    running(&rig, solid(1), &[Usb, Hue]);
    rig.seed(json!({ "hueOffBehavior": "restore" }));

    apply(&rig, user(Some(off()), None));
    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::Restore]);
    // The strip goes dark whatever Hue does.
    assert_eq!(packets_after(&rig, "mode:off:"), vec![black_frame()]);

    running(&rig, solid(1), &[Usb, Hue]);
    rig.seed(json!({ "hueOffBehavior": "turnOff" }));
    apply(&rig, user(Some(off()), None));
    assert_eq!(
        hue_stops(&rig),
        vec![HueLightsAfterStop::Restore, HueLightsAfterStop::TurnOff]
    );
}

#[test]
fn the_tray_and_the_popup_off_switch_the_lights_off_too() {
    for origin in [LightingOrigin::Tray, LightingOrigin::Popup] {
        let rig = Rig::new(RigSetup::default());
        running(&rig, solid(1), &[Usb, Hue]);

        apply(&rig, request(origin, Some(off()), None));

        assert_eq!(
            hue_stops(&rig),
            vec![HueLightsAfterStop::TurnOff],
            "{origin:?}"
        );
        assert_eq!(
            packets_after(&rig, "mode:off:"),
            vec![black_frame()],
            "{origin:?}"
        );
    }
}

/// Only pressing Off turns lights off. Taking Hue out of a running mode, the
/// Devices card's stop, and a mode that ends because its outputs went all
/// let the lights go back as they were — and leave the strip alone.
#[test]
fn every_other_way_hue_output_ends_puts_the_lights_back() {
    // One rig at a time: each holds the worker-test guard.
    let ended_by = |end: &dyn Fn(&Rig)| {
        let rig = Rig::new(RigSetup::default());
        running(&rig, solid(1), &[Usb, Hue]);
        end(&rig);
        let blanked = rig
            .log
            .seq_of("mode:off:")
            .is_some_and(|_| !packets_after(&rig, "mode:off:").is_empty());
        (hue_stops(&rig), blanked)
    };
    let restored = (vec![HueLightsAfterStop::Restore], false);

    assert_eq!(
        ended_by(&|rig| {
            apply(rig, user(None, Some(&[Usb])));
        }),
        restored,
        "Hue taken out of the running mode"
    );
    assert_eq!(
        ended_by(&|rig| {
            release(rig, HueRuntimeTriggerSource::DeviceSurface);
        }),
        restored,
        "the Devices card's stop"
    );
    assert_eq!(
        ended_by(&|rig| {
            apply(rig, user(None, Some(&[])));
        }),
        restored,
        "every output deselected is not pressing Off"
    );
}

/// A launch that finds Off saved has nothing running to switch off.
#[test]
fn a_launch_whose_saved_mode_is_off_touches_no_light() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "off" },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });

    let result = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(hue_stops(&rig).is_empty(), "{:?}", events(&rig));
    assert!(rig.log.packets().is_empty());
}

/// Off with nothing running sends the strip nothing. Hue still gets its stop,
/// as it always did, which writes nothing without a session to end.
#[test]
fn off_while_nothing_runs_sends_the_strip_nothing() {
    let rig = Rig::new(RigSetup::default());

    let result = apply(&rig, user(Some(off()), None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(rig.log.packets().is_empty());
    assert!(!events(&rig).iter().any(|e| e.starts_with("wled:")));
}

/// Ambilight chosen straight after Off waits for Off's stop and starts
/// afterwards: a switch-off can never land under the new stream.
#[test]
fn ambilight_right_after_off_starts_once_the_switch_off_is_done() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    let stop_gate = rig.hue.hold_stops();

    let off = spawn_apply(&rig, user(Some(off()), None));
    wait_until("Off reached Hue", || rig.hue.stops_entered() == 1);
    let on = spawn_apply(&rig, user(Some(ambilight(1.0)), None));
    rig.wait_in_the_queue(1);
    assert_eq!(rig.hue.starts_entered(), 1, "the start overtook the stop");
    stop_gate.add_permits(1);
    block_on(off).unwrap().unwrap();
    let on = block_on(on).unwrap().unwrap();

    assert_eq!(on.status.code, "OUTPUTS_APPLIED");
    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::TurnOff]);
    assert!(
        order(&rig, "hue:stop:mode_control", "hue:start"),
        "{:?}",
        events(&rig)
    );
    assert!(rig.hue.streaming());
}

/// A WLED device leaves realtime mode ~2 s after the last frame and goes back
/// to its own effect, so black alone does not keep it dark.
#[test]
fn off_on_a_wled_strip_paints_it_black_and_switches_it_off() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    receiver.set_read_timeout(Some(FAR_OFF)).unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);
    running(&rig, solid(200), &[Usb]);
    let mut datagram = [0u8; 2048];
    let (len, _) = receiver.recv_from(&mut datagram).expect("the Solid frame");
    assert!(datagram[2..len].iter().any(|byte| *byte != 0));

    apply(&rig, user(Some(off()), None));

    // Resends of the Solid frame from before the Off may still be queued.
    let len = loop {
        let (len, _) = receiver.recv_from(&mut datagram).expect("a black frame");
        if datagram[2..len].iter().all(|byte| *byte == 0) {
            break len;
        }
    };
    assert_eq!(datagram[0], 2, "DRGB");
    assert_eq!(len, 2 + 59 * 3);
    let lets_go = rig.state().lock_owner_recovered().solid_holds.is_empty();
    assert!(lets_go, "the Solid frame is still held");
    receiver
        .set_read_timeout(Some(SOLID_HOLD_INTERVAL + SOLID_HOLD_INTERVAL / 5))
        .unwrap();
    assert!(
        receiver.recv_from(&mut datagram).is_err(),
        "nothing may follow the black frame: a held Solid frame would light the switched-off device again"
    );
    assert!(
        order(&rig, "mode:off:", "wled:off:127.0.0.1"),
        "{:?}",
        events(&rig)
    );
}

/// One frame lit a Solid colour only until the device's realtime timeout ran out.
#[test]
fn solid_on_a_wled_strip_is_resent_inside_its_realtime_timeout() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    receiver.set_read_timeout(Some(FAR_OFF)).unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);
    running(&rig, solid(200), &[Usb]);

    let mut datagram = [0u8; 2048];
    let (len, _) = receiver.recv_from(&mut datagram).expect("the Solid frame");
    let first = datagram[..len].to_vec();
    let realtime_timeout = Duration::from_secs(first[1].into());
    assert!(SOLID_HOLD_INTERVAL * 2 < realtime_timeout);
    for _ in 0..2 {
        let (len, _) = receiver.recv_from(&mut datagram).expect("a resend");
        assert_eq!(&datagram[..len], &first[..]);
    }
}

#[test]
fn a_wled_strip_is_not_switched_off_when_its_mode_ends_another_way() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);
    running(&rig, solid(200), &[Usb]);

    apply(&rig, user(None, Some(&[])));

    assert!(has(&rig, "mode:off:"), "{:?}", events(&rig));
    assert!(!events(&rig).iter().any(|e| e.starts_with("wled:")));
}

// ---------------------------------------------------------------------------
// Starts that fail, and starts that run
// ---------------------------------------------------------------------------

/// "classifies a screen-recording denial…", "distinguishes a missing display…",
/// "keeps an unknown reason visible…": the reason reaches the frontend as sent.
#[test]
fn a_capture_failure_reports_its_reason_verbatim() {
    for reason in [
        "AMBILIGHT_CAPTURE_PERMISSION_DENIED",
        "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND",
        "AMBILIGHT_CAPTURE_NOT_YET_INVENTED",
    ] {
        let rig = Rig::new(RigSetup::default());
        rig.fail_capture(Some(reason));

        let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));

        assert_eq!(result.status.code, "OUTPUTS_START_FAILED", "{reason}");
        assert_eq!(result.status.details.as_deref(), Some(reason));
        let applied = result.outcome.apply_status.expect("the apply answered");
        assert_eq!(applied.code, "AMBILIGHT_MODE_START_FAILED");
        assert_eq!(applied.details.as_deref(), Some(reason));
    }
}

/// "does not commit or persist a mode the backend refused to start"
#[test]
fn a_start_that_failed_is_neither_shown_nor_saved() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));

    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(!result.snapshot.active_targets.contains(&Usb));
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert!(!rig.written_keys().contains(&"lightingMode".to_string()));
}

/// "does not commit when a gate refuses while another kind is still live"
#[test]
fn a_gate_refusal_keeps_the_mode_that_runs() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    rig.set_serial_connected(false);
    let saved_before = rig.saved("lightingMode");

    let result = apply(&rig, user(Some(ambilight(1.0)), None));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert_eq!(
        result.status.details.as_deref(),
        Some("DEVICE_NOT_CONNECTED")
    );
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Solid);
    assert_eq!(rig.saved("lightingMode"), saved_before);
}

/// An older build copied the selection into `lightingMode`, where nothing read
/// it; the next save leaves it out.
#[test]
fn a_saved_mode_drops_the_targets_an_older_build_wrote() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lightingMode": { "kind": "solid", "targets": ["hue"] } }),
        ..RigSetup::default()
    });

    apply(&rig, user(Some(ambilight(0.8)), Some(&[Usb])));

    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved.get("targets"), None);
}

/// "commits the mode when the backend accepts it" and "stays silent when the
/// start succeeds"
#[test]
fn an_accepted_start_is_shown_and_saved() {
    let rig = Rig::new(RigSetup::default());

    let result = apply(&rig, user(Some(ambilight(0.8)), Some(&[Usb])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        result.outcome.apply_status.map(|s| s.code).as_deref(),
        Some("AMBILIGHT_MODE_STARTED")
    );
    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
    wait_until("the strip never received a frame", || {
        !rig.log.packets().is_empty()
    });
}

// ---------------------------------------------------------------------------
// A strip nobody has laid out
// ---------------------------------------------------------------------------

/// LumaSync v1: a header, brightness, the count, three bytes an LED and a checksum.
fn leds_of(packet: &[u8]) -> Vec<[u8; 3]> {
    let (pixels, rest) = packet[5..packet.len() - 1].as_chunks::<3>();
    assert!(rest.is_empty());
    let count = usize::from(u16::from_le_bytes([packet[3], packet[4]]));
    assert_eq!(count, pixels.len());
    pixels.to_vec()
}

/// What the LEDs of a packet draw together, each colour 20 mA at full.
fn draws_ma(packet: &[u8]) -> f32 {
    let steps = leds_of(packet)
        .into_iter()
        .flatten()
        .map(u32::from)
        .sum::<u32>();
    // The firmware dims by the frame's brightness.
    steps as f32 * f32::from(packet[2]) / 255.0 * 20.0 / 255.0
}

fn without_a_layout() -> Rig {
    Rig::new(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    })
}

/// Every mode was refused, and Hue stayed dark with it.
#[test]
fn a_strip_without_a_layout_is_lit_in_one_colour_and_holds_nobody_back() {
    let white = || LightingModeConfig {
        solid: Some(SolidColorPayload {
            r: 255,
            g: 255,
            b: 255,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ..solid(255)
    };
    let effect = || LightingModeConfig {
        kind: LightingModeKind::Effect,
        ..LightingModeConfig::default()
    };
    for targets in [&[Usb][..], &[Usb, Hue]] {
        for mode in [white(), ambilight(1.0), effect()] {
            let rig = without_a_layout();
            let kind = mode.kind;
            let result = apply(&rig, user(Some(mode), Some(targets)));
            assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{kind:?}");
            assert_eq!(result.snapshot.active_targets, targets);
            assert_eq!(rig.hue.streaming(), targets.contains(&Hue));
            wait_until("it is lit", || {
                let packets = rig.log.packets();
                packets.last().is_some_and(|(_, last)| draws_ma(last) > 0.0)
            });
            let packets = rig.log.packets();
            for (_, packet) in &packets {
                assert_eq!(leds_of(packet).len(), 300, "{kind:?}");
                assert!(draws_ma(packet) <= 400.0, "{kind:?}");
                // The brightness is in the pixels.
                assert_eq!(packet[2], 255);
            }

            apply(&rig, user(Some(kind_only(LightingModeKind::Off)), None));
            let last = rig.log.packets().pop().unwrap().1;
            assert_eq!(leds_of(&last), [[0; 3]; 300], "{kind:?}");
        }
    }
}

/// Its colour has no place on the screen, and one frame that did not fit the layout took Hue's lamps with it. The
/// saved layout is the strip's that is away.
#[test]
fn the_preview_goes_on_beside_a_strip_without_a_layout() {
    for mode in [ambilight(1.0), solid(200)] {
        let strip = |id: &str, port: &str| {
            json!({ "id": id, "enabled": true, "hardware": {},
                "transport": { "kind": "serial", "portName": port } })
        };
        let mut away = strip("away", "COM98");
        away["layout"] = calibration();
        let rig = super::picture_press_tests::with_preview(Rig::new(RigSetup {
            state: json!({ "ledStrips": [away, strip("here", super::TEST_PORT)] }),
            calibrated: false,
            ..RigSetup::default()
        }));
        let frames: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let to = Arc::clone(&frames);
        let preview = rig
            .app
            .state::<crate::commands::preview::PreviewSessionState>();
        preview.subscribe_for_test(
            "led-twin-overlay-1",
            tauri::ipc::Channel::new(move |body| {
                if let tauri::ipc::InvokeResponseBody::Raw(bytes) = body {
                    to.lock().unwrap().push(bytes);
                }
                Ok(())
            }),
        );
        let kind = mode.kind;
        apply(&rig, user(Some(mode), Some(&[Usb, Hue])));
        wait_until("no frame fits its layout", || {
            let layout = preview.twin_layout_for_test();
            let fits = |layout: &crate::commands::preview::feed::TwinLayout| {
                assert_eq!(layout.leds, None, "{kind:?}");
                let length = 16 + 3 * layout.lamps.len();
                let revision = layout.layout_revision.to_le_bytes();
                let frames = frames.lock().unwrap();
                let last = frames.last();
                !layout.lamps.is_empty()
                    && last.is_some_and(|last| last.len() == length && last[4..8] == revision)
            };
            rig.hue.streaming() && layout.as_ref().is_some_and(fits)
        });
    }
}

/// Three beats of white at half were 1.8 A.
#[test]
fn a_blink_of_a_strip_without_a_layout_keeps_to_the_limit() {
    let rig = without_a_layout();
    rig.seed(
        json!({ "ledStrips": [{ "id": "new", "enabled": true, "hardware": {},
        "transport": { "kind": "serial", "portName": super::TEST_PORT } }] }),
    );
    block_on(super::blink::blink_strip(&rig.handle(), "new")).unwrap();
    let drawn: Vec<f32> = rig
        .log
        .packets()
        .iter()
        .map(|(_, packet)| draws_ma(packet))
        .collect();
    let most = drawn.iter().copied().fold(0.0, f32::max);
    assert!((300.0..=400.0).contains(&most), "{drawn:?}");
}

/// The strip that stands in is laid out while it is lit, and the saved primary has no layout either.
#[test]
fn a_layout_that_is_saved_for_a_stand_in_reaches_it_too() {
    let strip = |id: &str, port: &str, layout: serde_json::Value| {
        json!({ "id": id, "enabled": true, "hardware": {}, "layout": layout,
            "transport": { "kind": "serial", "portName": port } })
    };
    let strips = |here: serde_json::Value| {
        let away = strip("away", "COM98", serde_json::Value::Null);
        json!({ "ledStrips": [away, strip("here", super::TEST_PORT, here)] })
    };
    let rig = without_a_layout();
    rig.seed(strips(serde_json::Value::Null));
    apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));
    assert_eq!(rig.running().led_calibration, None);
    rig.seed(strips(calibration()));
    note_settings_saved(
        &rig.handle(),
        [crate::models::led_strips::OTHER_STRIPS_CHANGED],
    );
    wait_until("it is lit along its layout", || {
        let last = rig.log.packets().pop().unwrap().1;
        leds_of(&last)[..59].iter().any(|led| *led != [0; 3])
            && rig
                .running()
                .led_calibration
                .is_some_and(|layout| layout.total_leds == 59)
    });
}

/// The slider does something all the way, although one white LED alone is over what each may have.
#[test]
fn a_strip_without_a_layout_follows_the_brightness() {
    let rig = without_a_layout();
    let drawn = |brightness: f32| {
        let mode = LightingModeConfig {
            solid: Some(SolidColorPayload {
                r: 255,
                g: 200,
                b: 120,
                brightness,
                kelvin: None,
                painted: None,
            }),
            ..solid(255)
        };
        apply(&rig, user(Some(mode), Some(&[Usb])));
        draws_ma(&rig.log.packets().pop().unwrap().1)
    };
    let drawn = [1.0, 0.75, 0.5, 0.25, 0.1].map(drawn);
    assert!(
        drawn[0] > 350.0 && drawn.is_sorted_by(|a, b| a > b),
        "{drawn:?}"
    );
}

/// It is saved while the strip is lit, and the strip is one of many LEDs from then on.
#[test]
fn a_layout_that_is_saved_takes_the_strip_out_of_its_one_colour() {
    let rig = without_a_layout();
    apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));
    rig.seed(json!({ "ledCalibration": calibration() }));
    note_settings_saved(&rig.handle(), ["ledCalibration"]);
    wait_until("it is lit along its layout", || {
        let last = rig.log.packets().pop().unwrap().1;
        leds_of(&last).len() == 59
    });
}

/// "fills omitted payloads from the current mode and carries the selected targets"
#[test]
fn a_mode_choice_keeps_the_last_payloads_and_saves_the_selection() {
    let rig = Rig::new(RigSetup::default());
    let mut first = solid(10);
    first.ambilight = Some(AmbilightPayload {
        brightness: 0.7,
        saturation: Some(1.3),
        ..AmbilightPayload::default()
    });
    running(&rig, first, &[Usb]);

    let bare = LightingModeConfig {
        kind: LightingModeKind::Solid,
        ..LightingModeConfig::default()
    };
    let result = apply(&rig, user(Some(bare), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.solid.as_ref().map(|s| s.r), Some(10));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["r"], json!(10));
    assert_eq!(
        saved["ambilight"]["saturation"]
            .as_f64()
            .map(|s| (s * 10.0).round()),
        Some(13.0)
    );
    // One brightness: the Ambilight kept is saved at the one Solid was chosen with.
    assert_eq!(
        saved["ambilight"]["brightness"],
        saved["solid"]["brightness"]
    );
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

// ---------------------------------------------------------------------------
// One brightness for every mode
// ---------------------------------------------------------------------------

fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

fn near(value: f32, expected: f32) -> bool {
    (value - expected).abs() < 1e-4
}

/// Dimmed under Ambilight, the strip stays dim when the user switches to Solid.
#[test]
fn a_brightness_retuned_in_one_mode_is_what_the_next_runs_at() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    assert_eq!(retune(&rig, ambilight_tuning(0.3)), "RETUNE_APPLIED");

    let result = apply(&rig, user(Some(kind_only(LightingModeKind::Solid)), None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    let solid = result.snapshot.mode.solid.as_ref().expect("Solid runs");
    assert!(near(solid.brightness, 0.3), "{}", solid.brightness);
    assert!(near(result.snapshot.brightness, 0.3));
    let saved = rig.saved("lightingMode").unwrap();
    let ambilight = saved["ambilight"]["brightness"].as_f64().unwrap() as f32;
    assert!(near(ambilight, 0.3), "{saved}");
}

/// A payload of the chosen kind is a choice of its brightness; the kind alone,
/// or a retune of a kind that is not running, moves nothing.
#[test]
fn only_a_choice_or_a_retune_of_what_runs_moves_the_brightness() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(0.5), &[Usb]);
    assert_eq!(retune(&rig, solid_tuning(9)), "RETUNE_NOT_RUNNING");

    let effect = apply(&rig, user(Some(kind_only(LightingModeKind::Effect)), None));
    let brightness = effect.snapshot.mode.effect.as_ref().map(|e| e.brightness);
    assert!(brightness.is_some_and(|b| near(b, 0.5)), "{brightness:?}");

    let chosen = apply(&rig, user(Some(solid(10)), None));
    assert!(near(chosen.snapshot.brightness, 1.0));
}

/// Off carries no payload, so the snapshot says what a lit mode would run at.
#[test]
fn off_still_reports_the_shared_brightness() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(0.4), &[Usb]);

    let result = apply(&rig, user(Some(off()), None));

    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(
        near(result.snapshot.brightness, 0.4),
        "{}",
        result.snapshot.brightness
    );
}

/// A payload this session never touched is saved at the shared brightness too,
/// so a build that keeps one per mode reads the same value whatever it starts.
#[test]
fn every_saved_payload_carries_the_shared_brightness() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": {
                "kind": "off",
                "effect": { "id": "wave", "speed": 0.5, "brightness": 0.9 }
            }
        }),
        ..RigSetup::default()
    });

    running(&rig, ambilight(0.4), &[Usb]);

    let saved = rig.saved("lightingMode").unwrap();
    let effect = saved["effect"]["brightness"].as_f64().unwrap() as f32;
    assert!(near(effect, 0.4), "{saved}");
    assert_eq!(
        saved["effect"]["speed"],
        json!(0.5),
        "the rest is carried through"
    );
}

/// A file from a build that kept one brightness per mode starts at the last
/// lit mode's, and the next save writes it into all three.
#[test]
fn a_launch_from_an_older_file_runs_at_the_last_lit_modes_brightness() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lastLitKind": "effect",
            "lightingMode": {
                "kind": "ambilight",
                "ambilight": { "brightness": 0.3 },
                "solid": { "r": 1, "g": 2, "b": 3, "brightness": 0.5 },
                "effect": { "id": "wave", "speed": 0.5, "brightness": 0.8 }
            }
        }),
        ..RigSetup::default()
    });

    let booted = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(booted.status.code, "OUTPUTS_APPLIED", "{booted:?}");
    let ambilight = booted
        .snapshot
        .mode
        .ambilight
        .as_ref()
        .map(|a| a.brightness);
    assert!(ambilight.is_some_and(|b| near(b, 0.8)), "{ambilight:?}");
    assert!(near(booted.snapshot.brightness, 0.8));

    apply(&rig, user(Some(kind_only(LightingModeKind::Solid)), None));
    let saved = rig.saved("lightingMode").unwrap();
    for key in ["ambilight", "solid", "effect"] {
        let brightness = saved[key]["brightness"].as_f64().unwrap() as f32;
        assert!(near(brightness, 0.8), "{key}: {saved}");
    }
}

// ---------------------------------------------------------------------------
// The Hue stream after a refused apply
// ---------------------------------------------------------------------------

/// "releases a stream this apply opened when the mode never ran"
#[test]
fn a_stream_this_start_opened_is_released_when_the_mode_never_ran() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    assert!(
        order(&rig, "hue:start", "hue:stop:system"),
        "{:?}",
        events(&rig)
    );
    assert!(result.snapshot.active_targets.is_empty());
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
}

/// "keeps the stream a still-running mode is using when a gate refuses" — the
/// device gate no longer refuses the whole choice: it runs on the Hue that is
/// there, on the stream it already had.
#[test]
fn a_choice_the_strip_cannot_take_keeps_the_stream_the_running_mode_uses() {
    let rig = Rig::new(RigSetup {
        state: strip_saved(),
        ..RigSetup::default()
    });
    running(&rig, solid(1), &[Hue]);
    rig.set_serial_connected(false);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert!(
        !events(&rig).iter().any(|e| e.starts_with("hue:stop")),
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
}

/// "releases the previous mode's stream once the backend has torn that mode down"
#[test]
fn the_previous_modes_stream_is_released_once_that_mode_is_torn_down() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Hue]);
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(Some(ambilight(1.0)), None));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(result.outcome.mode_ended);
}

/// "leaves a stream it never held alone"
#[test]
fn a_stream_the_test_lease_opened_is_left_alone() {
    let rig = Rig::new(RigSetup::default());
    let leased = apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    assert_eq!(leased.status.code, "OUTPUTS_APPLIED");
    rig.log.clear();
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert!(
        !events(&rig).iter().any(|e| e.starts_with("hue:")),
        "{:?}",
        events(&rig)
    );
    assert!(rig.hue.streaming());
}

/// "keeps hue listed and raises the stop notice when the release fails"
#[test]
fn a_release_that_does_not_confirm_keeps_hue_listed() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
}

/// "does not stop anything when the apply is accepted"
#[test]
fn an_accepted_hue_start_stops_nothing_and_the_worker_drives_hue() {
    let rig = Rig::new(RigSetup::default());

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert!(
        rig.hue.received_frame(Duration::from_secs(2)),
        "no frame reached Hue"
    );
}

// ---------------------------------------------------------------------------
// Hue left out of a [usb, hue] start
// ---------------------------------------------------------------------------

/// "re-dispatches once on USB alone and runs the mode" — Rust knows the start
/// failed, so the doomed [usb, hue] apply is never sent.
#[test]
fn a_gated_hue_start_runs_the_mode_on_usb_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(mode_events(&rig), vec!["mode:ambilight:usb"]);
    assert_eq!(result.snapshot.mode.targets, Some(vec!["usb".to_string()]));
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert_eq!(
        result.outcome.hue_left_out,
        Some(HueLeftOutReason::Unreachable)
    );
    assert_eq!(
        result.snapshot.hue_held_out_reason,
        Some(HueLeftOutReason::Unreachable)
    );
    assert!(
        !has(&rig, "hue:stop:system"),
        "an idle, gated start has nothing to cancel"
    );
}

/// "never persists the reduced target set"
#[test]
fn a_left_out_hue_is_never_saved_away() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lastOutputTargets": ["usb", "hue"] }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    apply(&rig, user(Some(ambilight(1.0)), None));

    assert!(!rig
        .written_keys()
        .contains(&"lastOutputTargets".to_string()));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// "cancels a start that left Hue retrying before running on USB"
#[test]
fn a_start_left_retrying_is_cancelled_before_the_mode_runs() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert!(
        order(&rig, "hue:stop:system", "mode:ambilight:usb"),
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        result.outcome.hue_left_out,
        Some(HueLeftOutReason::Unreachable)
    );
}

/// "keeps hue listed and raises the stop notice when the cancel does not confirm"
#[test]
fn a_cancel_that_does_not_confirm_keeps_hue_listed() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
}

/// "names a re-pair for an auth-invalid start"
#[test]
fn an_auth_refusal_is_named_as_a_re_pair() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["AUTH_INVALID_CREDENTIALS"]);

    let result = apply(&rig, user(Some(solid(1)), Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Solid);
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::Auth));
    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
}

/// "says Hue is not set up when there is no start config"
#[test]
fn no_bridge_on_record_is_named_as_not_set_up() {
    let rig = Rig::new(RigSetup {
        hue_paired: false,
        ..RigSetup::default()
    });

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert!(!has(&rig, "hue:start"));
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::Config));
}

/// "raises no notice and keeps the selection when the USB retry is refused too"
#[test]
fn a_usb_run_that_fails_too_raises_no_left_out_and_keeps_the_selection() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    assert_eq!(result.outcome.hue_left_out, None);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(
        result.status.details.as_deref(),
        Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED")
    );
}

/// "does not retry a Hue-only start the gate refuses"
#[test]
fn a_hue_only_start_the_gate_refuses_is_not_retried() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(result.outcome.hue_left_out, None);
}

// ---------------------------------------------------------------------------
// Hue added to a running USB mode
// ---------------------------------------------------------------------------

fn running_on_usb() -> Rig {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    rig
}

/// "keeps Hue out of the active set when the gate refuses the re-apply"
#[test]
fn adding_hue_the_gate_refuses_keeps_it_out_and_gives_the_stream_back() {
    let rig = running_on_usb();
    // Up by its own account, but no stream reached the slot before the apply.
    rig.hue.script_starts(&["HUE_STREAM_STARTING"]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert_eq!(
        result.outcome.hue_left_out,
        Some(HueLeftOutReason::Unreachable)
    );
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
    assert!(
        !has(&rig, "mode:off:"),
        "USB is neither stopped nor restarted"
    );
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// "cancels a start that left Hue retrying and does not re-apply"
#[test]
fn adding_hue_left_retrying_cancels_it_without_a_re_apply() {
    let rig = running_on_usb();
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert!(has(&rig, "hue:stop:system"));
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        result.outcome.hue_left_out,
        Some(HueLeftOutReason::Unreachable)
    );
}

/// "keeps hue listed and raises the stop notice when the cancel does not confirm"
#[test]
fn adding_hue_whose_cancel_does_not_confirm_keeps_it_listed() {
    let rig = running_on_usb();
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
}

/// "names a re-pair for an auth-invalid start"
#[test]
fn adding_hue_with_a_refused_key_names_a_re_pair() {
    let rig = running_on_usb();
    rig.hue.script_starts(&["AUTH_INVALID_CREDENTIALS"]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::Auth));
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
}

/// "says Hue is not set up when there is no start config"
#[test]
fn adding_hue_with_no_bridge_says_not_set_up() {
    let rig = Rig::new(RigSetup {
        hue_paired: false,
        ..RigSetup::default()
    });
    running(&rig, ambilight(1.0), &[Usb]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert!(!has(&rig, "hue:start"));
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::Config));
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
}

/// "shows Off, not USB, when the re-apply tore the running mode down"
#[test]
fn adding_hue_whose_re_apply_tears_the_mode_down_shows_off() {
    let rig = running_on_usb();
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    assert!(result.snapshot.active_targets.is_empty());
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(result.outcome.hue_left_out, None);
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
}

/// "adds Hue when the backend runs it"
#[test]
fn adding_hue_the_backend_runs_joins_the_mode() {
    let rig = running_on_usb();

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(mode_events(&rig), vec!["mode:ambilight:usb,hue"]);
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
}

// ---------------------------------------------------------------------------
// Hue restarted from its page (Start again, Reconnect)
// ---------------------------------------------------------------------------

fn running_on_both() -> Rig {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    rig
}

fn hue_events(rig: &Rig) -> Vec<String> {
    events(rig)
        .into_iter()
        .filter(|e| e.starts_with("hue:"))
        .collect()
}

/// It used to open a stream no mode fed.
#[test]
fn a_hue_restart_while_off_opens_nothing() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lastOutputTargets": ["usb"] }),
        ..RigSetup::default()
    });
    let unasked = restart_hue(&rig);
    running(&rig, ambilight(1.0), &[Usb]);
    apply(&rig, user(Some(off()), None));
    rig.log.clear();
    let written = rig.written_keys().len();

    let refused = restart_hue(&rig);

    for result in [&unasked, &refused] {
        assert_eq!(result.status.code, "OUTPUTS_NOTHING_RUNNING");
    }
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.written_keys().len(), written);
    assert_eq!(rig.state().snapshot.read().selected_targets, vec![Usb]);
}

/// The refusal takes no ticket, so a choice under way still runs.
#[test]
fn a_hue_restart_refused_while_off_supersedes_nothing() {
    // Let in, it would wait behind the Off this test holds.
    let _watchdog = Watchdog::arm(
        "a_hue_restart_refused_while_off_supersedes_nothing",
        Duration::from_secs(20),
    );
    let rig = running_on_both();
    let gate = rig.hue.hold_stops();
    let stop = spawn_apply(&rig, user(Some(off()), None));
    wait_until("the Off reached Hue", || rig.hue.stops_entered() == 1);

    let restart = restart_hue(&rig);
    gate.add_permits(1);

    assert_eq!(restart.status.code, "OUTPUTS_NOTHING_RUNNING");
    assert_eq!(
        block_on(stop).unwrap().unwrap().status.code,
        "OUTPUTS_APPLIED"
    );
}

/// The mode the restart was admitted beside ended before its turn.
#[test]
fn a_hue_restart_behind_a_start_that_failed_opens_nothing() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    let state = rig.state();
    let held = state.runtime.lock().unwrap();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));
    wait_until("the start has its turn", || {
        state.snapshot.read().phase == LightingPhase::Applying
    });
    let restart = spawn_restart_hue(&rig);
    wait_until("the restart was admitted", || {
        state.outputs.intent().targets.contains(&Hue)
    });
    drop(held);

    let start = block_on(start).unwrap().unwrap();
    let restart = block_on(restart).unwrap().unwrap();

    assert_eq!(start.status.code, "OUTPUTS_START_FAILED");
    assert_eq!(restart.status.code, "OUTPUTS_NOTHING_RUNNING");
    assert_eq!(restart.snapshot.phase, LightingPhase::Idle);
    assert!(hue_events(&rig).is_empty(), "{:?}", events(&rig));
}

#[test]
fn a_hue_restart_adds_hue_to_the_running_mode() {
    let rig = running_on_usb();

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(
        events(&rig),
        vec!["hue:restart", "mode:ambilight:usb,hue"],
        "the stream is up before the worker that drives it"
    );
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
    assert!(rig.hue.received_frame(Duration::from_secs(2)));

    // The transaction owns that stream, so taking Hue out again stops it.
    apply(&rig, user(None, Some(&[Usb])));
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
}

#[test]
fn a_hue_restart_cycles_the_stream_and_leaves_the_strip_alone() {
    let rig = running_on_both();

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["hue:restart"]);
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert!(
        rig.hue.received_frame(Duration::from_secs(2)),
        "the worker follows the new stream"
    );
    assert!(!rig.written_keys()[2..].contains(&"lastOutputTargets".to_string()));
}

/// Reconnect while the runtime retries: a plain start answers "already active".
#[test]
fn a_hue_restart_answers_a_stream_that_is_reconnecting() {
    let rig = running_on_both();
    rig.hue.stream_drops();

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["hue:restart"]);
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
}

#[test]
fn an_off_behind_a_hue_restart_leaves_no_stream() {
    let rig = running_on_both();
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart_hue(&rig);
    let entered = rig.hue.starts_entered();
    wait_until("the restart reached Hue", || {
        rig.hue.starts_entered() > entered || has(&rig, "hue:restart")
    });
    let stop = spawn_apply(&rig, user(Some(off()), None));
    wait_until("the Off was recorded", || {
        rig.state().outputs.intent().kind == LightingModeKind::Off
    });
    gate.add_permits(1);

    let restart = block_on(restart).unwrap().unwrap();
    let stop = block_on(stop).unwrap().unwrap();

    assert_eq!(restart.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(stop.status.code, "OUTPUTS_APPLIED");
    assert!(!rig.hue.streaming());
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::TurnOff]);
}

#[test]
fn a_quit_during_a_hue_restart_starts_nothing() {
    let rig = running_on_usb();
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart_hue(&rig);
    wait_until("the restart reached Hue", || has(&rig, "hue:restart"));

    rig.state().mark_closing();
    gate.add_permits(1);
    let result = block_on(restart).unwrap().unwrap();

    assert_eq!(result.status.code, "OUTPUTS_SHUTTING_DOWN");
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
}

#[test]
fn a_hue_restart_runs_and_saves_the_choice_it_overtook() {
    let rig = running_on_both();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let choice = spawn_apply(&rig, user(Some(solid(9)), None));
    wait_until("the choice was recorded", || {
        state.outputs.intent().kind == LightingModeKind::Solid
    });
    let restart = spawn_restart_hue(&rig);
    rig.wait_in_the_queue(2);
    drop(turn);

    let choice = block_on(choice).unwrap().unwrap();
    let restart = block_on(restart).unwrap().unwrap();

    assert_eq!(choice.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(restart.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["hue:restart", "mode:solid:usb,hue"]);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("solid"));
}

#[test]
fn a_refused_hue_restart_names_the_reason_and_keeps_usb() {
    let rig = running_on_both();
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER",
    );

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::InUse));
    assert_eq!(result.outcome.hue_not_started, None);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        result.snapshot.hue_held_out_reason,
        Some(HueLeftOutReason::InUse)
    );
    assert_eq!(
        hue_stops(&rig),
        vec![HueLightsAfterStop::Restore],
        "the lights the old stream held go back"
    );
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// Ending it would leave Off, where the button that retries is disabled.
#[test]
fn a_refused_hue_restart_on_hue_alone_keeps_the_mode() {
    let rig = running_on_hue();
    rig.hue.script_starts(&["AUTH_INVALID_CREDENTIALS"]);

    let refused = restart_hue(&rig);

    assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
    assert_eq!(
        refused.outcome.hue_not_started,
        Some(HueLeftOutReason::Auth)
    );
    assert!(!refused.outcome.mode_ended);
    assert_eq!(refused.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert!(rig.worker_running());

    let again = restart_hue(&rig);
    assert_eq!(again.status.code, "OUTPUTS_APPLIED");
    assert_eq!(again.snapshot.active_targets, vec![Hue]);
    assert_eq!(events(&rig), vec!["hue:restart", "hue:restart"]);
}

/// The session's selection lacks the strip the cable took; the saved one
/// must not.
#[test]
fn a_hue_restart_saves_hue_without_losing_usb() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(9), &[Usb, Hue]);
    // Hue joined for this session only, as a launch rejoin does.
    rig.seed(json!({ "lastOutputTargets": ["usb"] }));
    unplug(&rig);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// A strip still selected but not there is not what the press was about.
#[test]
fn a_hue_restart_raises_no_missing_strip() {
    let rig = running_on_both();
    rig.set_serial_connected(false);

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(result.outcome.dropped_targets.is_empty());
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
}

#[test]
fn a_hue_restart_opens_the_saved_area() {
    let rig = running_on_both();
    rig.seed(json!({ "lastHueAreaId": "area-2" }));

    restart_hue(&rig);

    assert_eq!(hue_events(&rig), vec!["hue:restart"]);
    assert_eq!(rig.hue.live_area().as_deref(), Some("area-2"));
}

// ---------------------------------------------------------------------------
// USB added to a running Hue mode
// ---------------------------------------------------------------------------

fn running_on_hue() -> Rig {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Hue]);
    rig
}

// A strip unplugged and plugged back in leaves a dead cached session: the next start's first write
// fails. That used to end the whole mode, Hue with it (live, 27 Sep).

#[test]
fn a_solid_start_whose_first_write_fails_once_reopens_and_runs_everywhere() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(1);

    let result = apply(&rig, user(Some(solid(1)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{:?}", events(&rig));
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert!(has(&rig, "usb:write-failed"));
}

#[test]
fn a_solid_start_whose_usb_keeps_failing_runs_on_hue_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(2);

    let result = apply(&rig, user(Some(solid(1)), Some(&[Usb, Hue])));

    assert_eq!(
        result.snapshot.mode.kind,
        LightingModeKind::Solid,
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
}

#[test]
fn an_ambilight_start_whose_usb_write_fails_runs_on_hue_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(1);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(
        result.snapshot.mode.kind,
        LightingModeKind::Ambilight,
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
}

#[test]
fn an_effect_start_whose_usb_write_fails_runs_on_hue_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(1);
    let effect = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::config::DEFAULT_EFFECT),
        ..LightingModeConfig::default()
    };

    let result = apply(&rig, user(Some(effect), Some(&[Usb, Hue])));

    assert_eq!(
        result.snapshot.mode.kind,
        LightingModeKind::Effect,
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
}

/// An effect is placed in the room the way the screen is: Hue lights sample
/// the drawn frame where the room map puts them.
#[test]
fn an_effect_carries_the_room_map_to_hue() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "roomMap": {
                "dimensions": { "widthMeters": 4, "depthMeters": 5, "heightMeters": 2.5 },
                "tvAnchor": { "x": 1, "y": 0, "width": 1.2, "height": 0.1 },
                "hueChannels": [{
                    "channelIndex": 0, "channelId": 4, "entertainmentAreaId": "area-1",
                    "x": 0.5, "y": 1, "z": 0.3
                }],
                "zones": []
            }
        }),
        ..RigSetup::default()
    });
    let effect = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::config::DEFAULT_EFFECT),
        ..LightingModeConfig::default()
    };

    apply(&rig, user(Some(effect), Some(&[Usb, Hue])));

    let running = rig.running();
    assert_eq!(running.kind, LightingModeKind::Effect, "{:?}", events(&rig));
    let placements = running
        .room_geometry
        .expect("the room map reached the effect")
        .hue_placements()
        .to_vec();
    assert_eq!(placements.len(), 1);
    assert_eq!(placements[0].channel_id, 4);
}

/// A light dragged in a room with no TV: the saved placements reach the running worker, which is not restarted for them.
#[test]
fn a_room_without_a_tv_moves_the_running_modes_lights() {
    let room = |x: f32| {
        json!({ "roomMap": {
            "dimensions": { "widthMeters": 4, "depthMeters": 5, "heightMeters": 2.5 },
            "hueChannels": [{
                "channelIndex": 0, "channelId": 4, "entertainmentAreaId": "area-1",
                "x": x, "y": 1, "z": 0.3
            }],
            "zones": []
        } })
    };
    let effect = LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::config::DEFAULT_EFFECT),
        ..LightingModeConfig::default()
    };
    for mode in [ambilight(1.0), effect] {
        let rig = Rig::new(RigSetup {
            state: room(0.5),
            ..RigSetup::default()
        });
        apply(&rig, user(Some(mode), Some(&[Hue])));
        let cell = || {
            let state = rig.state();
            let owner = state.runtime.lock().unwrap();
            Arc::clone(owner.room_geometry_live.as_ref().expect("a worker runs"))
        };
        let before = cell();
        let placed_at = |cell: &super::live::RoomGeometryLive| {
            cell.snapshot().1.expect("placed").hue_placements()[0].position_x
        };
        assert_eq!(placed_at(&before), 0.5);

        rig.seed(room(-0.25));
        block_on(refresh_running_with(&rig.handle()))
            .unwrap()
            .expect("a mode runs");

        assert!(Arc::ptr_eq(&before, &cell()), "the worker was restarted");
        assert_eq!(placed_at(&before), -0.25);
    }
}

#[test]
fn a_usb_only_start_whose_write_keeps_failing_still_fails() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(2);

    let result = apply(&rig, user(Some(solid(1)), Some(&[Usb])));

    assert_ne!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(result.outcome.dropped_targets.is_empty());
}

/// "keeps USB out of the active set when the device gate refuses the re-apply"
#[test]
fn adding_usb_the_device_gate_refuses_leaves_hue_running_untouched() {
    let rig = running_on_hue();
    rig.set_serial_connected(false);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
    assert_eq!(
        result.outcome.apply_status.map(|s| s.code).as_deref(),
        Some("DEVICE_NOT_CONNECTED")
    );
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
    assert!(!events(&rig)
        .iter()
        .any(|e| e.starts_with("hue:stop") || e == "mode:off:"));
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

/// "drops USB from the selection when the dispatch throws" — a throw is a
/// broken runtime here, not a device verdict: Hue keeps running, and the
/// refusal carries the reason.
#[test]
fn adding_usb_when_the_apply_errors_keeps_hue_running() {
    let rig = running_on_hue();
    rig.app.state::<LocalOutputRegistry>().poison_for_tests();

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert!(result
        .status
        .details
        .as_deref()
        .is_some_and(|d| d.starts_with("LIGHTING_CONNECTION_STATE_LOCK_FAILED")));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
}

/// The strip's failed start tears the mode down before the retry without it:
/// a retry that breaks leaves nothing running, not the mode from before.
#[test]
fn a_retry_that_breaks_after_the_teardown_reports_the_mode_ended() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Hue]);
    rig.fail_usb_writes(2);
    let app = rig.handle();
    rig.app
        .listen(LIGHTING_RUNTIME_CHANGED_EVENT, move |event| {
            let snapshot: serde_json::Value = serde_json::from_str(event.payload()).unwrap();
            if snapshot["mode"]["kind"] == json!("off") {
                app.state::<LocalOutputRegistry>().poison_for_tests();
            }
        });

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert!(result
        .status
        .details
        .as_deref()
        .is_some_and(|d| d.starts_with("LIGHTING_CONNECTION_STATE_LOCK_FAILED")));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(result.outcome.mode_ended);
    assert!(result.snapshot.active_targets.is_empty());
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
}

/// "shows Off and releases Hue when the re-apply tore the running mode down"
#[test]
fn adding_usb_whose_re_apply_tears_the_mode_down_releases_hue() {
    let rig = running_on_hue();
    rig.fail_capture(Some("LED_OUTPUT_PORT_OPEN_FAILED"));

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    assert_eq!(
        result.status.details.as_deref(),
        Some("LED_OUTPUT_PORT_OPEN_FAILED")
    );
    assert!(result.snapshot.active_targets.is_empty());
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(has(&rig, "hue:stop:system"), "{:?}", events(&rig));
    assert!(result.outcome.stop_failed.is_empty());
}

/// "keeps hue listed when the release after a teardown does not confirm"
#[test]
fn a_teardown_release_that_does_not_confirm_keeps_hue_listed() {
    let rig = running_on_hue();
    rig.fail_capture(Some("LED_OUTPUT_PORT_OPEN_FAILED"));
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
}

/// "adds USB when the backend runs it"
#[test]
fn adding_usb_the_backend_runs_joins_the_mode() {
    let rig = running_on_hue();

    let result = apply(&rig, user(None, Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(mode_events(&rig), vec!["mode:ambilight:usb,hue"]);
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
    assert!(!events(&rig).iter().any(|e| e.starts_with("hue:stop")));
}

// ---------------------------------------------------------------------------
// Releasing Hue from outside the mode controls
// ---------------------------------------------------------------------------

#[test]
fn releasing_hue_with_the_mode_off_is_a_plain_stop() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.stream_up();

    let result = release(&rig, HueRuntimeTriggerSource::DeviceSurface);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["hue:stop:device_surface"]);
}

#[test]
fn releasing_hue_from_usb_and_hue_re_applies_on_usb_first() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    let written_before = rig.written_keys().len();

    let result = release(&rig, HueRuntimeTriggerSource::DeviceSurface);

    assert!(
        order(&rig, "mode:ambilight:usb", "hue:stop:device_surface"),
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(rig.written_keys().len(), written_before);
}

/// An area that is deleted leaves Hue switched on, and a bridge that is forgotten leaves no Hue.
#[test]
fn releasing_the_only_target_ends_the_mode_and_keeps_a_hue_that_is_still_on() {
    for (forgotten, selected) in [(false, vec![Hue]), (true, vec![])] {
        let rig = Rig::new(RigSetup::default());
        running(&rig, ambilight(1.0), &[Hue]);

        let result = if forgotten {
            release(&rig, HueRuntimeTriggerSource::DeviceSurface)
        } else {
            block_on(release_hue_of_its_area(&rig.handle())).expect("release resolves")
        };

        assert!(
            order(&rig, "mode:off:", "hue:stop:device_surface"),
            "{:?}",
            events(&rig)
        );
        assert!(result.outcome.mode_ended);
        assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
        assert_eq!(result.snapshot.selected_targets, selected);
        assert!(result.snapshot.missing_targets.is_empty());
    }
}

// ---------------------------------------------------------------------------
// The test lease
// ---------------------------------------------------------------------------

#[test]
fn the_lease_gives_back_only_what_it_opened() {
    let rig = Rig::new(RigSetup::default());
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));
    assert_eq!(events(&rig), vec!["hue:start", "hue:stop:mode_control"]);

    // Already streaming: someone else's, so neither opened nor stopped.
    rig.log.clear();
    rig.hue.stream_up();
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
}

#[test]
fn a_lease_stop_that_does_not_confirm_keeps_hue_listed() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));

    let result = apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.stop_failed, vec![Hue]);
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(
        rig.published().last().unwrap()["activeTargets"],
        json!(["hue"])
    );
}

#[test]
fn a_confirmed_lease_stop_clears_an_earlier_unconfirmed_one() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    rig.hue.script_stops(&["HUE_STOP_TIMEOUT_PARTIAL"]);
    let removed = apply(&rig, user(None, Some(&[Usb])));
    assert_eq!(removed.snapshot.active_targets, vec![Usb, Hue]);

    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    let released = apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));

    assert_eq!(released.status.code, "OUTPUTS_APPLIED");
    assert_eq!(released.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        rig.published().last().unwrap()["activeTargets"],
        json!(["usb"])
    );
}

#[test]
fn a_mode_started_during_a_lease_adopts_its_stream() {
    let rig = Rig::new(RigSetup::default());
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    running(&rig, ambilight(1.0), &[Hue]);

    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));

    assert!(!has(&rig, "hue:stop:mode_control"), "{:?}", events(&rig));
    assert!(rig.hue.streaming());
}

/// A picture of the preview borrows the stream as a test does.
fn picture(rig: &Rig, press: u64) -> PictureHue {
    let app = rig.handle();
    block_on(borrow_hue_for_picture(
        &app,
        press,
        latest_choice(&app),
        || true,
    ))
}

fn picture_over(rig: &Rig, press: u64) {
    block_on(return_hue_from_pictures(&rig.handle(), press));
}

#[test]
fn a_picture_gives_back_only_what_it_opened() {
    let rig = Rig::new(RigSetup::default());
    assert_eq!(picture(&rig, 1), PictureHue::Up);
    picture_over(&rig, 2);
    assert_eq!(events(&rig), vec!["hue:start", "hue:stop:mode_control"]);

    rig.log.clear();
    rig.hue.stream_up();
    assert_eq!(picture(&rig, 3), PictureHue::Up);
    picture_over(&rig, 4);
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
}

/// Every one of these ends late: the next one is already lighting Hue with the same stream.
#[test]
fn the_stream_stays_up_for_the_one_that_came_after() {
    let rig = Rig::new(RigSetup::default());
    // From picture to picture.
    picture(&rig, 1);
    picture(&rig, 3);
    picture_over(&rig, 2);
    assert!(rig.hue.streaming(), "the second picture");
    // A test over a picture, whose window asks for Hue before the test ends the picture.
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    picture_over(&rig, 4);
    assert!(rig.hue.streaming(), "the test");
    // A picture over a test, whose window hands Hue back once it hears.
    picture(&rig, 5);
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));
    assert!(rig.hue.streaming(), "the third picture");

    picture_over(&rig, 6);
    assert_eq!(events(&rig), vec!["hue:start", "hue:stop:mode_control"]);
}

#[test]
fn a_mode_chosen_during_a_picture_keeps_or_loses_its_stream_as_it_needs() {
    for (targets, stays) in [(&[Hue][..], true), (&[Usb][..], false)] {
        let rig = Rig::new(RigSetup::default());
        picture(&rig, 1);
        running(&rig, ambilight(1.0), targets);
        assert!(
            rig.hue.streaming(),
            "a borrowed stream is its borrower's to stop"
        );
        picture_over(&rig, 2);
        assert_eq!(rig.hue.streaming(), stays, "{targets:?}");
    }
}

#[test]
fn a_picture_that_is_over_or_overtaken_opens_nothing() {
    let rig = Rig::new(RigSetup::default());
    let app = rig.handle();
    let before = latest_choice(&app);
    let over = block_on(borrow_hue_for_picture(&app, 1, before, || false));
    assert_eq!(over, PictureHue::Overtaken);
    running(&rig, solid(1), &[Usb]);
    let late = block_on(borrow_hue_for_picture(&app, 2, before, || true));
    assert_eq!(late, PictureHue::Overtaken);
    assert!(!has(&rig, "hue:start"), "{:?}", events(&rig));
}

/// Pressed while the bridge is still answering: the choice does not wait for the picture.
#[test]
fn a_choice_cuts_a_pictures_hue_start_short() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let app = rig.handle();
    let choice = latest_choice(&app);
    let borrowing = tauri::async_runtime::spawn(async move {
        borrow_hue_for_picture(&app, 1, choice, || true).await
    });
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);
    let chosen = spawn_apply(&rig, user(Some(solid(1)), Some(&[Usb])));
    wait_until("Hue is still wanted", || rig.hue.start_unwanted());
    gate.add_permits(1);

    assert_eq!(block_on(borrowing).unwrap(), PictureHue::Overtaken);
    assert_eq!(
        block_on(chosen).unwrap().unwrap().status.code,
        "OUTPUTS_APPLIED"
    );
    picture_over(&rig, 1);
    wait_until("the stream went back", || !rig.hue.streaming());
}

#[test]
fn a_picture_goes_on_without_a_bridge_that_does_not_answer() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["AUTH_INVALID_CREDENTIALS"]);
    assert_eq!(picture(&rig, 1), PictureHue::Without);
    picture_over(&rig, 2);
    assert!(!has(&rig, "hue:stop:mode_control"), "{:?}", events(&rig));
}

#[test]
fn a_lease_never_supersedes_a_mode_change() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);
    let lease = spawn_apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    gate.add_permits(2);

    assert_eq!(
        block_on(start).unwrap().unwrap().status.code,
        "OUTPUTS_APPLIED"
    );
    block_on(lease).unwrap().unwrap();
}

// ---------------------------------------------------------------------------
// Tickets: the newest request wins
// ---------------------------------------------------------------------------

#[test]
fn a_queued_off_supersedes_a_start_in_flight() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);
    let stop = spawn_apply(&rig, user(Some(off()), None));
    // The Off is queued behind the start's turn; the start has not resumed.
    rig.wait_in_the_queue(1);
    gate.add_permits(1);

    let start = block_on(start).unwrap().unwrap();
    let stop = block_on(stop).unwrap().unwrap();

    assert_eq!(start.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(stop.status.code, "OUTPUTS_APPLIED");
    assert!(stop.request_id > start.request_id);
    assert!(
        mode_events(&rig)
            .iter()
            .all(|e| !e.starts_with("mode:ambilight")),
        "{:?}",
        events(&rig)
    );
    assert!(
        has(&rig, "hue:stop:mode_control"),
        "the stream the start opened is given back"
    );
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

#[test]
fn an_unplug_behind_a_queued_start_still_drops_usb() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let first = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);
    let second = spawn_apply(&rig, user(Some(solid(9)), None));
    rig.wait_in_the_queue(1);
    rig.set_serial_connected(false);
    let handle = rig.handle();
    let unplug = spawn(async move { drop_local_output(&handle, Gone::Unplugged).await });
    rig.wait_in_the_queue(2);
    gate.add_permits(1);

    let first = block_on(first).unwrap().unwrap();
    let second = block_on(second).unwrap().unwrap();
    let unplug = block_on(unplug)
        .unwrap()
        .unwrap()
        .expect("the mode follows");

    assert_eq!(first.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(second.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(unplug.status.code, "OUTPUTS_APPLIED");
    assert_eq!(mode_events(&rig), vec!["mode:solid:hue"]);
    assert!(
        rig.log.packets().is_empty(),
        "the strip was written after it went away"
    );
    assert_eq!(unplug.snapshot.active_targets, vec![Hue]);
    // The choice the unplug overtook still ran, so it is saved — with the
    // targets the user chose, not the ones the cable left.
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["kind"], json!("solid"));
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

// ---------------------------------------------------------------------------
// Retunes
// ---------------------------------------------------------------------------

fn ambilight_tuning(brightness: f32) -> LightingTuning {
    LightingTuning {
        effect: None,
        solid: None,
        ambilight: Some(AmbilightPayload {
            brightness,
            ..AmbilightPayload::default()
        }),
        ..LightingTuning::default()
    }
}

fn solid_tuning(r: u8) -> LightingTuning {
    LightingTuning {
        effect: None,
        solid: Some(SolidColorPayload {
            r,
            g: 0,
            b: 0,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ambilight: None,
        ..LightingTuning::default()
    }
}

/// A Solid retune sends its colour straight to the outputs and leaves the
/// running mode's copy alone, so the twin must be handed the new colour or it
/// keeps drawing the old one.
#[test]
fn a_solid_retune_reaches_the_twin() {
    use crate::commands::preview::feed::twin_colour;
    use crate::commands::preview::PreviewSessionState;
    use tauri::ipc::{Channel, InvokeResponseBody};

    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    let frames: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
    let sink = Arc::clone(&frames);
    let session = rig.app.state::<PreviewSessionState>();
    session.open_for_test("display-1", "led-twin-overlay-1", "led-control-popup-1");
    session.subscribe_for_test(
        "led-twin-overlay-1",
        Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                sink.lock().unwrap().push(bytes);
            }
            Ok(())
        }),
    );

    assert_eq!(retune(&rig, solid_tuning(200)), "RETUNE_APPLIED");

    let expected =
        twin_colour(crate::commands::led_output::EncoderPlan::default().correct([200, 0, 0]));
    let first_led = |what: &str| {
        let frames = frames.lock().unwrap();
        let last = frames.last().unwrap_or_else(|| panic!("{what}"));
        [last[16], last[17], last[18]]
    };
    assert_eq!(first_led("the retune sent the twin a frame"), expected);

    // Any later refresh (the twin reopened, shown again) draws it too.
    frames.lock().unwrap().clear();
    crate::commands::preview::feed::refresh(&rig.handle());
    assert_eq!(first_led("the refresh sent the twin a frame"), expected);
}

/// The strip is there and laid out, and the mode does not light it: its LEDs are dark.
#[test]
fn a_strip_the_mode_leaves_out_is_dark_in_the_twin() {
    use crate::commands::preview::PreviewSessionState;
    use tauri::ipc::{Channel, InvokeResponseBody};

    let rig = Rig::new(RigSetup::default());
    rig.hue.stream_up();
    let stream = dummy_active_stream_context();
    let store = rig.app.state::<HueRuntimeStateStore>();
    store.output_live().publish(Some(HueActiveOutputContext {
        channels: stream.channels.clone(),
        color_sender: stream.color_sender.clone(),
    }));
    let last: Arc<Mutex<Vec<u8>>> = Arc::default();
    let sink = Arc::clone(&last);
    let session = rig.app.state::<PreviewSessionState>();
    session.open_for_test("display-1", "led-twin-overlay-1", "led-control-popup-1");
    session.subscribe_for_test(
        "led-twin-overlay-1",
        Channel::new(move |body| {
            if let InvokeResponseBody::Raw(bytes) = body {
                *sink.lock().unwrap() = bytes;
            }
            Ok(())
        }),
    );
    let colours = || {
        let frame = last.lock().unwrap().clone();
        let count = |at: usize| u32::from_le_bytes(frame[at..at + 4].try_into().unwrap()) as usize;
        let (leds, lamps) = (count(8), count(12));
        assert!(leds > 1 && lamps > 0, "{leds} LEDs, {lamps} lamps");
        let (strip, hue) = frame[16..].split_at(leds * 3);
        let lit = |bytes: &[u8]| bytes.iter().any(|&byte| byte > 0);
        (lit(strip), lit(hue))
    };

    running(&rig, solid(200), &[Hue]);
    assert_eq!(colours(), (false, true));
    running(&rig, solid(200), &[Usb, Hue]);
    assert_eq!(colours(), (true, true));
}

#[test]
fn a_retune_never_waits_for_a_transition_or_the_runtime_lock() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    let state = rig.state();
    let _turn = state.hold_transition_for_tests();

    let (locked_tx, locked_rx) = mpsc::channel();
    let (release_tx, release_rx) = mpsc::channel::<()>();
    let holder = &state;
    std::thread::scope(|scope| {
        scope.spawn(move || {
            let _runtime = holder.runtime.lock().unwrap();
            locked_tx.send(()).unwrap();
            let _ = release_rx.recv();
        });
        locked_rx.recv().unwrap();

        let (done_tx, done_rx) = mpsc::channel();
        let handle = rig.handle();
        std::thread::spawn(move || {
            let code = block_on(retune_lighting(handle, ambilight_tuning(0.4)))
                .unwrap()
                .status
                .code;
            let _ = done_tx.send(code);
        });
        // Both locks are held until this has come, or never does.
        let answered = done_rx.recv_timeout(FAR_OFF / 2);
        release_tx.send(()).unwrap();

        let code = answered.expect("the retune waited on a lock it must never take");
        assert_eq!(code, "RETUNE_APPLIED");
    });
    assert_eq!(state.tuning.accepting_brightness(), Some(0.4));
}

#[test]
fn a_drag_during_a_start_lands() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);

    assert_eq!(retune(&rig, ambilight_tuning(0.25)), "RETUNE_DEFERRED");
    gate.add_permits(1);
    assert_eq!(
        block_on(start).unwrap().unwrap().status.code,
        "OUTPUTS_APPLIED"
    );

    assert_eq!(rig.state().tuning.accepting_brightness(), Some(0.25));
}

/// A brightness dragged while the kind it retunes is coming up is the shared
/// one once that start commits: the commit replays it, and the snapshot says it.
#[test]
fn a_brightness_dragged_during_a_start_is_the_shared_one_once_it_commits() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);

    assert_eq!(retune(&rig, ambilight_tuning(0.25)), "RETUNE_DEFERRED");
    gate.add_permits(1);
    let started = block_on(start).unwrap().unwrap();

    assert_eq!(started.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.state().tuning.accepting_brightness(), Some(0.25));
    assert!(
        near(started.snapshot.brightness, 0.25),
        "{}",
        started.snapshot.brightness
    );
    assert_eq!(rig.state().tuning.brightness(), Some(0.25));
}

/// A drag between the apply and the commit is replayed by the commit.
#[test]
fn a_drag_while_the_transaction_stops_hue_lands_on_the_new_worker() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    let gate = rig.hue.hold_stops();
    let removal = spawn_apply(&rig, user(None, Some(&[Usb])));
    wait_until("the removal reached the Hue stop", || {
        rig.hue.stops_entered() == 1
    });

    assert_eq!(retune(&rig, ambilight_tuning(0.3)), "RETUNE_DEFERRED");
    gate.add_permits(1);
    block_on(removal).unwrap().unwrap();

    assert_eq!(rig.state().tuning.accepting_brightness(), Some(0.3));
}

/// The strips are compared off the transaction's thread, after it has found the payload current. A
/// colour let go of right then was answered "applies when it lands" and counted as applied.
#[test]
fn a_drag_while_the_transaction_compares_the_strips_lands() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    let handle = rig.handle();
    let answer: Arc<Mutex<Option<String>>> = Arc::default();
    let told = Arc::clone(&answer);
    rig.app.manage(StripsCheckProbe(Box::new(move || {
        let sent = block_on(retune_lighting(handle.clone(), solid_tuning(200))).unwrap();
        told.lock().unwrap().replace(sent.status.code);
    })));

    let result = restart_hue(&rig);

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(answer.lock().unwrap().as_deref(), Some("RETUNE_DEFERRED"));
    assert!(
        mode_events(&rig).is_empty(),
        "the mode itself is not applied again"
    );
    assert_eq!(
        rig.log.packets().len(),
        1,
        "the strip gets the colour once the restart commits"
    );
}

#[test]
fn no_solid_packet_is_sent_after_off_begins() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    let stop = Arc::new(AtomicBool::new(false));
    let late_answers = Arc::new(Mutex::new(Vec::new()));
    let off_returned = Arc::new(AtomicBool::new(false));

    let hammer = {
        let handle = rig.handle();
        let stop = Arc::clone(&stop);
        let late_answers = Arc::clone(&late_answers);
        let off_returned = Arc::clone(&off_returned);
        std::thread::spawn(move || {
            let mut step = 0u8;
            while !stop.load(Ordering::SeqCst) {
                step = step.wrapping_add(1);
                let after_off = off_returned.load(Ordering::SeqCst);
                let code = block_on(retune_lighting(handle.clone(), solid_tuning(step)))
                    .unwrap()
                    .status
                    .code;
                if after_off {
                    late_answers.lock().unwrap().push(code);
                }
            }
        })
    };
    wait_until("no retune reached the strip", || {
        rig.log.packets().len() >= 5
    });
    apply(&rig, user(Some(off()), None));
    off_returned.store(true, Ordering::SeqCst);
    wait_until("no retune came after the Off", || {
        late_answers.lock().unwrap().len() >= 5
    });
    stop.store(true, Ordering::SeqCst);
    hammer.join().unwrap();

    let late = packets_after(&rig, "mode:off:");
    // The strip gets the one black frame Off sends, and no colour after it.
    assert_eq!(
        late,
        vec![black_frame()],
        "{} packets after Off",
        late.len()
    );
    let answers = late_answers.lock().unwrap();
    assert!(
        answers.iter().all(|code| code == "RETUNE_NOT_RUNNING"),
        "{answers:?}"
    );
}

#[test]
fn a_settled_retune_is_published_and_saved() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);

    assert_eq!(retune(&rig, solid_tuning(77)), "RETUNE_APPLIED");

    assert_eq!(
        rig.state().snapshot.read().mode.solid.map(|s| s.r),
        Some(77)
    );
    wait_until("the retune was never saved", || {
        rig.saved("lightingMode")
            .is_some_and(|mode| mode["solid"]["r"] == json!(77))
    });
    assert_eq!(rig.saved("lightingMode").unwrap().get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
}

#[test]
fn a_retune_of_the_wrong_kind_reaches_nothing() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    assert_eq!(retune(&rig, solid_tuning(3)), "RETUNE_NOT_RUNNING");
    assert_eq!(
        retune(&rig, LightingTuning::default()),
        "RETUNE_NOT_RUNNING"
    );
}

// ---------------------------------------------------------------------------
// Snapshot
// ---------------------------------------------------------------------------

#[test]
fn a_transaction_publishes_each_phase_with_increasing_revisions() {
    let rig = Rig::new(RigSetup::default());

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    let published = rig.published();
    let revisions: Vec<u64> = published
        .iter()
        .map(|s| s["revision"].as_u64().unwrap())
        .collect();
    assert!(revisions.windows(2).all(|w| w[0] < w[1]), "{revisions:?}");
    let phases: Vec<&str> = published
        .iter()
        .filter_map(|s| s["phase"].as_str())
        .collect();
    for phase in ["applying", "startingHue", "idle"] {
        assert!(
            phases.contains(&phase),
            "{phase} never published: {phases:?}"
        );
    }
    let last = published.last().unwrap();
    assert_eq!(last["phase"], json!("idle"));
    assert_eq!(last["requestId"], json!(result.request_id));
    assert_eq!(last["revision"].as_u64(), Some(result.snapshot.revision));
    assert_eq!(
        rig.state().snapshot.read().revision,
        result.snapshot.revision
    );
}

#[test]
fn the_old_mode_commands_publish_the_snapshot_too() {
    let rig = Rig::new(RigSetup::default());
    let handle = rig.handle();

    let result = set_lighting_mode_blocking(&handle, {
        let mut mode = solid(4);
        mode.targets = Some(vec!["usb".to_string()]);
        mode
    })
    .unwrap();
    assert_eq!(result.status.code, "SOLID_MODE_APPLIED");
    assert_eq!(
        rig.state().snapshot.read().mode.kind,
        LightingModeKind::Solid
    );

    stop_lighting_blocking(&handle).unwrap();
    assert_eq!(rig.state().snapshot.read().mode.kind, LightingModeKind::Off);
    assert!(rig.published().len() >= 2);
}

// ---------------------------------------------------------------------------
// Quit
// ---------------------------------------------------------------------------

#[test]
fn a_start_is_refused_under_the_runtime_lock_once_closing() {
    let rig = Rig::new(RigSetup::default());
    let handle = rig.handle();
    rig.state().mark_closing();

    let mut mode = solid(4);
    mode.targets = Some(vec!["usb".to_string()]);
    let refused = set_lighting_mode_blocking(&handle, mode).unwrap();

    assert_eq!(refused.status.code, "LIGHTING_MODE_SHUTTING_DOWN");
    assert_eq!(refused.mode.kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
    let stopped = stop_lighting_blocking(&handle).unwrap();
    assert_eq!(
        stopped.status.code, "LIGHTING_MODE_STOPPED",
        "Off still runs"
    );
}

/// A worker that came up behind its test would be counted by the ones after it.
#[test]
fn work_that_outlives_its_rig_lights_nothing() {
    let rig = Rig::new(RigSetup::default());
    let handle = rig.handle();
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);

    drop(rig);
    gate.add_permits(8);
    let _ = block_on(start);

    let _guard = worker_test_guard();
    let runs = {
        let state = handle.state::<super::LightingRuntimeState>();
        let owner = state.runtime.lock().unwrap();
        owner.worker.is_some()
    };
    let _ = stop_lighting_blocking(&handle);
    assert!(!runs, "a worker came up after the rig was gone");
}

#[test]
fn quit_completes_while_a_start_waits_on_hue_and_nothing_starts_after() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);

    let began = Instant::now();
    run_cleanup(
        app_cleanup_steps(rig.app.handle()),
        &CleanupBudget {
            lighting: FAR_OFF,
            hue_deadline: FAR_OFF,
            hue_grace: FAR_OFF,
            lights_deadline: FAR_OFF,
        },
    );
    assert!(began.elapsed() < FAR_OFF, "a step waited for the start");

    gate.add_permits(1);
    let result = block_on(start).unwrap().unwrap();

    assert_eq!(result.status.code, "OUTPUTS_SHUTTING_DOWN");
    rig.wait_for_rest();
    assert!(!rig.worker_running());
    assert_eq!(ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst), 0);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

#[test]
fn a_boot_restore_counts_a_wled_sink_as_the_usb_output() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 }, "targets": ["usb"] },
            "lastOutputTargets": ["usb"]
        }),
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);

    let result = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Solid);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert!(rig.written_keys().is_empty(), "a restore saves nothing");
}

#[test]
fn a_boot_restore_without_a_strip_runs_on_hue_and_keeps_the_selection() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 0.6 } },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });

    let result = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
    assert!(rig.written_keys().is_empty());
}

#[test]
fn launch_lights_off_starts_off_and_a_later_reload_keeps_what_the_user_turned_on() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 }, "targets": ["usb"] },
            "lastOutputTargets": ["usb"],
            "launchLights": "off"
        }),
        ..RigSetup::default()
    });

    let launch = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(launch.snapshot.mode.kind, LightingModeKind::Off);
    assert!(
        rig.written_keys().is_empty(),
        "the saved mode is kept for the next choice"
    );

    apply(&rig, request(LightingOrigin::Tray, Some(solid(9)), None));
    let reload = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(reload.snapshot.mode.kind, LightingModeKind::Solid);
}

fn paused_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
}

#[test]
fn a_boot_restore_waits_out_a_held_area_and_resumes_once() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": ["hue"]
        }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue.script_probes(&[
        HueAreaVerdict::Busy,
        HueAreaVerdict::Busy,
        HueAreaVerdict::Free,
    ]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        let restore = apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        assert_eq!(restore.status.code, "OUTPUTS_REFUSED");
        assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);

        eventually_by(Duration::from_millis(100), "the restore resumes", || {
            rig.running().kind == LightingModeKind::Ambilight
        })
        .await;
    });

    assert_eq!(rig.hue.probes_made(), 3);
    let waiting = rig
        .published()
        .iter()
        .any(|s| s["bootHueRetry"] == json!("waiting"));
    assert!(waiting, "the wait was never announced");
    assert_eq!(rig.state().snapshot.read().boot_hue_retry, None);
    assert_eq!(events(&rig).iter().filter(|e| *e == "hue:start").count(), 2);
}

#[test]
fn a_boot_restore_left_on_usb_adds_hue_back_once_the_area_frees() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue
        .script_probes(&[HueAreaVerdict::Busy, HueAreaVerdict::Free]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        let restore = apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        assert_eq!(restore.snapshot.active_targets, vec![Usb]);
        // The first probe decides the notice: by the gate code alone a held
        // area would read as an unreachable bridge.
        assert_ne!(
            restore.snapshot.hue_held_out_reason,
            Some(HueLeftOutReason::Unreachable)
        );

        eventually_by(Duration::from_millis(100), "Hue joins", || {
            let snapshot = rig.state().snapshot.read();
            snapshot.active_targets.contains(&Hue) && snapshot.phase == LightingPhase::Idle
        })
        .await;
    });

    let busy_seen = rig
        .published()
        .iter()
        .any(|s| s["hueHeldOutReason"] == json!("busy"));
    assert!(busy_seen);
    let snapshot = rig.state().snapshot.read();
    assert_eq!(snapshot.hue_held_out_reason, None);
    assert_eq!(snapshot.selected_targets, vec![Usb, Hue]);
    assert!(rig.written_keys().is_empty(), "the rejoin is session-only");
}

/// A paused clock auto-advances whenever the runtime has nothing but timers to
/// run — including while a transaction awaits `spawn_blocking` on Tauri's own
/// runtime — so an unheld wait can burn its whole window in virtual time before
/// the choice below arrives. The probe is held at the door instead: a held
/// probe is not a timer, so the wait is still pending when the choice lands.
#[test]
fn a_user_choice_cancels_the_boot_wait() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": ["hue"]
        }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy; 20]);
    let probe_gate = rig.hue.hold_probes();
    let handle = rig.handle();

    paused_runtime().block_on(async {
        apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        while rig.hue.probes_made() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        apply_outputs_with(&handle, user(Some(off()), None))
            .await
            .unwrap();
        // The held probe now answers busy; the wait must see the cancel.
        probe_gate.add_permits(20);
        tokio::time::sleep(BOOT_HUE_RETRY_WINDOW).await;
        assert_eq!(rig.hue.probes_made(), 1, "the wait kept polling");
    });
    assert_eq!(rig.state().snapshot.read().boot_hue_retry, None);
    assert!(
        !rig.published()
            .iter()
            .any(|s| s["bootHueRetry"] == json!("waiting")),
        "a cancelled wait still announced itself"
    );
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

/// The lag the paused clock produced on CI, forced: the wait gives up first,
/// and the user's choice still takes its notice down.
#[test]
fn a_user_choice_after_the_wait_gave_up_takes_its_notice_down() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": ["hue"]
        }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy; 20]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        tokio::time::sleep(BOOT_HUE_RETRY_WINDOW + BOOT_HUE_RETRY_POLL).await;
        eventually_by(Duration::from_millis(500), "the wait gives up", || {
            rig.state().snapshot.read().boot_hue_retry == Some(BootHueRetryState::GaveUp)
        })
        .await;

        apply_outputs_with(&handle, user(Some(off()), None))
            .await
            .unwrap();
    });
    assert_eq!(rig.state().snapshot.read().boot_hue_retry, None);
}

#[test]
fn a_boot_wait_that_times_out_says_so() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": ["hue"]
        }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy; 20]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        eventually_by(Duration::from_millis(500), "the wait gives up", || {
            rig.state().snapshot.read().boot_hue_retry == Some(BootHueRetryState::GaveUp)
        })
        .await;
    });
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

// ---------------------------------------------------------------------------
// The area wait itself, on a paused clock
// ---------------------------------------------------------------------------

fn scripted(verdicts: &[HueAreaVerdict]) -> Mutex<VecDeque<HueAreaVerdict>> {
    Mutex::new(verdicts.iter().copied().collect())
}

#[tokio::test(start_paused = true)]
async fn the_area_wait_polls_until_the_area_frees() {
    use HueAreaVerdict::{Busy, Free};
    let token = CancelToken::default();
    let script = scripted(&[Busy, Busy, Busy, Free]);
    let busy = AtomicUsize::new(0);
    let started = tokio::time::Instant::now();

    let outcome = wait_for_area_release(
        || {
            let verdict = script.lock().unwrap().pop_front().unwrap();
            async move { verdict }
        },
        &token,
        || {
            busy.fetch_add(1, Ordering::SeqCst);
        },
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;

    assert_eq!(outcome, ReleaseWait::Free);
    assert_eq!(busy.load(Ordering::SeqCst), 1, "the busy notice fires once");
    assert_eq!(started.elapsed(), BOOT_HUE_RETRY_POLL * 3);
}

#[tokio::test(start_paused = true)]
async fn the_area_wait_gives_up_inside_its_window() {
    let token = CancelToken::default();
    let probes = AtomicUsize::new(0);
    let started = tokio::time::Instant::now();

    let outcome = wait_for_area_release(
        || {
            probes.fetch_add(1, Ordering::SeqCst);
            async { HueAreaVerdict::Busy }
        },
        &token,
        || {},
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;

    assert_eq!(outcome, ReleaseWait::Timeout);
    assert_eq!(probes.load(Ordering::SeqCst), 9);
    assert!(started.elapsed() <= BOOT_HUE_RETRY_WINDOW);
}

#[tokio::test(start_paused = true)]
async fn the_area_wait_stops_at_an_answer_waiting_cannot_clear() {
    let token = CancelToken::default();
    let busy = AtomicUsize::new(0);

    let outcome = wait_for_area_release(
        || async { HueAreaVerdict::Other },
        &token,
        || {
            busy.fetch_add(1, Ordering::SeqCst);
        },
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;

    assert_eq!(outcome, ReleaseWait::NotBusy);
    assert_eq!(busy.load(Ordering::SeqCst), 0);

    let silent = wait_for_area_release(
        || async { HueAreaVerdict::Unreachable },
        &token,
        || {},
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;
    assert_eq!(
        silent,
        ReleaseWait::Unreachable,
        "a silent bridge is not polled"
    );
}

#[tokio::test(start_paused = true)]
async fn a_cancelled_area_wait_stops_mid_sleep() {
    let token = Arc::new(CancelToken::default());
    let canceller = Arc::clone(&token);
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_secs(4)).await;
        canceller.cancel();
    });
    let started = tokio::time::Instant::now();

    let outcome = wait_for_area_release(
        || async { HueAreaVerdict::Busy },
        &token,
        || {},
        BOOT_HUE_RETRY_POLL,
        BOOT_HUE_RETRY_WINDOW,
    )
    .await;

    assert_eq!(outcome, ReleaseWait::Cancelled);
    assert_eq!(started.elapsed(), Duration::from_secs(4));
}

// ---------------------------------------------------------------------------
// The launch's wait for a strip
// ---------------------------------------------------------------------------

fn restoring(targets: serde_json::Value) -> Rig {
    Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 } },
            "lastOutputTargets": targets
        }),
        ..RigSetup::default()
    })
}

fn strip_connects(rig: &Rig) {
    rig.set_serial_connected(true);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
}

/// Auto-reconnect is still settling the strip when the restore runs; the
/// restore used to end Off and stay there.
#[test]
fn a_restore_that_found_no_strip_resumes_on_it_once_it_connects() {
    let rig = restoring(json!(["usb"]));

    let restore = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);

    strip_connects(&rig);

    wait_until("the restore never resumed on the strip", || {
        rig.state().snapshot.read().mode.kind == LightingModeKind::Solid
    });
    assert_eq!(rig.state().snapshot.read().active_targets, vec![Usb]);
    assert!(rig.written_keys().is_empty(), "a resume saves nothing");
}

#[test]
fn a_restore_running_on_hue_adds_the_strip_once_it_connects() {
    let rig = restoring(json!(["usb", "hue"]));

    let restore = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(restore.snapshot.active_targets, vec![Hue]);

    strip_connects(&rig);

    wait_until("the strip never joined", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb, Hue] && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(
        events(&rig).iter().filter(|e| *e == "hue:start").count(),
        1,
        "the stream is kept, not restarted: {:?}",
        events(&rig)
    );
}

#[test]
fn a_choice_made_before_the_strip_connects_ends_the_wait() {
    let rig = restoring(json!(["usb"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    apply(&rig, user(None, Some(&[Usb])));

    strip_connects(&rig);

    rig.wait_for_rest();
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_restore_that_ended_off_stays_off_when_the_strip_connects_late() {
    let rig = restoring(json!(["usb"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();

    strip_connects(&rig);

    rig.wait_for_rest();
    assert!(mode_events(&rig).is_empty(), "{:?}", events(&rig));
}

#[test]
fn a_strip_that_connects_after_the_wait_joins_the_mode_running_without_it() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();

    strip_connects(&rig);

    wait_until("the strip never joined", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb, Hue] && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(
        events(&rig).iter().filter(|e| *e == "hue:start").count(),
        1,
        "the stream is kept, not restarted: {:?}",
        events(&rig)
    );
    assert!(rig.written_keys().is_empty(), "a join saves nothing");
}

#[test]
fn a_strip_the_user_deselected_does_not_join() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    apply(&rig, user(None, Some(&[Hue])));
    let before = mode_events(&rig).len();

    strip_connects(&rig);

    rig.wait_for_rest();
    assert_eq!(mode_events(&rig).len(), before, "{:?}", events(&rig));
    assert_eq!(rig.state().snapshot.read().active_targets, vec![Hue]);
}

fn targets(rig: &Rig) -> Option<Vec<String>> {
    rig.running().targets
}

fn names(targets: &[&str]) -> Option<Vec<String>> {
    Some(targets.iter().map(|t| t.to_string()).collect())
}

#[test]
fn a_strip_that_joins_while_hue_reconnects_keeps_hue() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    rig.hue.stream_drops();
    // What the runtime answers a start while it reconnects.
    rig.hue.script_starts(&["HUE_START_NOOP_ALREADY_ACTIVE"]);

    strip_connects(&rig);

    wait_until("the strip never joined beside Hue", || {
        targets(&rig) == names(&["usb", "hue"])
    });
    assert!(!has(&rig, "hue:stop:system"), "{:?}", events(&rig));
    assert_eq!(rig.state().snapshot.read().selected_targets, vec![Usb, Hue]);
}

fn restoring_ambilight() -> Rig {
    Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": ambilight(1.0),
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    })
}

#[test]
fn a_join_queued_behind_a_stop_does_not_relight() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    // Holds the lighting turn, so what is sent meanwhile queues in order.
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let handle = rig.handle();
    let stop = spawn(async move { stop_lighting(handle).await });
    rig.wait_in_the_queue(1);

    strip_connects(&rig);
    rig.wait_in_the_queue(2);
    drop(turn);
    block_on(stop).unwrap().unwrap();

    rig.wait_for_rest();
    assert_eq!(
        rig.running().kind,
        LightingModeKind::Off,
        "{:?}",
        events(&rig)
    );
}

#[test]
fn a_join_queued_behind_off_does_nothing() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    strip_connects(&rig);
    rig.wait_in_the_queue(1);
    let off = spawn_apply(&rig, user(Some(off()), None));
    rig.wait_in_the_queue(2);
    rig.log.clear();

    drop(turn);
    block_on(off).unwrap().unwrap();

    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(mode_events(&rig), vec!["mode:off:"], "{:?}", events(&rig));
}

#[test]
fn two_binds_before_the_join_runs_apply_once() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    rig.log.clear();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    strip_connects(&rig);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
    rig.wait_in_the_queue(2);

    drop(turn);

    wait_until("the strip never joined", || {
        targets(&rig) == names(&["usb", "hue"])
    });
    rig.wait_for_rest();
    assert_eq!(mode_events(&rig).len(), 1, "{:?}", events(&rig));
}

/// A scene reads Hue off the stream store, which the fake driver leaves empty.
fn hue_streams_for_scenes(rig: &Rig) {
    let handle = rig.handle();
    let store = handle.state::<HueRuntimeStateStore>();
    let stream = dummy_active_stream_context();
    store.output_live().publish(Some(HueActiveOutputContext {
        channels: stream.channels.clone(),
        color_sender: stream.color_sender.clone(),
    }));
    store.runtime.lock().unwrap().active_stream = Some(stream);
}

#[test]
fn a_strip_that_binds_during_a_scene_joins_once_the_scene_ends() {
    let rig = restoring_ambilight();
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    hue_streams_for_scenes(&rig);
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    assert_eq!(
        targets(&rig),
        names(&["hue"]),
        "setup: the scene runs on Hue"
    );

    strip_connects(&rig);

    rig.wait_for_rest();
    assert_eq!(targets(&rig), names(&["hue"]), "the scene keeps the lights");
    assert!(rig.state().runtime.lock().unwrap().preview.scene.is_some());

    stop_scene_lighting(&rig.handle()).unwrap();

    wait_until("the strip never joined after the scene", || {
        targets(&rig) == names(&["usb", "hue"])
    });
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// A test pattern on Hue, with the prior its real start records.
fn start_test_on_hue(rig: &Rig) {
    let prior = rig.running();
    let handle = rig.handle();
    let mut mode = ambilight(1.0);
    mode.targets = Some(vec!["hue".to_string()]);
    apply_and_broadcast(
        &handle,
        mode,
        rig.state().inner(),
        &StripSet::default(),
        handle.state::<HueRuntimeStateStore>().inner(),
        handle.state::<RuntimeTelemetryState>().inner(),
        handle.state::<PreviewSessionState>().inner(),
        Some(TestPatternConfig {
            kind: TestPatternKind::Guide,
            brightness: 0.5,
            speed: TestPatternSpeed::default(),
            display_aspect: 16.0 / 9.0,
        }),
        None,
    )
    .unwrap();
    rig.state().runtime.lock().unwrap().preview.test_prior = Some(prior);
}

/// The drawn test is a picture: a lamp reads it where it stands in the room, not
/// where it would in the room of someone who has drawn none.
#[test]
fn a_test_pattern_on_hue_is_read_by_the_saved_room() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "ledCalibration": calibration(),
            "lastHueAreaId": "area-1",
            "roomMap": {
                "dimensions": { "widthMeters": 8, "depthMeters": 6, "heightMeters": 3 },
                "hueChannels": [{
                    "channelIndex": 0, "channelId": 0, "entertainmentAreaId": "area-1",
                    "x": 0.5, "y": 1, "z": 0.3, "zOrigin": "user"
                }],
                "zones": []
            }
        }),
        ..RigSetup::default()
    });
    hue_streams_for_scenes(&rig);

    let started = block_on(start_led_test_pattern(
        rig.handle(),
        StartLedTestPatternPayload {
            pattern: TestPatternKind::Guide,
            brightness: 0.5,
            speed: None,
            targets: Some(vec!["hue".to_string()]),
            lights: None,
            led_calibration: None,
            tape: None,
        },
    ))
    .unwrap();

    assert!(started.active, "{}", started.status.code);
    let running = rig.running();
    let room = running.room_geometry.expect("the test carries the room");
    assert!(room.geometry().is_none(), "no TV is placed");
    assert_eq!(room.sampled_by().dimensions.width_meters, 8.0);
    assert_eq!(room.hue_placements()[0].position_x, 0.5);
}

#[test]
fn a_strip_that_binds_during_a_test_pattern_joins_once_it_stops() {
    let rig = restoring_ambilight();
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    hue_streams_for_scenes(&rig);
    start_test_on_hue(&rig);

    strip_connects(&rig);

    rig.wait_for_rest();
    assert_eq!(targets(&rig), names(&["hue"]), "the test keeps the lights");

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    wait_until("the strip never joined after the test", || {
        targets(&rig) == names(&["usb", "hue"])
    });
}

#[test]
fn a_join_queued_behind_a_scene_leaves_it_alone() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let handle = rig.handle();
    let scene = spawn(async move { start_scene_queued(handle, SceneKind::Spiral).await });
    rig.wait_in_the_queue(1);

    strip_connects(&rig);
    rig.wait_in_the_queue(2);
    drop(turn);
    block_on(scene).unwrap().unwrap();

    rig.wait_for_rest();
    assert_eq!(
        rig.running().kind,
        LightingModeKind::Ambilight,
        "{:?}",
        events(&rig)
    );
    assert!(rig.state().runtime.lock().unwrap().preview.scene.is_some());
}

// ---------------------------------------------------------------------------
// The saved Hue area moves the stream
// ---------------------------------------------------------------------------

#[test]
fn a_new_saved_area_moves_the_running_stream_to_it() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Hue]);
    rig.seed(json!({ "lastHueAreaId": "area-2" }));

    let result = block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .expect("a mode runs");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(
        order(&rig, "hue:stop:system", "hue:start"),
        "{:?}",
        events(&rig)
    );
    assert_eq!(rig.hue.start_areas(), vec!["area-1", "area-2"]);
    assert_eq!(rig.hue.live_area().as_deref(), Some("area-2"));
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// The saved area was deleted on the phone, and the page picks no other for the
/// user: what is lit stays as it is, through the refresh that save brings.
#[test]
fn a_saved_area_that_is_gone_leaves_the_running_stream_where_it_is() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    rig.seed(json!({ "lastHueAreaId": null }));

    let result = block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .expect("a mode runs");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.hue.start_areas(), vec!["area-1"]);
    assert_eq!(rig.hue.live_area().as_deref(), Some("area-1"));
    assert_eq!(result.snapshot.active_targets, vec![Usb, Hue]);
}

/// The stream's own list has its lights where they stood as it started, so
/// without the room's the light went back to the colours of its old place.
#[test]
fn a_light_moved_while_lit_stays_moved_when_the_saved_area_is_gone() {
    let light_at = |x: f64| json!({ "hueChannels": [{ "channelIndex": 0, "channelId": 0, "entertainmentAreaId": "area-1", "x": x, "y": 0, "z": 0 }], "zones": [] });
    let rig = Rig::new(RigSetup::default());
    rig.seed(json!({ "roomMap": light_at(-0.8) }));
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    let placed = || {
        block_on(refresh_running_with(&rig.handle())).unwrap();
        let room = rig.running().room_geometry;
        room.map(|room| room.hue_placements()[0].position_x)
    };
    rig.seed(json!({ "roomMap": light_at(0.8) }));
    assert_eq!(placed(), Some(0.8));

    rig.seed(json!({ "lastHueAreaId": null }));
    assert_eq!(placed(), Some(0.8));
}

/// A test or a scene gives the lights back outside the transaction, so it asks the stream for its
/// area itself.
#[test]
fn a_test_or_a_scene_ends_with_the_lights_where_the_room_has_them_when_the_saved_area_is_gone() {
    let rig = Rig::new(RigSetup::default());
    rig.seed(json!({ "roomMap": { "hueChannels": [{ "channelIndex": 0, "channelId": 0, "entertainmentAreaId": "area-1", "x": 0.8, "y": 0, "z": 0 }], "zones": [] } }));
    running(&rig, ambilight(1.0), &[Hue]);
    let handle = rig.handle();
    handle
        .state::<HueRuntimeStateStore>()
        .runtime
        .lock()
        .unwrap()
        .set_active_stream(Some(HueActiveStreamContext {
            area_id: "area-1".to_string(),
            ..dummy_active_stream_context()
        }));
    rig.seed(json!({ "lastHueAreaId": null }));
    let placed = || {
        let room = rig.running().room_geometry;
        room.map(|room| room.hue_placements()[0].position_x)
    };

    start_test_on_hue(&rig);
    assert_eq!(placed(), None, "setup: a test pattern has no room");
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(placed(), Some(0.8), "after the test");

    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    assert_eq!(placed(), Some(0.8), "in the scene");
    stop_scene_lighting(&rig.handle()).unwrap();
    assert!(rig.state().runtime.lock().unwrap().preview.scene.is_none());
    assert_eq!(placed(), Some(0.8), "after the scene");
}

#[test]
fn a_mode_choice_runs_on_the_saved_area_not_the_live_one() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Hue]);
    rig.seed(json!({ "lastHueAreaId": "area-2" }));

    let result = apply(&rig, user(Some(ambilight(1.0)), None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.hue.live_area().as_deref(), Some("area-2"));
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
}

#[test]
fn a_move_the_new_area_refuses_leaves_the_mode_on_the_strip() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    rig.seed(json!({ "lastHueAreaId": "area-2" }));
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER",
    );

    let result = block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .expect("a mode runs");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::InUse));
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert!(!rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// A refused choice says why
// ---------------------------------------------------------------------------

/// A fresh install selects `usb`, and pairing Hue used to keep it: every start then told someone who
/// never had a strip that it is not connected.
#[test]
fn a_strip_nobody_ever_added_is_left_out_without_a_word() {
    for strips in [
        json!([]),
        json!([{ "id": "strip-1", "enabled": true, "transport": null, "hardware": {} }]),
    ] {
        let rig = Rig::new(RigSetup {
            serial_connected: false,
            state: json!({ "ledStrips": strips, "lastOutputTargets": ["usb", "hue"] }),
            ..RigSetup::default()
        });

        let result = apply(&rig, user(Some(solid(1)), None));

        assert_eq!(result.status.code, "OUTPUTS_APPLIED");
        assert_eq!(result.snapshot.active_targets, vec![Hue]);
        assert!(result.outcome.dropped_targets.is_empty());
        assert_eq!(result.snapshot.selected_targets, vec![Hue]);

        plug_in(&rig);
        wait_until("a strip added later never joined", || {
            rig.state().snapshot.read().active_targets == vec![Usb, Hue]
        });
    }
}

#[test]
fn a_choice_with_the_strip_missing_runs_on_hue_and_drops_the_strip() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: strip_saved(),
        ..RigSetup::default()
    });

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved.get("targets"), None);
    assert_eq!(
        rig.saved("lastOutputTargets"),
        Some(json!(["usb", "hue"])),
        "only the session drops it"
    );
}

fn hue_only_refusal(code: &'static str, details: &'static str) -> ApplyOutputsResult {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_start_with_details(code, details);
    apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])))
}

#[test]
fn a_hue_only_choice_hue_refused_names_the_reason() {
    let cases = [
        (
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER",
            HueLeftOutReason::InUse,
        ),
        (
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED",
            HueLeftOutReason::Unreachable,
        ),
        (
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY",
            HueLeftOutReason::NoLights,
        ),
        (
            "AUTH_INVALID_CREDENTIALS",
            "Bridge returned explicit auth-invalid evidence.",
            HueLeftOutReason::Auth,
        ),
    ];
    for (code, details, reason) in cases {
        let result = hue_only_refusal(code, details);
        assert_eq!(result.status.code, "OUTPUTS_REFUSED", "{code} {details}");
        assert_eq!(result.outcome.hue_not_started, Some(reason), "{details}");
        assert_eq!(result.outcome.hue_left_out, None);
    }
}

#[test]
fn a_hue_only_choice_without_a_bridge_says_not_set_up() {
    let rig = Rig::new(RigSetup {
        hue_paired: false,
        ..RigSetup::default()
    });

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Hue])));

    assert_eq!(
        result.outcome.hue_not_started,
        Some(HueLeftOutReason::Config)
    );
}

/// What the start gate answers when another app streams the area.
const BRIDGE_IN_USE: &str = "Missing prerequisites: ready; readiness: HUE_STREAM_NOT_READY, \
     HUE_STREAM_NOT_READY_ACTIVE_STREAMER";

#[test]
fn an_area_another_app_holds_is_named_when_hue_is_left_out() {
    let rig = Rig::new(RigSetup::default());
    rig.hue
        .script_start_with_details("CONFIG_NOT_READY_GATE_BLOCKED", BRIDGE_IN_USE);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.outcome.hue_left_out, Some(HueLeftOutReason::InUse));
    assert_eq!(result.outcome.hue_not_started, None);
}

/// The reason goes with the next choice, and the user never turned Hue off: the windows would say so.
#[test]
fn a_hue_left_out_stays_named_as_missing_until_the_user_says_otherwise() {
    let rig = Rig::new(RigSetup::default());
    rig.hue
        .script_start_with_details("CONFIG_NOT_READY_GATE_BLOCKED", BRIDGE_IN_USE);
    let left_out = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    assert_eq!(left_out.snapshot.selected_targets, vec![Usb]);
    assert_eq!(left_out.snapshot.missing_targets, vec![Hue]);

    for next in [solid(1), off()] {
        let snapshot = apply(&rig, user(Some(next), None)).snapshot;
        assert_eq!(snapshot.hue_held_out_reason, None);
        assert_eq!(snapshot.missing_targets, vec![Hue]);
    }

    let joined = apply(&rig, user(None, Some(&[Usb, Hue])));
    assert!(joined.snapshot.missing_targets.is_empty());
    let switched_off = apply(&rig, user(None, Some(&[Usb])));
    assert!(switched_off.snapshot.missing_targets.is_empty());
}

#[test]
fn a_strip_pulled_out_is_missing_until_it_is_back() {
    let rig = running_on_both();
    assert_eq!(
        unplug(&rig).unwrap().snapshot.missing_targets,
        vec![Usb],
        "the unplug's own answer"
    );

    plug_in(&rig);

    assert!(rig.state().snapshot.read().missing_targets.is_empty());
}

/// Hue is out of the session while its area is waited for, and on to the user. Its switch sends what
/// the session has, which changed nothing: Hue joined at the next launch again.
#[test]
fn a_hue_switched_off_while_its_area_is_waited_for_is_off() {
    let rig = restoring_on(json!(["usb", "hue"]), true);
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy; 20]);
    let probes = rig.hue.hold_probes();
    let handle = rig.handle();

    paused_runtime().block_on(async {
        let restore = apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        assert_eq!(restore.snapshot.missing_targets, vec![Hue]);
        while rig.hue.probes_made() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let switched_off = apply_outputs_with(&handle, user(None, Some(&[Usb])))
            .await
            .unwrap();
        probes.add_permits(20);
        tokio::time::sleep(BOOT_HUE_RETRY_WINDOW).await;

        assert!(switched_off.snapshot.missing_targets.is_empty());
        assert_eq!(rig.hue.probes_made(), 1, "the wait went on");
    });
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
}

// ---------------------------------------------------------------------------
// The launch's wait for the bridge — autostart before Wi-Fi is up
// ---------------------------------------------------------------------------

/// What the start gate answers when readiness could not reach the bridge.
const BRIDGE_SILENT: &str =
    "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED";

fn restoring_on(targets: serde_json::Value, serial_connected: bool) -> Rig {
    Rig::new(RigSetup {
        serial_connected,
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": targets
        }),
        ..RigSetup::default()
    })
}

fn hue_starts(rig: &Rig) -> usize {
    events(rig).iter().filter(|e| *e == "hue:start").count()
}

/// The start gate refused and the area wait's first probe found the bridge
/// silent. The wait used to read that as "not busy" and give up for good, so
/// a Hue-only setup stayed Off until the user chose again.
#[test]
fn a_hue_only_restore_resumes_once_the_bridge_answers() {
    let rig = restoring_on(json!(["hue"]), true);
    rig.hue
        .script_start_with_details("CONFIG_NOT_READY_GATE_BLOCKED", BRIDGE_SILENT);
    rig.hue.script_probes(&[HueAreaVerdict::Unreachable]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        let restore = apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);
        while rig.hue.probes_made() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // The park polls nothing: the wait ended at the silent probe.
        tokio::time::sleep(BOOT_HUE_RETRY_WINDOW * 2).await;
    });
    assert_eq!(rig.hue.probes_made(), 1);
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    note_hue_reachable(&handle, false);
    note_hue_reachable(&handle, true);

    wait_until("the restore never resumed on Hue", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.mode.kind == LightingModeKind::Ambilight && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(rig.state().snapshot.read().active_targets, vec![Hue]);
    assert!(rig.written_keys().is_empty(), "a resume saves nothing");

    // Once per launch: the next reachable edge finds nothing parked.
    apply(&rig, user(Some(off()), None));
    assert!(!rig.state().outputs.launch_waits_for_the_bridge());
    note_hue_reachable(&handle, false);
    note_hue_reachable(&handle, true);
    rig.wait_for_rest();
    assert_eq!(hue_starts(&rig), 2, "{:?}", events(&rig));
}

/// A start that failed outright for a silent bridge parks without the area
/// wait; `[usb, hue]` has run on USB alone since, and Hue joins it.
#[test]
fn a_restore_left_on_usb_rejoins_hue_once_the_bridge_answers() {
    let rig = restoring_on(json!(["usb", "hue"]), true);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);

    let restore = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(restore.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        restore.snapshot.hue_held_out_reason,
        Some(HueLeftOutReason::Unreachable)
    );

    // A probe still in flight carries the old verdict; nothing fires on it.
    note_hue_reachable(&rig.handle(), false);
    assert!(rig.state().outputs.launch_waits_for_the_bridge());
    assert_eq!(hue_starts(&rig), 1);

    note_hue_reachable(&rig.handle(), true);

    wait_until("Hue never joined", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb, Hue] && snapshot.phase == LightingPhase::Idle
    });
    let snapshot = rig.state().snapshot.read();
    assert_eq!(snapshot.hue_held_out_reason, None);
    assert_eq!(snapshot.selected_targets, vec![Usb, Hue]);
    assert!(rig.written_keys().is_empty());
}

#[test]
fn a_user_choice_takes_the_parked_resume_back() {
    let rig = restoring_on(json!(["hue"]), true);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&rig, request(LightingOrigin::Boot, None, None));

    // The user chose Off while the bridge was away; its answer must not light
    // the room back up.
    apply(&rig, user(Some(off()), None));
    rig.log.clear();
    assert!(!rig.state().outputs.launch_waits_for_the_bridge());
    note_hue_reachable(&rig.handle(), true);

    rig.wait_for_rest();
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_forgotten_bridge_or_a_quit_takes_the_parked_resume_back() {
    use crate::commands::shell_state::ShellStateStore;

    let forgotten = restoring_on(json!(["hue"]), true);
    forgotten.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&forgotten, request(LightingOrigin::Boot, None, None));
    forgotten
        .app
        .state::<ShellStateStore>()
        .patch(
            serde_json::Map::new(),
            vec!["lastHueBridge".to_string()],
            None,
            |_, _| {},
        )
        .unwrap();
    note_settings_saved(&forgotten.handle(), ["lastHueBridge"]);
    wait_until("the launch still waits for a forgotten bridge", || {
        !forgotten.state().outputs.launch_waits_for_the_bridge()
    });
    note_hue_reachable(&forgotten.handle(), true);
    forgotten.wait_for_rest();
    assert_eq!(hue_starts(&forgotten), 1, "{:?}", events(&forgotten));
    // One rig at a time: each holds the process-wide worker guard.
    drop(forgotten);

    let quitting = restoring_on(json!(["hue"]), true);
    quitting.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&quitting, request(LightingOrigin::Boot, None, None));
    quitting.state().mark_closing();
    note_hue_reachable(&quitting.handle(), true);
    std::thread::sleep(Duration::from_millis(150));
    assert_eq!(hue_starts(&quitting), 1, "{:?}", events(&quitting));
}

/// Both late at login: the strip still settling and the bridge not on the
/// network yet. The strip's resume leaves Hue to the bridge's, which adds it
/// beside the strip; neither wait knows about the other's order.
#[test]
fn a_restore_with_both_outputs_late_gets_both_back_in_either_order() {
    // The strip first.
    let rig = restoring_on(json!(["usb", "hue"]), false);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    let restore = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);

    rig.set_serial_connected(true);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
    wait_until("the strip never resumed", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb] && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(hue_starts(&rig), 1, "the strip's resume left Hue alone");

    note_hue_reachable(&rig.handle(), true);
    wait_until("Hue never joined the strip", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb, Hue] && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    // One rig at a time: each holds the process-wide worker guard.
    drop(rig);

    // The bridge first.
    let rig = restoring_on(json!(["usb", "hue"]), false);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&rig, request(LightingOrigin::Boot, None, None));

    note_hue_reachable(&rig.handle(), true);
    wait_until("the restore never resumed on Hue", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Hue] && snapshot.phase == LightingPhase::Idle
    });

    rig.set_serial_connected(true);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
    wait_until("the strip never joined Hue", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Usb, Hue] && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(hue_starts(&rig), 2, "{:?}", events(&rig));
}

/// The monitor's own event is what answers the park: a probe in flight is
/// not an answer, the probe's answer is.
#[test]
fn the_health_event_answers_the_parked_resume() {
    use crate::events::HUE_HEALTH_CHANGED_EVENT;
    use tauri::Emitter;

    let rig = restoring_on(json!(["hue"]), true);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    listen_hue_health(&rig.handle());
    apply(&rig, request(LightingOrigin::Boot, None, None));
    let health = |verdict: &str, probing: bool| {
        json!({
            "revision": 1,
            "configured": true,
            "bridge": { "verdict": verdict, "probing": probing, "gaveUp": false },
            "area": null,
            "stream": { "active": false, "status": {} }
        })
    };

    rig.app
        .emit(HUE_HEALTH_CHANGED_EVENT, health("unreachable", false))
        .unwrap();
    rig.app
        .emit(HUE_HEALTH_CHANGED_EVENT, health("reachable", true))
        .unwrap();
    assert!(rig.state().outputs.launch_waits_for_the_bridge());
    assert_eq!(hue_starts(&rig), 1);

    rig.app
        .emit(HUE_HEALTH_CHANGED_EVENT, health("reachable", false))
        .unwrap();
    wait_until("the event never resumed the restore", || {
        rig.state().snapshot.read().active_targets == vec![Hue]
    });
}

#[test]
fn forgetting_the_bridge_takes_the_parked_resume_back() {
    use crate::commands::hue::credential_store::NoopStore;
    use crate::commands::hue::forget::forget_hue_bridge_with;

    let rig = restoring_on(json!(["hue"]), true);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&rig, request(LightingOrigin::Boot, None, None));

    let status = block_on(forget_hue_bridge_with(
        &rig.handle(),
        "abc",
        &NoopStore::new(),
    ));
    assert!(status.code.starts_with("HUE_FORGET_"), "{status:?}");
    rig.log.clear();

    assert!(!rig.state().outputs.launch_waits_for_the_bridge());
    note_hue_reachable(&rig.handle(), true);

    rig.wait_for_rest();
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

// ---------------------------------------------------------------------------
// The launch's wait for the bridge, against the real health monitor
// ---------------------------------------------------------------------------

mod bridge_wait {
    use std::collections::VecDeque;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::Duration;

    use serde_json::json;
    use tauri::Manager;

    use super::super::outputs::{apply_outputs_with, listen_hue_health, note_hue_reachable};
    use super::super::snapshot::{BootHueRetryState, LightingPhase, OutputTarget::Hue};
    use super::super::test_support::Rig;
    use super::{hue_starts, off, paused_runtime, request, restoring_on, user, wait_until};
    use super::{LightingModeKind, LightingOrigin};
    use crate::commands::hue::health::{
        HealthBackend, HealthFuture, HueHealthMonitor, HueHealthTarget, HueStreamHealth, StreamRead,
    };
    use crate::commands::hue::state_store::HueRuntimeOwner;
    use crate::commands::hue_onboarding::{
        HueStreamReadiness, HueStreamReadinessResponse, HueValidateCredentialsResponse,
    };
    use crate::commands::status::CommandStatus;

    const SILENT: &str = "HUE_CREDENTIAL_CHECK_FAILED";
    const ANSWERS: &str = "HUE_CREDENTIAL_VALID";

    /// A bridge that answers each probe from a script, then `ANSWERS`.
    struct Bridge {
        probes: AtomicUsize,
        script: Mutex<VecDeque<&'static str>>,
    }

    impl Bridge {
        fn new(script: &[&'static str]) -> Arc<Self> {
            Arc::new(Self {
                probes: AtomicUsize::new(0),
                script: Mutex::new(script.iter().copied().collect()),
            })
        }

        fn probes(&self) -> usize {
            self.probes.load(Ordering::SeqCst)
        }
    }

    impl HealthBackend for Bridge {
        fn target(&self) -> Option<HueHealthTarget> {
            Some(HueHealthTarget {
                bridge_ip: "192.168.1.50".to_string(),
                username: String::new(),
                area_id: "area-1".to_string(),
            })
        }
        fn stream(&self, _bridge_check: bool) -> HealthFuture<'_, StreamRead> {
            Box::pin(async {
                StreamRead {
                    health: HueStreamHealth {
                        active: false,
                        status: HueRuntimeOwner::default().last_status,
                    },
                    stream_area: None,
                    readiness: None,
                }
            })
        }
        fn validate(
            &self,
            _target: HueHealthTarget,
        ) -> HealthFuture<'_, HueValidateCredentialsResponse> {
            Box::pin(async {
                self.probes.fetch_add(1, Ordering::SeqCst);
                let code = self.script.lock().unwrap().pop_front().unwrap_or(ANSWERS);
                HueValidateCredentialsResponse {
                    status: CommandStatus::new(code, "probe", None),
                    valid: code == ANSWERS,
                }
            })
        }
        fn readiness(
            &self,
            _target: HueHealthTarget,
        ) -> HealthFuture<'_, HueStreamReadinessResponse> {
            Box::pin(async {
                HueStreamReadinessResponse {
                    status: CommandStatus::new("HUE_STREAM_READY", "ready", None),
                    readiness: HueStreamReadiness {
                        ready: true,
                        reasons: Vec::new(),
                    },
                }
            })
        }
        fn wall_clock_ms(&self) -> u64 {
            0
        }
    }

    /// A Hue-only restore at login, with the monitor managed the way `lib.rs`
    /// manages it and publishing into the app. No window ever watches.
    fn tray_launch(script: &[&'static str]) -> (Rig, Arc<Bridge>, HueHealthMonitor) {
        let rig = restoring_on(json!(["hue"]), true);
        rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
        listen_hue_health(&rig.handle());
        let bridge = Bridge::new(script);
        let monitor = HueHealthMonitor::new(bridge.clone(), Arc::new(rig.handle()));
        rig.app.manage(monitor.clone());
        (rig, bridge, monitor)
    }

    fn resumed_on_hue(rig: &Rig) -> bool {
        let snapshot = rig.state().snapshot.read();
        snapshot.active_targets == vec![Hue] && snapshot.phase == LightingPhase::Idle
    }

    /// Passes of the monitor over `span` of paused time, one `step` apart.
    async fn run_for(monitor: &HueHealthMonitor, span: Duration, step: Duration) {
        let mut elapsed = Duration::ZERO;
        while elapsed < span {
            monitor.run_once().await;
            tokio::time::advance(step).await;
            elapsed += step;
        }
    }

    /// Autostart before Wi-Fi is up: the launch probe finds the bridge silent
    /// and no window ever shows. The park's own bounded probing asks until the
    /// bridge answers, the restore resumes once, and hidden traffic is zero again.
    #[test]
    fn a_silent_launch_probe_is_followed_by_hidden_probes_until_the_bridge_answers() {
        let (rig, bridge, monitor) = tray_launch(&[SILENT, SILENT, SILENT]);
        let handle = rig.handle();

        paused_runtime().block_on(async {
            monitor.run_once().await;
            assert_eq!(bridge.probes(), 1, "the launch probe");
            apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
                .await
                .unwrap();

            let mut passes = 0;
            while !resumed_on_hue(&rig) {
                assert!(passes < 40, "the restore never resumed");
                monitor.run_once().await;
                tokio::time::advance(Duration::from_secs(5)).await;
                if bridge.probes() == 4 {
                    // Answered. The resume runs on another thread, and one more pass would probe again.
                    wait_until("the restore never resumed", || resumed_on_hue(&rig));
                }
                passes += 1;
            }
            // Two more silent probes, then the one that answered.
            assert_eq!(bridge.probes(), 4);

            run_for(&monitor, Duration::from_secs(600), Duration::from_secs(15)).await;
        });
        assert_eq!(bridge.probes(), 4, "hidden probing outlived the resume");
        assert_eq!(hue_starts(&rig), 2);
    }

    /// The reverse race: the launch probe already said the bridge answers
    /// when the restore parks. No edge will come, so the park fires at once.
    #[test]
    fn a_bridge_that_already_answers_resumes_the_park_at_once() {
        let (rig, bridge, monitor) = tray_launch(&[]);
        tauri::async_runtime::block_on(monitor.run_once());
        assert_eq!(bridge.probes(), 1);

        let restore = tauri::async_runtime::block_on(apply_outputs_with(
            &rig.handle(),
            request(LightingOrigin::Boot, None, None),
        ))
        .unwrap();
        assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);

        wait_until("the park never fired", || resumed_on_hue(&rig));
        assert_eq!(bridge.probes(), 1, "no probe was needed");
        assert!(!rig.state().outputs.launch_waits_for_the_bridge());
        note_hue_reachable(&rig.handle(), false);
        note_hue_reachable(&rig.handle(), true);
        rig.wait_for_rest();
        assert_eq!(hue_starts(&rig), 2, "once per launch");
    }

    #[test]
    fn a_choice_during_the_wait_stops_the_hidden_probing() {
        let (rig, bridge, monitor) = tray_launch(&[SILENT; 40]);
        let handle = rig.handle();

        paused_runtime().block_on(async {
            monitor.run_once().await;
            apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
                .await
                .unwrap();
            run_for(&monitor, Duration::from_secs(10), Duration::from_secs(5)).await;
            let before = bridge.probes();
            assert!(before > 1, "the park probed nothing");

            apply_outputs_with(&handle, user(Some(off()), None))
                .await
                .unwrap();
            run_for(&monitor, Duration::from_secs(600), Duration::from_secs(5)).await;
            assert_eq!(bridge.probes(), before, "probing outlived the cancel");
        });
    }

    /// The bridge never answers: the park gives up, says so the way the area
    /// wait does, and the probing stops with it.
    #[test]
    fn a_park_whose_bridge_never_answers_gives_up_and_stops_probing() {
        let (rig, bridge, monitor) = tray_launch(&[SILENT; 400]);
        rig.state()
            .outputs
            .set_boot_hue_park_window(Duration::from_millis(200));
        let handle = rig.handle();

        paused_runtime().block_on(async {
            monitor.run_once().await;
            apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
                .await
                .unwrap();
            wait_until("the park never gave up", || {
                rig.state().snapshot.read().boot_hue_retry == Some(BootHueRetryState::GaveUp)
            });
            let before = bridge.probes();
            run_for(&monitor, Duration::from_secs(600), Duration::from_secs(5)).await;
            assert_eq!(bridge.probes(), before, "probing outlived the give-up");
        });
        assert_eq!(hue_starts(&rig), 1);
    }

    /// A test pattern borrows Hue. Against a bridge the monitor already found
    /// silent the start is skipped rather than sat out, so the pattern and its
    /// Stop do not wait on the bridge's timeouts; a bridge that answers still
    /// gets its start.
    #[test]
    fn a_test_lease_skips_a_bridge_the_monitor_found_silent() {
        for (script, starts, left_out) in [
            (SILENT, 0, Some(super::HueLeftOutReason::Unreachable)),
            (ANSWERS, 1, None),
        ] {
            let rig = Rig::new(super::RigSetup::default());
            let bridge = Bridge::new(&[script]);
            let monitor = HueHealthMonitor::new(bridge.clone(), Arc::new(rig.handle()));
            rig.app.manage(monitor.clone());
            let handle = rig.handle();

            let result = paused_runtime().block_on(async {
                monitor.run_once().await;
                apply_outputs_with(
                    &handle,
                    request(LightingOrigin::LeaseHue, None, Some(&[Hue])),
                )
                .await
                .unwrap()
            });

            assert_eq!(hue_starts(&rig), starts, "{script}");
            assert_eq!(result.outcome.hue_left_out, left_out, "{script}");
        }
    }
}

// The frontend tells "no mismatch" (null) from a field that is gone (undefined)
// only if the key is always sent: the contract verifier skips a field TS lacks.
#[test]
fn the_apply_outcome_always_sends_its_wled_advisory_null_or_filled() {
    let none = serde_json::to_value(super::outputs::ApplyOutputsOutcome::default()).unwrap();
    assert_eq!(none.get("wledAdvisory"), Some(&serde_json::Value::Null));

    let found = serde_json::to_value(super::outputs::ApplyOutputsOutcome {
        wled_advisory: Some(super::config::WledLiveFrameAdvisory {
            code: "WLED_LIVE_LED_COUNT_MISMATCH".to_string(),
            message: "m".to_string(),
            frame_led_count: 60,
            sink_led_count: 120,
        }),
        ..Default::default()
    })
    .unwrap();
    assert_eq!(
        found["wledAdvisory"],
        json!({
            "code": "WLED_LIVE_LED_COUNT_MISMATCH",
            "message": "m",
            "frameLedCount": 60,
            "sinkLedCount": 120,
        })
    );
}

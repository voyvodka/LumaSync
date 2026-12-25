//! What the callers moved onto the transaction rely on: the LED control popup,
//! the tray, the settings refresh that replaced the per-panel re-dispatches,
//! and the coded refusals for a request or a config nothing should run.

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::block_on;

use super::led_test_pattern::stop_led_test_pattern;
use super::outputs::{
    apply_outputs_with, drop_local_output, is_tray_choice, note_settings_saved, output_connected,
    refresh_running_with, rerun_tray_lighting, restart_hue_with, tray_mode_items, tray_request,
    ApplyOutputsRequest, ApplyOutputsResult, ConnectedBy, Gone, LightingOrigin, TrayLighting,
    SETTINGS_REFRESH_DEBOUNCE,
};
use super::preview_scene::{start_scene_queued, stop_scene_lighting};
use super::snapshot::OutputTarget::{self, Hue, Usb};
use super::strip_records::{StripRecords, StripState};
use super::test_support::{PushSource, Rig, RigSetup, ServesOnce, PORT};
use super::tuning::ScenePlay;
use super::usb_output::ActiveStrip;
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::scripted::ScriptedCapture;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, CaptureTarget, CapturedFrame, LatestFrame,
};
use crate::commands::displays::{
    choose_capture_display, get_displays, DisplayInfoPayload, TestDisplays,
};
use crate::commands::hue::state_store::HueRuntimeStateStore;
use crate::commands::local_outputs::{LocalOutputRegistry, UsbOutputPlan};
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::runtime_telemetry::RuntimeTelemetryState;
use crate::commands::test_pattern::{TestPatternConfig, TestPatternKind, TestPatternSpeed};
use tauri::Manager;

fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

fn request(
    origin: LightingOrigin,
    mode: Option<LightingModeConfig>,
    targets: Option<&[&str]>,
) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|names| names.iter().map(|n| n.to_string()).collect()),
        origin,
        scene: None,
    }
}

fn apply(rig: &Rig, request: ApplyOutputsRequest) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

fn running(rig: &Rig, mode: LightingModeConfig, targets: &[&str]) {
    let started = apply(
        rig,
        request(LightingOrigin::User, Some(mode), Some(targets)),
    );
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
}

fn solid(r: u8) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r,
            g: 20,
            b: 30,
            brightness: 1.0,
            kelvin: None,
        }),
        ..LightingModeConfig::default()
    }
}

fn ambilight() -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            brightness: 1.0,
            ..AmbilightPayload::default()
        }),
        ..LightingModeConfig::default()
    }
}

fn has(rig: &Rig, event: &str) -> bool {
    rig.log.events().iter().any(|e| e == event)
}

fn mode_applies(rig: &Rig) -> usize {
    rig.log
        .events()
        .iter()
        .filter(|e| e.starts_with("mode:"))
        .count()
}

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(5));
    }
}

// ---------------------------------------------------------------------------
// The LED control popup — each of these was a bug while it called the mode
// commands directly
// ---------------------------------------------------------------------------

#[test]
fn popup_off_stops_the_hue_stream_as_well_as_the_strip() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &["usb", "hue"]);

    let result = apply(
        &rig,
        request(
            LightingOrigin::Popup,
            Some(kind_only(LightingModeKind::Off)),
            None,
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(has(&rig, "hue:stop:mode_control"), "{:?}", rig.log.events());
    assert!(!rig.hue.streaming());
    assert!(result.snapshot.active_targets.is_empty());
}

#[test]
fn popup_solid_and_ambilight_bring_hue_up_from_the_saved_targets() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let rig = Rig::new(RigSetup {
            state: json!({ "lastOutputTargets": ["usb", "hue"] }),
            ..RigSetup::default()
        });

        let result = apply(
            &rig,
            request(LightingOrigin::Popup, Some(kind_only(kind)), None),
        );

        assert_eq!(
            result.status.code, "OUTPUTS_APPLIED",
            "{kind:?}: {result:?}"
        );
        assert_eq!(result.snapshot.active_targets, vec![Usb, Hue], "{kind:?}");
        let events = rig.log.events();
        let started = events.iter().position(|e| e == "hue:start");
        let applied = events.iter().position(|e| e.starts_with("mode:"));
        assert!(
            matches!((started, applied), (Some(s), Some(a)) if s < a),
            "{kind:?}: Hue must be up before the worker starts: {events:?}"
        );
    }
}

#[test]
fn a_popup_choice_is_saved_for_the_next_launch() {
    let rig = Rig::new(RigSetup::default());

    apply(&rig, request(LightingOrigin::Popup, Some(solid(42)), None));

    let saved = rig
        .saved("lightingMode")
        .expect("the popup's choice is saved");
    assert_eq!(saved["kind"], json!("solid"));
    assert_eq!(saved["solid"]["r"], json!(42));
}

#[test]
fn a_popup_choice_on_an_uncalibrated_strip_is_refused_before_anything_moves() {
    let rig = Rig::new(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    });

    let result = apply(
        &rig,
        request(
            LightingOrigin::Popup,
            Some(kind_only(LightingModeKind::Ambilight)),
            None,
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_CALIBRATION_REQUIRED");
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
}

#[test]
fn a_kind_only_choice_keeps_the_last_colour() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(99), &["usb"]);
    apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Off)),
            None,
        ),
    );

    let result = apply(
        &rig,
        request(
            LightingOrigin::Popup,
            Some(kind_only(LightingModeKind::Solid)),
            None,
        ),
    );

    assert_eq!(result.snapshot.mode.solid.map(|s| s.r), Some(99));
}

// ---------------------------------------------------------------------------
// The tray
// ---------------------------------------------------------------------------

#[test]
fn the_tray_mode_items_are_choices_without_a_payload() {
    for (item, kind) in [
        (TrayLighting::Off, LightingModeKind::Off),
        (TrayLighting::Ambilight, LightingModeKind::Ambilight),
        (TrayLighting::Solid, LightingModeKind::Solid),
    ] {
        let request = tray_request(item);
        assert_eq!(request.origin, LightingOrigin::Tray);
        let mode = request.mode.unwrap();
        assert_eq!(mode.kind, kind);
        assert!(mode.solid.is_none() && mode.ambilight.is_none());
        assert!(request.targets.is_none());
    }
}

/// The tray had no way back to Ambilight: "Resume last mode" after a Solid
/// was Solid again.
#[test]
fn the_tray_brings_ambilight_back_after_solid() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(7), &["usb"]);

    let result = apply(&rig, tray_request(TrayLighting::Ambilight));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(
        rig.saved("lightingMode").map(|m| m["kind"].clone()),
        Some(json!("ambilight")),
        "a tray choice is saved like any other"
    );
}

#[test]
fn a_tray_solid_shows_the_last_colour_or_the_default() {
    {
        // One rig at a time: each holds the process-wide worker guard.
        let fresh = Rig::new(RigSetup::default());
        let result = apply(&fresh, tray_request(TrayLighting::Solid));
        assert_eq!(
            result.snapshot.mode.solid,
            Some(super::config::DEFAULT_SOLID)
        );
    }

    let used = Rig::new(RigSetup::default());
    running(&used, solid(42), &["usb"]);
    apply(&used, tray_request(TrayLighting::Off));
    let result = apply(&used, tray_request(TrayLighting::Solid));
    assert_eq!(result.snapshot.mode.solid.map(|s| s.r), Some(42));
}

#[test]
fn the_tray_mode_group_checks_what_runs_and_greys_what_the_window_greys() {
    let items = tray_mode_items(LightingModeKind::Ambilight, false, &[]);
    assert_eq!(
        items.map(|i| (i.item, i.checked, i.enabled)),
        [
            (TrayLighting::Off, false, true),
            (TrayLighting::Ambilight, true, true),
            (TrayLighting::Solid, false, true),
            (TrayLighting::Effect, false, true),
        ]
    );

    // No layout for a bound strip: the window greys every lit mode, never Off.
    let locked = [
        LightingModeKind::Ambilight,
        LightingModeKind::Solid,
        LightingModeKind::Effect,
    ];
    let items = tray_mode_items(LightingModeKind::Off, false, &locked);
    assert_eq!(
        items.map(|i| (i.checked, i.enabled)),
        [(true, true), (false, false), (false, false), (false, false)]
    );

    let items = tray_mode_items(LightingModeKind::Solid, true, &[]);
    assert_eq!(
        items.map(|i| (i.checked, i.enabled)),
        [(false, true), (false, false), (true, false), (false, false)],
        "a transaction greys every lit mode, and never Off"
    );
}

/// A Hue restart against a silent bridge runs for seconds, and a start the window made locks its own
/// Off too. The tray's Off is what stops either.
#[test]
fn the_trays_off_is_there_and_works_whatever_is_under_way() {
    let every = TrayLighting::ALL.map(TrayLighting::kind);
    for transitioning in [false, true] {
        let items = tray_mode_items(LightingModeKind::Ambilight, transitioning, &every);
        assert!(items[0].enabled);
        assert!(items[1..].iter().all(|item| !item.enabled));
    }

    let (off, solid) = (LightingModeKind::Off, LightingModeKind::Solid);
    // A launch or a first start still reads Off: pressing Off is what cancels it.
    assert!(is_tray_choice(TrayLighting::Off, off, true));
    assert!(!is_tray_choice(TrayLighting::Off, off, false));
    assert!(is_tray_choice(TrayLighting::Off, solid, true));
    assert!(!is_tray_choice(TrayLighting::Solid, solid, true));
}

#[test]
fn the_tray_menu_ids_are_the_contracts() {
    let contract = include_str!("../../../../src/shared/contracts/shell.ts");
    for item in TrayLighting::ALL {
        assert!(
            contract.contains(&format!("\"{}\"", item.menu_id())),
            "{} is not in TRAY_MENU_IDS",
            item.menu_id()
        );
        assert_eq!(TrayLighting::from_menu_id(item.menu_id()), Some(item));
    }
    assert_eq!(TrayLighting::from_menu_id("tray-resume-last-mode"), None);
}

// ---------------------------------------------------------------------------
// Every choice's answer rides the snapshot
// ---------------------------------------------------------------------------

fn last_outcome(rig: &Rig) -> serde_json::Value {
    rig.published()
        .last()
        .map(|snapshot| snapshot["lastOutcome"].clone())
        .expect("something was published")
}

/// Tray Ambilight without screen recording used to change nothing anywhere
/// the user could see: the reply went to a log line.
#[test]
fn a_tray_choice_that_fails_publishes_its_outcome() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, tray_request(TrayLighting::Ambilight));

    assert_eq!(result.status.code, "OUTPUTS_START_FAILED");
    let outcome = last_outcome(&rig);
    assert_eq!(outcome["requestId"], json!(result.request_id));
    assert_eq!(outcome["origin"], json!("tray"));
    assert_eq!(outcome["status"]["code"], json!("OUTPUTS_START_FAILED"));
    assert_eq!(
        outcome["outcome"]["applyStatus"]["details"],
        json!("AMBILIGHT_CAPTURE_PERMISSION_DENIED")
    );
    let held = rig
        .state()
        .snapshot
        .read()
        .last_outcome
        .expect("kept in the cell");
    assert_eq!(held.request_id, result.request_id);
}

#[test]
fn a_tray_solid_without_a_layout_publishes_the_calibration_refusal() {
    let rig = Rig::new(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    });

    let result = apply(&rig, tray_request(TrayLighting::Solid));

    assert_eq!(result.status.code, "OUTPUTS_CALIBRATION_REQUIRED");
    let outcome = last_outcome(&rig);
    assert_eq!(outcome["origin"], json!("tray"));
    assert_eq!(
        outcome["status"]["code"],
        json!("OUTPUTS_CALIBRATION_REQUIRED")
    );
}

#[test]
fn every_choice_publishes_its_outcome_and_nothing_else_does() {
    let rig = Rig::new(RigSetup::default());
    let boot = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert!(
        boot.snapshot.last_outcome.is_none(),
        "a launch restore is no choice"
    );

    for origin in [
        LightingOrigin::User,
        LightingOrigin::Popup,
        LightingOrigin::Tray,
    ] {
        let result = apply(&rig, request(origin, Some(solid(3)), None));
        let outcome = last_outcome(&rig);
        assert_eq!(outcome["origin"], serde_json::to_value(origin).unwrap());
        assert_eq!(outcome["requestId"], json!(result.request_id));
        assert_eq!(outcome["status"]["code"], json!(result.status.code));
    }

    let before = last_outcome(&rig);
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).expect("the drop resolves");
    assert_eq!(last_outcome(&rig), before, "an unplug is no choice");
}

// ---------------------------------------------------------------------------
// The settings refresh
// ---------------------------------------------------------------------------

#[test]
fn a_saved_display_change_re_applies_the_running_mode_once_and_saves_nothing() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    let written_before = rig.written_keys().len();
    rig.seed(json!({ "selectedDisplayId": "DISPLAY2:1920:0" }));

    let result = block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .expect("a mode is running");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(mode_applies(&rig), 1, "{:?}", rig.log.events());
    assert_eq!(rig.running().display_id.as_deref(), Some("DISPLAY2:1920:0"));
    assert_eq!(rig.written_keys().len(), written_before);
}

#[test]
fn a_refresh_with_nothing_running_does_nothing() {
    let rig = Rig::new(RigSetup::default());
    assert!(block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .is_none());
    assert!(rig.log.events().is_empty());
}

#[test]
fn a_burst_of_setting_saves_becomes_one_re_apply() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);

    for _ in 0..20 {
        note_settings_saved(&rig.handle(), ["roomMap"]);
    }
    note_settings_saved(&rig.handle(), ["ledPreviewPopupCenterX"]);

    wait_until("the refresh never ran", || mode_applies(&rig) >= 1);
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 1, "{:?}", rig.log.events());
}

#[test]
fn a_save_the_mode_does_not_read_refreshes_nothing() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);

    note_settings_saved(&rig.handle(), ["lastSection", "ledPreviewPopupCenterX"]);

    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

/// LED Setup's save used to reach only a test pattern: the running mode kept
/// the old layout until something else re-applied it.
#[test]
fn a_saved_led_layout_reaches_the_running_mode() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    let mut layout = super::calibration_for_tests();
    layout["counts"]["top"] = json!(31);
    layout["totalLeds"] = json!(60);
    rig.seed(json!({ "ledCalibration": layout }));

    note_settings_saved(&rig.handle(), ["ledCalibration"]);

    wait_until("the layout never reached the mode", || {
        mode_applies(&rig) >= 1
    });
    assert_eq!(
        rig.running().led_calibration.map(|c| c.total_leds),
        Some(60)
    );
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 1, "{:?}", rig.log.events());
}

#[test]
fn a_led_layout_save_that_changes_nothing_re_applies_nothing() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);

    note_settings_saved(&rig.handle(), ["ledCalibration"]);

    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

/// The window's own write path, so a strips save is translated as it is in the app.
fn save_strips_as_window(rig: &Rig, strips: serde_json::Value) {
    let store = rig
        .app
        .state::<crate::commands::shell_state::ShellStateStore>();
    let mut set = serde_json::Map::new();
    set.insert("ledStrips".into(), strips);
    crate::commands::shell_state::patch_as_window(
        &rig.handle(),
        &store,
        crate::commands::shell_state::ShellStatePatchRequest {
            set,
            remove: Vec::new(),
            writer_id: Some("main".into()),
        },
    )
    .unwrap();
}

fn strip(layout: serde_json::Value, port: &str, chip: Option<&str>) -> serde_json::Value {
    let mut hardware = serde_json::Map::new();
    if let Some(chip) = chip {
        hardware.insert("chipType".into(), json!(chip));
    }
    json!([{
        "id": "strip-1", "enabled": true,
        "transport": { "kind": "serial", "portName": port },
        "hardware": hardware, "layout": layout
    }])
}

#[test]
fn a_strips_save_that_moves_the_layout_reaches_the_running_mode_once() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    save_strips_as_window(&rig, strip(super::calibration_for_tests(), "COM3", None));
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "same layout: {:?}", rig.log.events());

    let mut layout = super::calibration_for_tests();
    layout["counts"]["top"] = json!(31);
    layout["totalLeds"] = json!(60);
    save_strips_as_window(&rig, strip(layout, "COM3", None));

    wait_until("the layout never reached the mode", || {
        mode_applies(&rig) >= 1
    });
    assert_eq!(
        rig.running().led_calibration.map(|c| c.total_leds),
        Some(60)
    );
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 1, "{:?}", rig.log.events());
}

#[test]
fn a_strips_save_that_moves_only_the_transport_re_applies_nothing() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    save_strips_as_window(&rig, strip(super::calibration_for_tests(), "COM3", None));
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);

    save_strips_as_window(&rig, strip(super::calibration_for_tests(), "COM4", None));

    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

#[test]
fn a_strips_save_that_changes_the_chip_re_applies_the_mode() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    save_strips_as_window(&rig, strip(super::calibration_for_tests(), "COM3", None));
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);

    save_strips_as_window(
        &rig,
        strip(super::calibration_for_tests(), "COM3", Some("sk6812-rgbw")),
    );

    wait_until("the chip never reached the mode", || {
        mode_applies(&rig) >= 1
    });
}

const SECOND_PORT: &str = "COM-B";

fn layout_of(top: u16) -> serde_json::Value {
    let mut layout = super::calibration_for_tests();
    layout["counts"]["top"] = json!(top);
    layout["totalLeds"] = json!(top + 29);
    layout
}

/// Two saved strips, the primary on the rig's port and one on `SECOND_PORT`.
fn two_strips(primary: serde_json::Value, second: serde_json::Value) -> serde_json::Value {
    let mut strips = strip(primary, super::TEST_PORT, None);
    let mut other = strip(second, SECOND_PORT, None);
    other[0]["id"] = json!("strip-2");
    strips
        .as_array_mut()
        .unwrap()
        .push(other.as_array_mut().unwrap().remove(0));
    strips
}

/// Ambilight on two connected strips of 59 and 49 LEDs.
fn running_on_two_strips() -> Rig {
    let rig = Rig::new(RigSetup {
        state: json!({ "ledStrips": two_strips(layout_of(30), layout_of(20)) }),
        ..RigSetup::default()
    });
    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests(SECOND_PORT, true, 0);
    running(&rig, ambilight(), &["usb"]);
    assert_eq!(driven_lengths(&rig), vec![59, 49]);
    rig
}

fn driven_lengths(rig: &Rig) -> Vec<usize> {
    let state = rig.state();
    let owner = state.lock_owner_recovered();
    owner.strips.running().map(|s| s.led_count).collect()
}

/// Only the primary strip's fields were read from a strips save, so an edit of
/// the other one waited for the next mode change.
#[test]
fn a_save_of_the_second_strips_setup_reaches_the_running_mode_once() {
    let rig = running_on_two_strips();

    save_strips_as_window(&rig, two_strips(layout_of(30), layout_of(21)));

    wait_until("the second strip kept its old layout", || {
        driven_lengths(&rig) == [59, 50]
    });
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 1, "{:?}", rig.log.events());

    let mut switched_off = two_strips(layout_of(30), layout_of(21));
    switched_off[1]["enabled"] = json!(false);
    save_strips_as_window(&rig, switched_off);

    wait_until("the strip switched off is still driven", || {
        driven_lengths(&rig) == [59]
    });
}

#[test]
fn a_primary_layout_save_beside_a_second_strip_keeps_the_calibration_fast_path() {
    let rig = running_on_two_strips();
    // Back where it started before the edit settles: the layout is named, and is what runs.
    save_strips_as_window(&rig, two_strips(layout_of(31), layout_of(20)));
    save_strips_as_window(&rig, two_strips(layout_of(30), layout_of(20)));
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());

    save_strips_as_window(&rig, two_strips(layout_of(31), layout_of(20)));

    wait_until("the primary's layout never reached the mode", || {
        driven_lengths(&rig) == [60, 49]
    });
}

#[test]
fn a_save_of_a_second_strip_the_mode_does_not_drive_re_applies_nothing() {
    let rig = running_on_two_strips();
    let mut third = two_strips(layout_of(30), layout_of(20));
    let mut unplugged = strip(layout_of(10), "COM-C", None);
    unplugged[0]["id"] = json!("strip-3");
    third
        .as_array_mut()
        .unwrap()
        .push(unplugged.as_array_mut().unwrap().remove(0));

    save_strips_as_window(&rig, third);

    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

#[test]
fn a_led_layout_save_leaves_a_mode_off_the_strip_alone() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["hue"]);
    let mut layout = super::calibration_for_tests();
    layout["counts"]["top"] = json!(31);
    layout["totalLeds"] = json!(60);
    rig.seed(json!({ "ledCalibration": layout }));

    note_settings_saved(&rig.handle(), ["ledCalibration"]);

    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

/// A reconnecting stream used to refuse the whole re-apply at the Hue gate,
/// so the strip beside it never saw the new setting.
#[test]
fn a_setting_reaches_the_strip_while_hue_reconnects() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb", "hue"]);
    rig.hue.stream_drops();
    rig.seed(json!({ "selectedDisplayId": "DISPLAY2:1920:0" }));

    let result = block_on(refresh_running_with(&rig.handle()))
        .unwrap()
        .expect("a mode is running");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{result:?}");
    assert_eq!(rig.running().display_id.as_deref(), Some("DISPLAY2:1920:0"));
    assert_eq!(
        rig.running().targets,
        Some(vec!["usb".to_string(), "hue".to_string()]),
        "Hue stays in the mode for the stream to rejoin"
    );
}

/// Starts a gamut test the way `start_led_test_pattern` does, minus the display
/// lookup a mock runtime cannot answer.
fn start_test(rig: &Rig) {
    let handle = rig.handle();
    let mut mode = ambilight();
    mode.targets = Some(vec!["usb".to_string()]);
    let result = super::led_test_pattern::apply_and_broadcast(
        &handle,
        mode,
        rig.state().inner(),
        &super::strip_set::resolve_strips(
            &[],
            rig.app.state::<LocalOutputRegistry>().connected_outputs(),
        ),
        rig.app.state::<HueRuntimeStateStore>().inner(),
        rig.app.state::<RuntimeTelemetryState>().inner(),
        rig.app.state::<PreviewSessionState>().inner(),
        Some(TestPatternConfig {
            kind: TestPatternKind::Guide,
            brightness: 0.5,
            speed: TestPatternSpeed::default(),
            display_aspect: 16.0 / 9.0,
        }),
    )
    .unwrap();
    assert_eq!(
        result.mode.kind,
        LightingModeKind::Ambilight,
        "{:?}",
        result.status.code
    );
}

#[test]
fn a_test_pattern_is_left_alone_by_a_refresh_and_never_shown_as_the_mode() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(5), &["usb"]);

    start_test(&rig);
    assert_eq!(
        rig.state().snapshot.read().mode.kind,
        LightingModeKind::Solid,
        "the mirror keeps the mode the test interrupted"
    );
    rig.log.clear();

    block_on(refresh_running_with(&rig.handle())).unwrap();
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
    assert!(rig.worker_running(), "the refresh stopped the test");
}

fn test_prior(rig: &Rig) -> Option<LightingModeConfig> {
    rig.state()
        .runtime
        .lock()
        .unwrap()
        .preview
        .test_prior
        .clone()
}

/// A user's mode change over a running test drops the mode the test's stop
/// would restore, inside the lock the change itself holds — so a Stop that
/// lands after it cannot put the pre-test mode back over the user's choice.
#[test]
fn a_mode_change_over_a_test_drops_the_mode_its_stop_would_restore() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(5), &["usb"]);
    start_test(&rig);
    rig.state().runtime.lock().unwrap().preview.test_prior = Some(solid(5));

    running(&rig, solid(7), &["usb"]);
    assert_eq!(test_prior(&rig), None);
}

#[test]
fn stopping_all_lighting_over_a_test_drops_the_mode_its_stop_would_restore() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(5), &["usb"]);
    start_test(&rig);
    rig.state().runtime.lock().unwrap().preview.test_prior = Some(solid(5));

    super::transition::stop_lighting_blocking(&rig.handle()).unwrap();
    assert_eq!(test_prior(&rig), None);
}

/// `start_test` plus the prior the real start records from the running mode.
fn start_test_over_running(rig: &Rig) {
    let prior = rig.running();
    start_test(rig);
    rig.state().runtime.lock().unwrap().preview.test_prior = Some(prior);
}

fn stop_test(rig: &Rig) -> super::LedTestPatternResult {
    block_on(super::led_test_pattern::stop_led_test_pattern(rig.handle()))
        .expect("the stop answers")
}

fn retune(rig: &Rig, tuning: super::tuning::LightingTuning) -> String {
    block_on(super::tuning::retune_lighting(rig.handle(), tuning))
        .expect("retune resolves")
        .status
        .code
}

/// A retune reaches the outputs and the store, never the running mode's copy
/// the test records as its prior: the stop restores what the store holds.
#[test]
fn a_test_stop_brings_back_the_colour_and_brightness_retuned_before_it() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(5), &["usb"]);
    let blue = SolidColorPayload {
        r: 0,
        g: 0,
        b: 200,
        brightness: 0.3,
        kelvin: None,
    };
    let tuning = super::tuning::LightingTuning {
        solid: Some(blue),
        ..Default::default()
    };
    assert_eq!(retune(&rig, tuning), "RETUNE_APPLIED");
    start_test_over_running(&rig);

    stop_test(&rig);

    let restored = rig.running().solid.expect("Solid is back");
    assert_eq!((restored.r, restored.b), (0, 200));
    assert_eq!(restored.brightness, 0.3);
    let snapshot = rig.state().snapshot.read();
    assert_eq!(snapshot.brightness, 0.3);
    assert_eq!(snapshot.mode.solid.map(|solid| solid.b), Some(200));
}

/// The user's choice superseded the test and dropped its prior; the test's
/// own stop still comes (LED Setup's dispose, a Flash's timer) and must not
/// apply Off around the transaction.
#[test]
fn a_stop_with_no_test_running_leaves_the_running_mode_alone() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(5), &["usb"]);
    start_test_over_running(&rig);
    running(&rig, solid(7), &["usb"]);

    let answer = stop_test(&rig);

    assert_eq!(answer.status.code, "LED_TEST_PATTERN_STOPPED");
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
    assert_eq!(rig.running().solid.map(|solid| solid.r), Some(7));
    assert_eq!(
        rig.state().snapshot.read().mode.kind,
        LightingModeKind::Solid
    );
}

/// The restore is the end of a transaction for retunes: what runs takes them.
#[test]
fn retunes_reach_the_mode_a_test_stop_brought_back() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(), &["usb"]);
    start_test_over_running(&rig);
    stop_test(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);

    let tuning = super::tuning::LightingTuning {
        ambilight: Some(AmbilightPayload {
            brightness: 0.4,
            ..AmbilightPayload::default()
        }),
        ..Default::default()
    };
    assert_eq!(retune(&rig, tuning), "RETUNE_APPLIED");
    assert_eq!(rig.state().tuning.accepting_brightness(), Some(0.4));
}

/// The twin draws the layout the strip runs, so a layout being tested before
/// it is saved shows as the strip shows it — not the saved one beside it.
#[test]
fn the_twin_draws_the_layout_the_running_mode_uses_not_the_saved_one() {
    let rig = Rig::new(RigSetup::default());
    let session = rig.app.state::<PreviewSessionState>();
    session.open_for_test("display-1", "led-twin-overlay-1", "led-control-popup-1");
    session.subscribe_for_test("led-twin-overlay-1", tauri::ipc::Channel::new(|_| Ok(())));

    let mut unsaved = super::calibration_for_tests();
    unsaved["counts"]["top"] = json!(32);
    unsaved["totalLeds"] = json!(61);
    let mut mode = ambilight();
    mode.targets = Some(vec!["usb".to_string()]);
    mode.led_calibration = Some(serde_json::from_value(unsaved).unwrap());
    super::led_test_pattern::apply_and_broadcast(
        &rig.handle(),
        mode,
        rig.state().inner(),
        &super::strip_set::resolve_strips(
            &[],
            rig.app.state::<LocalOutputRegistry>().connected_outputs(),
        ),
        rig.app.state::<HueRuntimeStateStore>().inner(),
        rig.app.state::<RuntimeTelemetryState>().inner(),
        session.inner(),
        Some(TestPatternConfig {
            kind: TestPatternKind::Guide,
            brightness: 0.5,
            speed: TestPatternSpeed::default(),
            display_aspect: 16.0 / 9.0,
        }),
    )
    .unwrap();

    let layout = session
        .twin_layout_for_test()
        .expect("a subscribed twin has a layout");
    assert_eq!(layout.leds.map(|leds| leds.total_leds), Some(61));
}

// ---------------------------------------------------------------------------
// Coded refusals
// ---------------------------------------------------------------------------

#[test]
fn an_unknown_target_is_a_coded_refusal_and_nothing_is_recorded() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &["usb"]);
    let written_before = rig.written_keys().len();

    let result = apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Ambilight)),
            Some(&["usb", "hdmi"]),
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_INVALID_REQUEST");
    assert!(
        result
            .status
            .details
            .as_deref()
            .unwrap_or_default()
            .contains("hdmi"),
        "{:?}",
        result.status
    );
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
    assert_eq!(rig.written_keys().len(), written_before);
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    // The intent was not touched either: the next plain choice still runs on USB.
    let next = apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Ambilight)),
            None,
        ),
    );
    assert_eq!(next.snapshot.active_targets, vec![OutputTarget::Usb]);
}

#[test]
fn a_saved_calibration_that_does_not_add_up_refuses_the_start_and_keeps_what_runs() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &["usb"]);
    let mut broken = super::calibration_for_tests();
    broken["totalLeds"] = json!(60);
    rig.seed(json!({ "ledCalibration": broken }));

    let result = apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Ambilight)),
            None,
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert_eq!(
        result
            .outcome
            .apply_status
            .as_ref()
            .map(|s| s.code.as_str()),
        Some("LIGHTING_MODE_INVALID_CONFIG")
    );
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    assert!(!rig.worker_running());
}

/// An effect chosen in a window is saved with its payload, and the tray's
/// Effect item — which sends the kind alone — brings back that same effect.
#[test]
fn an_effect_is_saved_and_the_tray_brings_the_same_one_back() {
    let rig = Rig::new(RigSetup::default());
    let breathe = super::EffectPayload {
        id: super::config::EffectId::Breathe,
        speed: 0.8,
        brightness: 0.6,
        ..super::config::DEFAULT_EFFECT
    };
    running(
        &rig,
        LightingModeConfig {
            kind: LightingModeKind::Effect,
            effect: Some(breathe.clone()),
            ..LightingModeConfig::default()
        },
        &["usb"],
    );
    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved["kind"], json!("effect"));
    assert_eq!(saved["effect"]["id"], json!("breathe"));

    apply(&rig, tray_request(TrayLighting::Off));
    let result = apply(&rig, tray_request(TrayLighting::Effect));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Effect);
    assert_eq!(result.snapshot.mode.effect, Some(breathe));
}

fn sunrise_started(at: u64) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(super::EffectPayload {
            id: super::config::EffectId::Sunrise,
            duration_minutes: Some(30),
            started_at_ms: Some(at),
            ..super::config::DEFAULT_EFFECT
        }),
        ..LightingModeConfig::default()
    }
}

fn running_start(result: &ApplyOutputsResult) -> u64 {
    result
        .snapshot
        .mode
        .effect
        .as_ref()
        .and_then(|effect| effect.started_at_ms)
        .expect("a stamped sunrise")
}

/// Off at night, Effect in the morning: the sunrise starts over, not at the
/// daylight it had reached.
#[test]
fn choosing_a_sunrise_again_starts_it_over() {
    let rig = Rig::new(RigSetup::default());
    let an_hour_ago = super::config::unix_ms_now() - 3_600_000;
    running(&rig, sunrise_started(an_hour_ago), &["usb"]);
    apply(&rig, tray_request(TrayLighting::Off));

    let before = super::config::unix_ms_now();
    let again = apply(&rig, tray_request(TrayLighting::Effect));
    assert!(running_start(&again) >= before, "{again:?}");
    let saved = rig.saved("lightingMode").expect("saved");
    assert_eq!(saved["effect"]["startedAtMs"], json!(running_start(&again)));
}

/// A launch restore resumes the sunrise from its saved start.
#[test]
fn a_launch_carries_a_sunrise_on_from_its_saved_start() {
    let rig = Rig::new(RigSetup::default());
    let an_hour_ago = super::config::unix_ms_now() - 3_600_000;
    rig.seed(
        json!({ "lightingMode": serde_json::to_value(sunrise_started(an_hour_ago)).unwrap() }),
    );

    let boot = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(
        boot.snapshot.mode.kind,
        LightingModeKind::Effect,
        "{boot:?}"
    );
    assert_eq!(running_start(&boot), an_hour_ago);
}

/// A retune that names a sunrise without its start keeps the running one.
#[test]
fn a_retune_without_the_start_keeps_the_running_sunrise() {
    let rig = Rig::new(RigSetup::default());
    running(
        &rig,
        sunrise_started(super::config::unix_ms_now()),
        &["usb"],
    );
    let start = running_start(&apply(&rig, request(LightingOrigin::User, None, None)));

    let mut longer = sunrise_started(0).effect.unwrap();
    longer.started_at_ms = None;
    longer.duration_minutes = Some(45);
    block_on(super::tuning::retune_lighting(
        rig.handle(),
        super::tuning::LightingTuning {
            effect: Some(longer),
            ..Default::default()
        },
    ))
    .expect("retunes");
    let tuned = rig.state().tuning.stored().effect.expect("stored");
    assert_eq!(tuned.started_at_ms, Some(start));
    assert_eq!(tuned.duration_minutes, Some(45));
}

/// Nothing stored this session (a launch that restored another mode): the
/// saved sunrise is what the tray's Effect brings back, and it starts over too.
#[test]
fn a_saved_sunrise_the_tray_brings_back_starts_over() {
    let rig = Rig::new(RigSetup::default());
    let an_hour_ago = super::config::unix_ms_now() - 3_600_000;
    let mut saved = serde_json::to_value(sunrise_started(an_hour_ago)).unwrap();
    saved["kind"] = json!("off");
    rig.seed(json!({ "lightingMode": saved }));

    let before = super::config::unix_ms_now();
    let chosen = apply(&rig, tray_request(TrayLighting::Effect));
    assert_eq!(
        chosen.snapshot.mode.kind,
        LightingModeKind::Effect,
        "{chosen:?}"
    );
    assert!(running_start(&chosen) >= before);
}

// -----------------------------------------------------------------------
// A dead capture or worker, and the choice that starts it again
// -----------------------------------------------------------------------

/// Ambilight running on a pushed capture, with the slot of every capture opened since.
fn running_on_pushed_capture() -> (Rig, Arc<Mutex<Vec<Arc<LatestFrame>>>>) {
    running_on_pushed_capture_to(&["usb"])
}

fn running_on_pushed_capture_to(targets: &[&str]) -> (Rig, Arc<Mutex<Vec<Arc<LatestFrame>>>>) {
    let rig = Rig::new(RigSetup::default());
    let opened: Arc<Mutex<Vec<Arc<LatestFrame>>>> = Arc::default();
    let slots = Arc::clone(&opened);
    rig.capture_from(move || {
        let source = PushSource::holding(CapturedFrame::new(2, 2, vec![[10, 20, 30]; 4]));
        slots.lock().unwrap().push(Arc::clone(&source.slot));
        Box::new(source)
    });
    running(&rig, ambilight(), targets);
    assert_eq!(opened.lock().unwrap().len(), 1);
    (rig, opened)
}

fn again(origin: LightingOrigin) -> ApplyOutputsRequest {
    request(origin, Some(kind_only(LightingModeKind::Ambilight)), None)
}

fn fail_last(opened: &Mutex<Vec<Arc<LatestFrame>>>) {
    let opened = opened.lock().unwrap();
    opened
        .last()
        .unwrap()
        .fail(AmbilightCaptureError::FrameUnavailable);
}

#[test]
fn choosing_the_running_mode_again_restarts_a_capture_that_died() {
    let (rig, opened) = running_on_pushed_capture();
    apply(&rig, again(LightingOrigin::Popup));
    assert_eq!(
        opened.lock().unwrap().len(),
        1,
        "a live capture was reopened"
    );

    for (restarts, origin) in [(1, LightingOrigin::User), (2, LightingOrigin::Popup)] {
        fail_last(&opened);
        let chosen = apply(&rig, again(origin));
        assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
        assert_eq!(opened.lock().unwrap().len(), 1 + restarts);
        assert!(!rig.state().worker_dead());
    }
}

#[test]
fn a_dead_capture_is_restarted_by_nothing_but_the_users_choice() {
    let (rig, opened) = running_on_pushed_capture();
    fail_last(&opened);

    // A setting saved, an output re-chosen, a nudge: none of them asks for the mode again.
    block_on(refresh_running_with(&rig.handle())).expect("refreshes");
    apply(&rig, request(LightingOrigin::User, None, Some(&["usb"])));
    block_on(super::tuning::retune_lighting(
        rig.handle(),
        super::tuning::LightingTuning {
            ambilight: ambilight().ambilight,
            ..Default::default()
        },
    ))
    .expect("retunes");

    assert_eq!(opened.lock().unwrap().len(), 1);
    assert!(rig.state().worker_dead());
}

/// Ambilight over a scripted screen, through the production path.
fn running_on_a_screen() -> (Rig, Arc<ScriptedCapture>, Arc<LatestFrame>) {
    let rig = Rig::new(RigSetup::default());
    let screen = rig.push_frames(|| CapturedFrame::new(2, 2, vec![[200; 3]; 4]));
    running(&rig, ambilight(), &["usb"]);
    let slot = worker_slot(&rig);
    (rig, screen, slot)
}

/// The slot is made with the worker, so the same one is the same worker.
fn worker_slot(rig: &Rig) -> Arc<LatestFrame> {
    let state = rig.state();
    let owner = state.lock_owner_recovered();
    let worker = owner.worker.as_ref().expect("a worker runs");
    Arc::clone(worker.frame_signal.as_ref().expect("a pushed capture"))
}

#[test]
fn choosing_the_captured_display_again_restarts_a_capture_that_died() {
    let (rig, screen, slot) = running_on_a_screen();
    let choose_again = || {
        choose_display(&rig, Some("DISPLAY1:0:0"));
        wait_until("the refresh did not end", || {
            rig.state().tuning.is_current()
        });
    };
    choose_again();
    wait_until("the capture did not move", || screen.asked().len() == 2);
    choose_again();
    assert_eq!(screen.asked().len(), 2, "a live capture was reopened");

    // One that nothing but the user brings back.
    screen
        .newest_session()
        .fail(AmbilightCaptureError::InvalidFrame(
            "AMBILIGHT_CAPTURE_STOPPED_BY_USER",
        ));
    choose_again();
    wait_until("the capture was not reopened", || screen.asked().len() == 3);
    wait_until("no picture came", || !slot.failed());
    assert!(
        Arc::ptr_eq(&slot, &worker_slot(&rig)),
        "the worker was rebuilt"
    );
}

#[test]
fn choosing_another_display_moves_a_running_capture() {
    let (rig, screen, slot) = running_on_a_screen();
    let captured = |rig: &Rig| rig.state().snapshot.read().mode.display_id;
    let opened = || screen.asked().pop().expect("an open").0;

    for display in [Some("DISPLAY2:1920:0"), None] {
        choose_display(&rig, display);
        let target = CaptureTarget::Saved(display.map(str::to_string));
        wait_until("the capture did not move", || opened() == target);
        wait_until("the mode names another display", || {
            captured(&rig).as_deref() == display
        });
    }
    assert_eq!(screen.asked().len(), 3);
    wait_until("the captures before it are still open", || {
        screen.running() == 1
    });
    assert!(
        Arc::ptr_eq(&slot, &worker_slot(&rig)),
        "the worker was rebuilt"
    );
}

/// 1.5.4 saved the physical position, which on macOS matches nothing a capture is opened by.
#[test]
fn a_saved_display_found_under_its_new_id_moves_a_running_capture() {
    let (rig, screen, slot) = running_on_a_screen();
    rig.seed(json!({ "selectedDisplayId": "TV:3024:0" }));
    let display = |id: &str, label: &str, x, is_primary| DisplayInfoPayload {
        id: id.into(),
        label: label.into(),
        built_in: false,
        width: 3840,
        height: 2160,
        x,
        y: 0,
        scale_factor: 2.0,
        is_primary,
    };
    rig.handle().manage(TestDisplays::new(vec![
        display("Desk:0:0", "Desk", 0, true),
        display("TV:1512:0", "TV", 3024, false),
    ]));

    block_on(get_displays(rig.handle())).expect("the list resolves");

    let target = CaptureTarget::Saved(Some("TV:1512:0".into()));
    wait_until("the capture did not move", || {
        screen.asked().last().is_some_and(|asked| asked.0 == target)
    });
    assert_eq!(screen.asked().len(), 2);
    assert!(
        Arc::ptr_eq(&slot, &worker_slot(&rig)),
        "the worker was rebuilt"
    );
}

/// LED Setup's pick, with two displays connected.
fn choose_display(rig: &Rig, id: Option<&str>) {
    let display = |id: &str, is_primary| DisplayInfoPayload {
        id: id.into(),
        label: id.into(),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary,
    };
    rig.handle().manage(TestDisplays::new(vec![
        display("DISPLAY1:0:0", true),
        display("DISPLAY2:1920:0", false),
    ]));
    let chosen = block_on(choose_capture_display(rig.handle(), id.map(str::to_string)))
        .expect("the choice is saved");
    assert_eq!(chosen.status.code, "CAPTURE_DISPLAY_SAVED");
}

#[test]
fn the_trays_running_mode_restarts_a_dead_capture_and_is_otherwise_no_choice() {
    let (rig, opened) = running_on_pushed_capture();
    rerun_tray_lighting(&rig.handle(), TrayLighting::Ambilight);
    std::thread::sleep(Duration::from_millis(100));
    assert!(rig.state().snapshot.read().last_outcome.unwrap().origin == LightingOrigin::User);

    fail_last(&opened);
    rerun_tray_lighting(&rig.handle(), TrayLighting::Ambilight);
    wait_until("the capture was not reopened", || {
        opened.lock().unwrap().len() == 2
    });
}

/// Ambilight whose worker is gone, over a capture that would work for the next one.
fn running_a_worker_that_panicked(targets: &[&str], scene: Option<ScenePlay>) -> Rig {
    let rig = Rig::new(RigSetup::default());
    breaks_after_the_first_frame(&rig);
    let started = apply(
        &rig,
        ApplyOutputsRequest {
            scene,
            ..request(LightingOrigin::User, Some(ambilight()), Some(targets))
        },
    );
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
    wait_until("the worker did not stop", || rig.state().worker_dead());
    has_a_still_screen(&rig);
    rig
}

fn breaks_after_the_first_frame(rig: &Rig) {
    rig.capture_from(|| {
        Box::new(ServesOnce::new(
            CapturedFrame::new(2, 2, vec![[10, 20, 30]; 4]),
            || panic!("frame source broke mid-run"),
        ))
    });
}

fn has_a_still_screen(rig: &Rig) {
    rig.capture_from(|| {
        Box::new(PushSource::holding(CapturedFrame::new(
            2,
            2,
            vec![[10, 20, 30]; 4],
        )))
    });
}

#[test]
fn choosing_the_running_mode_again_restarts_a_worker_that_panicked() {
    let rig = running_a_worker_that_panicked(&["usb"], None);

    let chosen = apply(&rig, again(LightingOrigin::User));

    assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
    assert!(!rig.state().worker_dead());
}

/// The list says it of every light the worker wrote, and Try again on any of them is that choice.
#[test]
fn a_light_whose_worker_panicked_says_so_and_a_try_brings_it_back() {
    for (targets, id) in [(["usb"], "strip-1"), (["hue"], "hue")] {
        let scene = ScenePlay { level: Some(0.25) };
        let rig = running_a_worker_that_panicked(&targets, Some(scene));
        let levels = || {
            let snapshot = rig.state().snapshot.read();
            (snapshot.mode.level, snapshot.brightness)
        };
        let before = levels();
        assert_eq!(before.0, Some(0.25));
        rig.app.manage(crate::lights::LightsState::default());
        rig.seed(json!({ "lastOutputTargets": targets, "lastSuccessfulPort": PORT }));
        let says = || {
            let list = json!(crate::lights::list::snapshot(&rig.handle()));
            let rows = list["lights"].as_array().unwrap().iter();
            let mut row = rows.filter(|row| row["id"] == id);
            let row = row.next().unwrap();
            format!("{} {} {}", row["state"], row["reason"], row["detail"])
        };
        let stopped = r#""blocked" "fault" "LIGHTING_WORKER_STOPPED""#;
        wait_until("the row says it", || says() == stopped);

        let answer = block_on(crate::lights::retry_light(rig.handle(), id.to_string()));
        assert_eq!(answer.status.code, "LIGHT_RETRYING");
        wait_until("it is lit again", || says() == r#""lit" null null"#);
        assert!(!rig.state().worker_dead());
        assert_eq!(levels(), before, "the scene's level, and the user's own");
    }
}

/// The snapshot says Off, and a try answered that the light is tried again and did nothing.
#[test]
fn a_try_starts_a_picture_whose_worker_panicked_over_off_again() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lastOutputTargets": ["usb"], "lastSuccessfulPort": PORT }),
        ..RigSetup::default()
    });
    rig.app.manage(crate::lights::LightsState::default());
    breaks_after_the_first_frame(&rig);
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    wait_until("the worker did not stop", || rig.state().worker_dead());
    let says = || json!(crate::lights::list::snapshot(&rig.handle()))["lights"][0].clone();
    wait_until("the row says it", || {
        says()["detail"] == "LIGHTING_WORKER_STOPPED"
    });
    has_a_still_screen(&rig);

    let answer = block_on(crate::lights::retry_light(
        rig.handle(),
        "strip-1".to_string(),
    ));

    assert_eq!(answer.status.code, "LIGHT_RETRYING");
    wait_until("it is lit again", || says()["state"] == "lit");
    assert!(rig.state().scene_active() && !rig.state().worker_dead());
    assert_eq!(rig.state().snapshot.read().mode.kind, LightingModeKind::Off);
}

/// Start again and Reconnect on the Hue page: a new stream over a dead worker would stay dark.
#[test]
fn a_hue_restart_restarts_a_dead_capture_and_leaves_a_live_one() {
    let (rig, opened) = running_on_pushed_capture_to(&["usb", "hue"]);
    let restarted = block_on(restart_hue_with(&rig.handle())).expect("restarts");
    assert_eq!(restarted.status.code, "OUTPUTS_APPLIED", "{restarted:?}");
    assert_eq!(rig.log.events(), vec!["hue:restart"]);
    assert_eq!(
        opened.lock().unwrap().len(),
        1,
        "a live capture was reopened"
    );

    fail_last(&opened);
    let restarted = block_on(restart_hue_with(&rig.handle())).expect("restarts");

    assert_eq!(restarted.status.code, "OUTPUTS_APPLIED", "{restarted:?}");
    assert_eq!(opened.lock().unwrap().len(), 2);
    assert!(!rig.state().worker_dead());
}

#[test]
fn a_hue_restart_restarts_a_worker_that_panicked() {
    let rig = running_a_worker_that_panicked(&["hue"], None);

    let restarted = block_on(restart_hue_with(&rig.handle())).expect("restarts");

    assert_eq!(restarted.status.code, "OUTPUTS_APPLIED", "{restarted:?}");
    assert!(!rig.state().worker_dead());
}

// -----------------------------------------------------------------------
// A strip that comes back beside, or under, the one that lights
// -----------------------------------------------------------------------

/// Ambilight on the primary alone, with the second strip saved and not connected.
fn running_on_the_first_of_two() -> Rig {
    let rig = Rig::new(RigSetup {
        state: json!({ "ledStrips": two_strips(layout_of(30), layout_of(20)) }),
        ..RigSetup::default()
    });
    running(&rig, ambilight(), &["usb"]);
    assert_eq!(driven_lengths(&rig), vec![59]);
    rig
}

/// The registry's half of a connect, without telling the lighting.
fn plug_in_second(rig: &Rig) -> UsbOutputPlan {
    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests(SECOND_PORT, true, 0);
    UsbOutputPlan::Serial(SECOND_PORT.to_string())
}

#[test]
fn a_second_strip_joins_without_reopening_the_first() {
    let rig = running_on_the_first_of_two();
    let saved = rig.written_keys();

    let second = plug_in_second(&rig);
    output_connected(&rig.handle(), &second, ConnectedBy::User);

    wait_until("the second strip never joined", || {
        driven_lengths(&rig) == [59, 49]
    });
    assert!(rig.log.forgotten().is_empty(), "a session was closed");
    assert_eq!(rig.written_keys(), saved, "a join saves nothing");
}

/// A strip the run would not drive restarts nothing: one that already runs, or one no strip names.
#[test]
fn a_connect_that_adds_nothing_leaves_the_run_alone() {
    let rig = running_on_two_strips();
    let stray = UsbOutputPlan::Serial("COM-Z".to_string());
    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests("COM-Z", true, 0);

    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(SECOND_PORT.into()),
        ConnectedBy::User,
    );
    output_connected(&rig.handle(), &stray, ConnectedBy::User);

    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

#[test]
fn a_replug_clears_a_strip_that_did_not_start() {
    let rig = running_on_two_strips();
    {
        let state = rig.state();
        let mut owner = state.lock_owner_recovered();
        let run: Vec<ActiveStrip> = owner.strips.running().cloned().collect();
        owner.strips = StripRecords::of(
            run.into_iter()
                .zip([StripState::Running, StripState::Refused])
                .collect(),
        );
    }
    // A plain refresh keeps it out: opening a port that just refused resets its board for nothing.
    block_on(refresh_running_with(&rig.handle())).expect("refreshes");
    assert_eq!(driven_lengths(&rig), vec![59]);

    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(SECOND_PORT.into()),
        ConnectedBy::User,
    );

    wait_until("the strip never came back", || {
        driven_lengths(&rig) == [59, 49]
    });
}

/// The connect's own turn can be overtaken by a choice; that choice then plans with the strip, though
/// it names the mode and the outputs that already run.
#[test]
fn choosing_the_running_mode_again_takes_in_a_strip_that_came_since() {
    let rig = running_on_the_first_of_two();
    plug_in_second(&rig);

    apply(&rig, again(LightingOrigin::Popup));

    assert_eq!(driven_lengths(&rig), vec![59, 49]);
}

#[test]
fn a_second_strip_that_binds_during_a_scene_joins_once_the_scene_ends() {
    let rig = running_on_the_first_of_two();
    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();

    let second = plug_in_second(&rig);
    output_connected(&rig.handle(), &second, ConnectedBy::User);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(driven_lengths(&rig), vec![59], "the scene keeps its strip");
    assert!(rig.state().scene_active());

    stop_scene_lighting(&rig.handle()).unwrap();

    wait_until("the second strip never joined after the scene", || {
        driven_lengths(&rig) == [59, 49]
    });
}

fn run_test_pattern(rig: &Rig) {
    let prior = rig.running();
    start_test(rig);
    rig.state().lock_owner_recovered().preview.test_prior = Some(prior);
}

#[test]
fn a_second_strip_that_binds_during_a_test_pattern_joins_once_it_stops() {
    let rig = running_on_the_first_of_two();
    run_test_pattern(&rig);

    let second = plug_in_second(&rig);
    output_connected(&rig.handle(), &second, ConnectedBy::User);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(driven_lengths(&rig), vec![59], "the test keeps its strip");

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    wait_until("the second strip never joined after the test", || {
        driven_lengths(&rig) == [59, 49]
    });
}

/// It used to run with the unplugged primary's layout, chip and colour order.
#[test]
fn the_remaining_strip_uses_its_own_layout() {
    let mut strips = two_strips(layout_of(30), layout_of(20));
    strips[1]["hardware"] =
        json!({ "chipType": "sk6812-rgbw", "firmwareProfile": "adalight", "colorOrder": "rgb" });
    let rig = Rig::new(RigSetup {
        state: json!({ "ledStrips": strips }),
        ..RigSetup::default()
    });
    plug_in_second(&rig);
    running(&rig, ambilight(), &["usb"]);
    let own: Vec<ActiveStrip> = {
        let state = rig.state();
        let owner = state.lock_owner_recovered();
        owner.strips.running().skip(1).cloned().collect()
    };
    assert_eq!(own.len(), 1);

    rig.set_serial_connected(false);
    crate::commands::device_connection::follow_lost_ports(
        &rig.handle(),
        &[super::TEST_PORT.to_string()],
        true,
    );

    let remaining = || -> Vec<ActiveStrip> {
        let state = rig.state();
        let owner = state.lock_owner_recovered();
        owner.strips.running().cloned().collect()
    };
    wait_until("the mode never moved onto the remaining strip", || {
        remaining() == own
    });

    // The restore after a test pattern applies the mode by another door.
    run_test_pattern(&rig);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(remaining(), own);
}

// -----------------------------------------------------------------------
// The output delay, which most senders do not name
// -----------------------------------------------------------------------

fn retune_ambilight(rig: &Rig, brightness: f32, output_delay_ms: Option<u16>) {
    let tuned = block_on(super::tuning::retune_lighting(
        rig.handle(),
        super::tuning::LightingTuning {
            ambilight: Some(AmbilightPayload {
                brightness,
                output_delay_ms,
                ..AmbilightPayload::default()
            }),
            ..Default::default()
        },
    ))
    .expect("retunes");
    assert_eq!(tuned.status.code, "RETUNE_APPLIED");
}

/// What runs, what the windows are shown and, once the drag has settled, what is saved.
fn assert_delay(rig: &Rig, expected: Option<u16>) {
    let stored = rig.state().tuning.stored().ambilight.expect("stored");
    assert_eq!(stored.output_delay_ms, expected, "stored");
    let shown = rig.state().snapshot.read().mode.ambilight.expect("shown");
    assert_eq!(shown.output_delay_ms, expected, "shown");
    let brightness = f64::from(stored.brightness);
    wait_until("the payload was not saved", || {
        rig.saved("lightingMode").is_some_and(|mode| {
            mode["ambilight"]["brightness"]
                .as_f64()
                .is_some_and(|saved| (saved - brightness).abs() < 1e-6)
        })
    });
    let saved = rig.saved("lightingMode").unwrap()["ambilight"]
        .get("outputDelayMs")
        .and_then(serde_json::Value::as_u64);
    assert_eq!(saved, expected.map(u64::from), "saved");
}

#[test]
fn a_sender_that_does_not_name_the_output_delay_keeps_it() {
    let (rig, _opened) = running_on_pushed_capture();
    retune_ambilight(&rig, 0.9, Some(120));
    assert_delay(&rig, Some(120));

    retune_ambilight(&rig, 0.8, None);
    assert_delay(&rig, Some(120));

    // A scene, or a mode pressed in a window: Ambilight with a look and no delay.
    let mut scene = ambilight();
    scene.ambilight.as_mut().unwrap().brightness = 0.7;
    apply(&rig, request(LightingOrigin::User, Some(scene), None));
    assert_delay(&rig, Some(120));

    retune_ambilight(&rig, 0.6, Some(0));
    assert_delay(&rig, Some(0));
    retune_ambilight(&rig, 0.5, None);
    assert_delay(&rig, Some(0));
}

#[test]
fn the_first_choice_of_a_session_keeps_the_saved_output_delay() {
    let rig = Rig::new(RigSetup::default());
    rig.capture_from(|| {
        Box::new(PushSource::holding(CapturedFrame::new(
            2,
            2,
            vec![[10, 20, 30]; 4],
        )))
    });
    rig.seed(json!({ "lightingMode": {
        "kind": "off", "ambilight": { "brightness": 0.4, "outputDelayMs": 90 }
    } }));

    running(&rig, ambilight(), &["usb"]);

    assert_delay(&rig, Some(90));
}

/// The saved state is copied whole to be read, and a drag retunes 20 times a second.
#[test]
fn the_saved_output_delay_is_asked_for_only_while_nothing_is_stored() {
    let cell = super::tuning::TuningCell::default();
    let named = || AmbilightPayload {
        output_delay_ms: Some(90),
        ..AmbilightPayload::default()
    };
    let mut first = AmbilightPayload::default();
    cell.recall_delay(&mut first, || Some(named()));
    assert_eq!(first.output_delay_ms, Some(90));

    cell.store(None, Some(&AmbilightPayload::default()), None, None, None);
    let mut second = AmbilightPayload::default();
    cell.recall_delay(&mut second, || panic!("the saved state was read"));
    assert_eq!(second.output_delay_ms, None);
}

// -----------------------------------------------------------------------
// A strip's saved speed
// -----------------------------------------------------------------------

fn fast_adalight(port: &str, baud: u32) -> serde_json::Value {
    let mut strips = strip(super::calibration_for_tests(), port, None);
    strips[0]["hardware"] = json!({ "firmwareProfile": "adalight", "serialBaud": baud });
    strips
}

/// The mode does not drive the strip, so what the strip is sent at is nothing to restart for.
#[test]
fn a_strip_with_a_speed_plugged_in_beside_a_mode_on_hue_alone_restarts_nothing() {
    let (rig, opened) = running_on_pushed_capture_to(&["hue"]);
    rig.seed(json!({ "ledStrips": fast_adalight("COM9", 500_000) }));
    // The strip's profile and layout reach the mode whether or not it is there.
    block_on(refresh_running_with(&rig.handle())).expect("refreshes");
    let before = opened.lock().unwrap().len();

    rig.app
        .state::<LocalOutputRegistry>()
        .set_serial_for_tests("COM9", true, 0);
    block_on(refresh_running_with(&rig.handle())).expect("refreshes");

    assert_eq!(rig.running().serial_baud(), 500_000, "the mode carries it");
    assert_eq!(opened.lock().unwrap().len(), before);
}

#[test]
fn a_changed_speed_re_applies_the_mode_on_that_strip() {
    let (rig, opened) = running_on_pushed_capture();
    save_strips_as_window(&rig, fast_adalight(PORT, 115_200));
    wait_until("the profile never reached the mode", || {
        rig.running().firmware_profile.is_some() && rig.state().tuning.is_current()
    });
    let before = opened.lock().unwrap().len();

    save_strips_as_window(&rig, fast_adalight(PORT, 500_000));

    wait_until("the speed never reached the mode", || {
        rig.running().serial_baud() == 500_000 && opened.lock().unwrap().len() == before + 1
    });
}

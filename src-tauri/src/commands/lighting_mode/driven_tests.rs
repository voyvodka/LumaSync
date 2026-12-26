//! A mode with a light that has a thread of its own, and no output named, or none that is there. Each
//! case is run without such a light too: what is said of it there is how it was before there were any.

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn};
use tauri::Manager;

use super::app_light_life_tests::{ambilight, boot, kind_only, scenes, solid, starts, strip_comes};
use super::gone_output_tests::away_changes;
use super::led_test_pattern::{
    start_led_test_pattern, stop_led_test_pattern, LedTestPatternResult,
};
use super::outputs::{
    apply_outputs_with, drop_local_output, follow_saved_strips, has_something_to_light,
    refresh_running_with, release_hue_with, restart_hue_with, AppLighting, ApplyOutputsRequest,
    ApplyOutputsResult, Gone, LightingOrigin,
};
use super::preview_scene::{start_scene_queued, stop_scene_lighting, SceneLighting};
use super::snapshot::{HueLeftOutReason, OutputTarget, UsbHeldOutReason};
use super::test_support::{let_the_worker_run, Rig, RigSetup, PORT};
use super::tuning::{retune_lighting, LightingTuning};
use super::{blink_strip, LightingModeConfig, LightingModeKind};
use crate::app_light::saved::AppLight;
use crate::app_light::watch::AppLights;
use crate::away::AwayWatch;
use crate::commands::ambilight_capture::supervised::StartedBy;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::preview::SceneKind;
use crate::test_wait::wait_until;

use LightingModeKind::{Ambilight, Effect, Off, Solid};
use OutputTarget::{Hue, Usb};

const LAMP: &str = "lamp";

/// `lamp`: a light with a thread of its own is there, and on.
fn rig_with(lamp: bool, setup: RigSetup) -> Rig {
    let rig = Rig::new(setup);
    if lamp {
        turn_lamp(&rig, true);
    }
    rig
}

fn rig(lamp: bool) -> Rig {
    rig_with(lamp, RigSetup::default())
}

fn turn_lamp(rig: &Rig, on: bool) {
    rig.state().outputs.driven.put_for_tests(LAMP, on);
}

fn mode_of(kind: LightingModeKind) -> LightingModeConfig {
    match kind {
        Solid => solid(40, 1.0),
        Ambilight => ambilight(1.0),
        _ => kind_only(kind),
    }
}

fn asks(mode: Option<LightingModeConfig>, targets: Option<&[&str]>) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn choose(rig: &Rig, kind: LightingModeKind, targets: &[&str]) -> ApplyOutputsResult {
    let request = asks(Some(mode_of(kind)), Some(targets));
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap()
}

/// `kind` runs on `targets`, with whatever light is on beside them.
fn running(rig: &Rig, kind: LightingModeKind, targets: &[&str]) {
    let result = choose(rig, kind, targets);
    assert_eq!(result.status.code, "OUTPUTS_APPLIED", "setup: {result:?}");
    rig.log.clear();
}

fn switches(rig: &Rig, id: &str, on: bool) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        lights: Some([(id.to_string(), on)].into()),
        ..asks(None, None)
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap()
}

fn unplug(rig: &Rig) -> Option<ApplyOutputsResult> {
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap()
}

fn refused(rig: &Rig) -> Option<ApplyOutputsResult> {
    block_on(drop_local_output(&rig.handle(), Gone::Refused)).unwrap()
}

/// The mode runs on the lamp alone, and nothing was sent to the strip that is there.
fn assert_on_the_lamp_alone(rig: &Rig, kind: LightingModeKind) {
    let running = rig.running();
    assert_eq!(running.kind, kind);
    assert!(running.with_lights);
    let shown = rig.state().snapshot.read();
    assert!(shown.active);
    assert_eq!(shown.active_targets, vec![]);
    assert!(!rig.state().drives_serial(PORT));
}

fn saved_kind(rig: &Rig) -> Value {
    rig.saved("lightingMode").unwrap()["kind"].clone()
}

/// The strip as a light of its own, not plugged in.
fn strip_to_come() -> RigSetup {
    RigSetup {
        serial_connected: false,
        state: json!({ "ledStrips": [{
            "id": "strip-1", "enabled": true, "hardware": {},
            "layout": super::calibration_for_tests(),
            "transport": { "kind": "serial", "portName": PORT },
        }], "lastOutputTargets": ["usb"] }),
        ..RigSetup::default()
    }
}

// ---------------------------------------------------------------------------
// A mode that names no output
// ---------------------------------------------------------------------------

/// No list of outputs meant USB, once, and the strip that is there was not asked for.
#[test]
fn a_mode_on_the_lamp_alone_runs_and_leaves_the_strip_dark() {
    for kind in [Solid, Ambilight, Effect] {
        let rig = rig(true);
        let result = choose(&rig, kind, &[]);

        assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{result:?}");
        assert_on_the_lamp_alone(&rig, kind);
        if kind != Solid {
            let_the_worker_run(3);
        }
        assert!(rig.log.packets().is_empty(), "{kind:?}");
        // What a window reads names the two outputs it knows and nothing new.
        let wire = json!(result.snapshot.mode);
        assert_eq!(wire["targets"], json!([]));
        assert_eq!(wire.get("withLights"), None);
        assert_eq!(saved_kind(&rig), json!(kind));

        // One at a time: each holds the guard of the workers.
        drop(rig);

        let rig = self::rig(false);
        let result = choose(&rig, kind, &[]);
        assert_eq!(result.status.code, "OUTPUTS_NO_LIGHTS");
        assert_eq!(rig.running().kind, Off);
    }
}

#[test]
fn a_drag_of_the_colour_reaches_no_strip_where_the_lamp_is_alone() {
    let drag = |rig: &Rig| {
        let tuning = LightingTuning {
            solid: solid(200, 1.0).solid,
            ..LightingTuning::default()
        };
        let answer = block_on(retune_lighting(rig.handle(), tuning)).unwrap();
        assert_eq!(answer.status.code, "RETUNE_APPLIED");
        rig.log.packets().len()
    };
    let lamp = rig(true);
    running(&lamp, Solid, &[]);
    assert_eq!(drag(&lamp), 0);
    drop(lamp);

    let strip = rig(false);
    running(&strip, Solid, &["usb"]);
    assert!(drag(&strip) > 0);
}

/// The first light that comes on and the last that goes would each blink the strip and open a second
/// capture.
#[test]
fn a_lamp_that_is_switched_restarts_no_worker() {
    for targets in [&["usb"][..], &["hue"], &["usb", "hue"]] {
        let rig = rig(false);
        // One the worker does not know yet is another matter.
        turn_lamp(&rig, false);
        running(&rig, Ambilight, targets);
        for on in [true, false] {
            turn_lamp(&rig, on);
            let applied = block_on(refresh_running_with(&rig.handle())).unwrap();
            let status = applied.unwrap().outcome.apply_status.unwrap();
            assert_eq!(status.code, "AMBILIGHT_MODE_UPDATED", "{targets:?}");
            assert_eq!(rig.running().with_lights, on);
        }
        assert_eq!(rig.capture.asked().len(), 1);
    }
}

/// Read as "USB", the empty list would have lit a strip nobody asked for.
#[test]
fn a_lamp_that_goes_off_before_its_turn_leaves_the_strip_dark() {
    let rig = rig(true);
    running(&rig, Solid, &[]);
    turn_lamp(&rig, false);

    let refreshed = block_on(refresh_running_with(&rig.handle())).unwrap();

    assert_eq!(refreshed.unwrap().status.code, "OUTPUTS_APPLIED");
    assert!(!rig.state().drives_serial(PORT));
    assert!(rig.log.packets().is_empty());
    assert_eq!(rig.state().snapshot.read().active_targets, vec![]);
    assert_eq!(rig.running().kind, Off, "it went on for nobody");

    let its_own = asks(None, Some(&[]));
    block_on(apply_outputs_with(&rig.handle(), its_own)).unwrap();
    assert_eq!(rig.running().kind, Off);
    assert_eq!(saved_kind(&rig), json!("off"));
}

// ---------------------------------------------------------------------------
// A test, a scene and a blink over it
// ---------------------------------------------------------------------------

fn start_test(rig: &Rig, more: Value) -> LedTestPatternResult {
    let mut payload = json!({
        "pattern": { "kind": "solid", "r": 0, "g": 255, "b": 0 },
        "brightness": 1.0,
    });
    for (key, value) in more.as_object().unwrap() {
        payload[key] = value.clone();
    }
    let payload = serde_json::from_value(payload).unwrap();
    block_on(start_led_test_pattern(rig.handle(), payload)).unwrap()
}

fn stop_test(rig: &Rig) {
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
}

/// What the test and the scene interrupted is made anew for its return.
#[test]
fn a_mode_on_the_lamp_alone_comes_back_after_a_test_a_scene_and_a_blink() {
    for kind in [Solid, Ambilight, Effect] {
        for borrows in ["strip", "named", "lamp", "scene", "blink"] {
            // It takes the time of its beats, and nothing in it knows the mode.
            if borrows == "blink" && kind != Ambilight {
                continue;
            }
            let rig = rig(true);
            running(&rig, kind, &[]);
            // The strip is there and on, for a test to name; the mode goes on without it.
            rig.save_strip_as("strip-1");
            rig.seed(json!({ "lastOutputTargets": ["usb"] }));

            let started = |test: LedTestPatternResult| {
                assert_eq!(test.status.code, "LED_TEST_PATTERN_STARTED", "{borrows}");
            };
            match borrows {
                "strip" => started(start_test(&rig, json!({ "targets": ["usb"] }))),
                "named" => started(start_test(&rig, json!({ "lights": ["strip-1"] }))),
                "lamp" => started(start_test(&rig, json!({ "lights": [LAMP] }))),
                "scene" => {
                    let scene = start_scene_queued(rig.handle(), SceneKind::Spiral);
                    let scene = block_on(scene).unwrap();
                    assert!(matches!(scene, SceneLighting::Running { .. }));
                }
                _ => block_on(blink_strip(&rig.handle(), "strip-1")).unwrap(),
            }
            match borrows {
                "scene" => {
                    stop_scene_lighting(&rig.handle()).unwrap();
                }
                "blink" => {}
                _ => stop_test(&rig),
            }
            rig.wait_for_rest();

            assert_on_the_lamp_alone(&rig, kind);
            assert!(!rig.state().test_pattern_active() && !rig.state().scene_active());
        }
    }
}

#[test]
fn a_test_that_names_the_lamp_lights_it_and_sizes_its_picture_round_the_screen() {
    let no_layout = || RigSetup {
        serial_connected: false,
        calibrated: false,
        ..RigSetup::default()
    };
    let rig = rig_with(true, no_layout());
    let test = start_test(&rig, json!({ "lights": [LAMP] }));
    assert_eq!(test.status.code, "LED_TEST_PATTERN_STARTED");
    assert!(!test.preview_only);
    let layout = rig.running().led_calibration.unwrap();
    assert_eq!((layout.total_leds, layout.validate()), (60, Ok(())));
    let counts = &layout.counts;
    let sides = [counts.top, counts.right, counts.bottom, counts.left];
    assert!(sides.iter().all(|count| *count > 0), "{counts:?}");
    drop(rig);

    // Switched off, it is a light all the same; the test runs on the screen alone.
    let rig = rig_with(false, no_layout());
    turn_lamp(&rig, false);
    let test = start_test(&rig, json!({ "lights": [LAMP] }));
    assert_eq!(test.status.code, "LED_TEST_PATTERN_PREVIEW_ONLY");
    assert!(test.preview_only);
    drop(rig);

    // Without a brand's light nothing has that id, and a test that names none needs a layout.
    let rig = rig_with(false, no_layout());
    let test = start_test(&rig, json!({ "lights": [LAMP] }));
    assert_eq!(test.status.code, "LED_TEST_PATTERN_INVALID_PARAMS");
    assert_eq!(test.status.details.as_deref(), Some(LAMP));
    let test = start_test(&rig, json!({}));
    assert_eq!(test.status.code, "LED_TEST_PATTERN_NO_CALIBRATION");
}

/// A strip without a layout is refused beside the lamp as it is beside Hue: it would be lit at a length
/// that is not its own.
#[test]
fn a_strip_that_is_not_laid_out_is_refused_beside_the_lamp_too() {
    for lamp in [true, false] {
        let rig = rig_with(
            lamp,
            RigSetup {
                calibrated: false,
                ..RigSetup::default()
            },
        );
        let result = choose(&rig, Solid, &["usb"]);
        assert_eq!(result.status.code, "OUTPUTS_CALIBRATION_REQUIRED");
        let test = start_test(&rig, json!({}));
        assert_eq!(test.status.code, "LED_TEST_PATTERN_NO_CALIBRATION");
    }
}

/// The snapshot shows no test, so a lock asks what it lights.
#[test]
fn a_lock_ends_a_test_that_lights_the_lamp_over_off() {
    for lamp in [true, false] {
        let rig = rig_with(lamp, strip_to_come());
        rig.app.manage(AwayWatch::default());
        // The strip is not there: without the lamp the test is on the screen alone.
        let named = if lamp { LAMP } else { "strip-1" };
        let test = start_test(&rig, json!({ "lights": [named] }));
        assert!(test.active);
        assert_eq!(test.preview_only, !lamp);

        away_changes(&rig, true);
        rig.wait_for_rest();
        wait_until("the lock has had its turn", || {
            rig.state().test_pattern_active() != lamp
        });
        away_changes(&rig, false);
        rig.wait_for_rest();
    }
}

#[test]
fn a_scene_plays_on_the_lamp_alone_and_the_measured_one_does_not() {
    let starts = |rig: &Rig, kind| {
        let scene = block_on(start_scene_queued(rig.handle(), kind)).unwrap();
        matches!(scene, SceneLighting::Running { .. })
    };
    for lamp in [true, false] {
        let rig = rig(lamp);
        choose(&rig, Off, &[]);
        // The delay is measured on the strips and Hue, and nothing would be lit.
        assert!(!starts(&rig, SceneKind::Latency));
        assert_eq!(starts(&rig, SceneKind::Spiral), lamp);
        assert_eq!(rig.running().with_lights, lamp);
        assert!(!rig.state().drives_serial(PORT));
        stop_scene_lighting(&rig.handle()).unwrap();
        assert_eq!(rig.running().kind, Off);
        assert!(rig.log.packets().is_empty());
    }
}

// ---------------------------------------------------------------------------
// What does not start, or goes
// ---------------------------------------------------------------------------

#[test]
fn a_strip_that_is_missing_leaves_the_mode_on_the_lamp_and_joins_it_later() {
    for lamp in [true, false] {
        let rig = rig_with(lamp, strip_to_come());
        let result = choose(&rig, Solid, &["usb"]);
        if !lamp {
            assert_eq!(result.status.code, "OUTPUTS_REFUSED");
            assert_eq!(rig.running().kind, Off);
            continue;
        }
        assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
        assert_eq!(result.outcome.dropped_targets, vec![Usb]);
        assert_eq!(result.snapshot.missing_targets, vec![Usb]);
        assert_on_the_lamp_alone(&rig, Solid);
        assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));

        strip_comes(&rig);
        wait_until("the strip joins the lamp", || {
            rig.state().snapshot.read().active_targets == vec![Usb]
        });
        assert!(rig.running().with_lights);
    }
}

/// Its port is dead, which only the start finds out: what ran is torn down by then.
#[test]
fn a_strip_that_will_not_start_leaves_the_mode_on_the_lamp() {
    for lamp in [true, false] {
        for refresh in [false, true] {
            let rig = rig(lamp);
            rig.state()
                .outputs
                .set_output_retry_wait(std::time::Duration::from_secs(600));
            let result = if refresh {
                running(&rig, Solid, &["usb"]);
                rig.fail_usb_writes(usize::MAX);
                block_on(refresh_running_with(&rig.handle()))
                    .unwrap()
                    .unwrap()
            } else {
                rig.fail_usb_writes(usize::MAX);
                choose(&rig, Solid, &["usb"])
            };
            if lamp {
                assert_eq!(result.outcome.dropped_targets, vec![Usb], "{refresh}");
                assert_on_the_lamp_alone(&rig, Solid);
            } else {
                assert_eq!(result.status.code, "OUTPUTS_START_FAILED", "{refresh}");
                assert_eq!(rig.running().kind, Off);
            }
        }
    }
}

/// Two ways to be refused: no stream comes up, or one is said to and none is there when the mode asks.
#[test]
fn a_bridge_that_refuses_leaves_the_mode_on_the_lamp() {
    for start in ["CONFIG_NOT_READY_GATE_BLOCKED", "HUE_STREAM_STARTING"] {
        for lamp in [true, false] {
            let rig = rig(lamp);
            rig.hue.script_starts(&[start]);
            let result = choose(&rig, Solid, &["hue"]);
            let outcome = &result.outcome;
            if lamp {
                assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL", "{start}");
                assert_eq!(outcome.hue_left_out, Some(HueLeftOutReason::Unreachable));
                assert_eq!(outcome.hue_not_started, None);
                assert_eq!(result.snapshot.missing_targets, vec![Hue]);
                assert_on_the_lamp_alone(&rig, Solid);
                assert!(!rig.hue.streaming());
            } else {
                assert_eq!(result.status.code, "OUTPUTS_REFUSED", "{start}");
                assert_eq!(outcome.hue_left_out, None);
                assert_eq!(outcome.hue_not_started, Some(HueLeftOutReason::Unreachable));
                assert_eq!(rig.running().kind, Off);
            }
            assert!(rig.log.packets().is_empty());
        }
    }
}

#[test]
fn a_new_hue_area_that_refuses_leaves_the_mode_on_the_lamp() {
    for lamp in [true, false] {
        let rig = rig(lamp);
        running(&rig, Solid, &["hue"]);
        rig.seed(json!({ "lastHueAreaId": "area-2" }));
        rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

        let result = block_on(refresh_running_with(&rig.handle())).unwrap();
        let outcome = result.unwrap().outcome;

        assert_eq!(outcome.mode_ended, !lamp);
        if lamp {
            assert_eq!(outcome.hue_left_out, Some(HueLeftOutReason::Unreachable));
            assert_on_the_lamp_alone(&rig, Solid);
        } else {
            assert_eq!(rig.running().kind, Off);
        }
    }
}

/// Forgetting the bridge takes Hue out, and a restart that is refused goes on as beside a strip.
#[test]
fn hue_that_goes_leaves_the_mode_on_the_lamp() {
    for lamp in [true, false] {
        let rig = rig(lamp);
        running(&rig, Solid, &["hue"]);
        rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
        let restarted = block_on(restart_hue_with(&rig.handle())).unwrap();
        assert_eq!(rig.running().kind, Solid);
        assert!(!restarted.outcome.mode_ended);
        let left_out = lamp.then_some(HueLeftOutReason::Unreachable);
        assert_eq!(restarted.outcome.hue_left_out, left_out);
        if lamp {
            assert_on_the_lamp_alone(&rig, Solid);
        }

        running(&rig, Solid, &["hue"]);
        let trigger = HueRuntimeTriggerSource::DeviceSurface;
        let released = block_on(release_hue_with(&rig.handle(), trigger)).unwrap();
        assert_eq!(released.outcome.mode_ended, !lamp);
        assert!(!rig.hue.streaming());
        if lamp {
            assert_on_the_lamp_alone(&rig, Solid);
        } else {
            assert_eq!(rig.running().kind, Off);
        }
    }
}

#[test]
fn the_last_strip_that_is_unplugged_leaves_the_mode_on_the_lamp_and_comes_back_to_it() {
    for lamp in [true, false] {
        let rig = rig(lamp);
        running(&rig, Ambilight, &["usb"]);

        let result = unplug(&rig).expect("the mode follows");

        let shown = rig.state().snapshot.read();
        assert_eq!(result.outcome.mode_ended, !lamp);
        if !lamp {
            assert_eq!(rig.running().kind, Off);
            assert_eq!(shown.selected_targets, vec![Usb]);
            let said = Some(UsbHeldOutReason::UnpluggedLightsOff);
            assert_eq!(shown.usb_held_out_reason, said);
            continue;
        }
        assert_on_the_lamp_alone(&rig, Ambilight);
        assert_eq!(shown.missing_targets, vec![Usb]);
        assert_eq!(shown.usb_held_out_reason, Some(UsbHeldOutReason::Unplugged));

        strip_comes(&rig);
        wait_until("the strip is back beside the lamp", || {
            let shown = rig.state().snapshot.read();
            shown.active_targets == vec![Usb] && shown.usb_held_out_reason.is_none()
        });
    }
}

/// With another light beside it the strip is missing from the session, or the next mode would say that
/// it is not connected, on every press.
#[test]
fn a_strip_unplugged_while_off_is_missing_beside_the_lamp() {
    for lamp in [true, false] {
        let rig = rig_with(lamp, RigSetup::default());
        running(&rig, Solid, &["usb"]);
        choose(&rig, Off, &["usb"]);

        assert_eq!(unplug(&rig).is_some(), lamp);

        let shown = rig.state().snapshot.read();
        assert_eq!(shown.usb_held_out_reason, None);
        let (selected, missing) = if lamp {
            (vec![], vec![Usb])
        } else {
            (vec![Usb], vec![])
        };
        assert_eq!(shown.selected_targets, selected);
        assert_eq!(shown.missing_targets, missing);
        if lamp {
            let next = block_on(apply_outputs_with(
                &rig.handle(),
                asks(Some(mode_of(Solid)), None),
            ));
            assert_eq!(next.unwrap().status.code, "OUTPUTS_APPLIED");
        }
    }
}

/// The unplug overtakes the Off and ends the mode in its place. The user deselected nothing, and what is
/// left of the selection is what a light beside the strip leaves of it.
#[test]
fn an_unplug_that_runs_an_off_keeps_the_strip_selected_only_where_it_was_all_there_is() {
    for lamp in [true, false] {
        let rig = rig(lamp);
        running(&rig, Solid, &["usb"]);
        let state = rig.state();
        let turn = state.hold_transition_for_tests();
        let app = rig.handle();
        let off = spawn(async move {
            let request = asks(Some(kind_only(Off)), None);
            apply_outputs_with(&app, request).await
        });
        rig.wait_in_the_queue(1);
        rig.set_serial_connected(false);
        let app = rig.handle();
        let gone = spawn(async move { drop_local_output(&app, Gone::Unplugged).await });
        rig.wait_in_the_queue(2);
        drop(turn);
        block_on(off).unwrap().unwrap();
        block_on(gone).unwrap().unwrap();

        assert_eq!(rig.running().kind, Off);
        let shown = state.snapshot.read();
        let selected = if lamp { vec![] } else { vec![Usb] };
        assert_eq!(shown.selected_targets, selected, "lamp: {lamp}");
    }
}

// ---------------------------------------------------------------------------
// Which light is on
// ---------------------------------------------------------------------------

/// Off is saved with the last light that goes, and the lamp is one.
#[test]
fn the_last_strip_switched_off_ends_the_mode_only_without_the_lamp() {
    for lamp in [true, false] {
        let rig = rig(lamp);
        rig.save_strip_as("strip-1");
        rig.seed(json!({ "lastOutputTargets": ["usb"] }));
        running(&rig, Solid, &["usb"]);

        let result = switches(&rig, "strip-1", false);

        assert_eq!(result.outcome.mode_ended, !lamp);
        let kind = if lamp { Solid } else { Off };
        assert_eq!(rig.running().kind, kind);
        assert_eq!(saved_kind(&rig), json!(kind));
        assert!(!rig.state().drives_serial(PORT));
    }
}

/// A light that is forgotten takes no turn of its own. What was lit last is still in the file where the lights
/// are off for this session alone.
#[test]
fn the_last_strip_forgotten_saves_an_off_only_without_the_lamp() {
    for off in [false, true] {
        for lamp in [true, false] {
            let rig = rig(lamp);
            running(&rig, Solid, &["usb"]);
            let lit = rig.saved("lightingMode").unwrap();
            if off {
                choose(&rig, Off, &["usb"]);
                rig.seed(json!({ "lightingMode": lit }));
            }
            unplug(&rig);
            rig.seed(json!({ "ledStrips": [], "lastOutputTargets": [] }));

            block_on(follow_saved_strips(&rig.handle(), true));

            let saved = if lamp { Solid } else { Off };
            assert_eq!(saved_kind(&rig), json!(saved), "off: {off}");
        }
    }
}

/// With the lamp on nobody has to go and ask a bridge that was missing.
#[test]
fn a_mode_asks_the_light_the_session_went_without_only_where_no_other_is_on() {
    for lamp in [true, false] {
        let rig = rig(false);
        rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
        running(&rig, Solid, &["usb"]);
        let both = asks(None, Some(&["usb", "hue"]));
        block_on(apply_outputs_with(&rig.handle(), both)).unwrap();
        let without_the_strip = asks(None, Some(&[]));
        block_on(apply_outputs_with(&rig.handle(), without_the_strip)).unwrap();
        assert_eq!(rig.state().snapshot.read().missing_targets, vec![Hue]);
        if lamp {
            turn_lamp(&rig, true);
        }
        let asked = rig.hue.starts_entered();

        let request = asks(Some(mode_of(Solid)), None);
        block_on(apply_outputs_with(&rig.handle(), request)).unwrap();

        assert_eq!(rig.hue.starts_entered() - asked, usize::from(!lamp));
        assert_eq!(rig.running().kind, Solid);
        assert_eq!(rig.running().with_lights, lamp);
    }
}

/// A strip that was switched on is waited for only by a mode that has nothing else to run on.
#[test]
fn the_lamp_is_something_to_light_while_a_strip_is_still_opening() {
    for lamp in [true, false] {
        let rig = rig_with(lamp, strip_to_come());
        assert_eq!(has_something_to_light(&rig.handle()), lamp);
        rig.set_serial_connected(true);
        assert!(has_something_to_light(&rig.handle()));
    }
}

// ---------------------------------------------------------------------------
// The launch
// ---------------------------------------------------------------------------

fn last_time_solid() -> RigSetup {
    let mut setup = strip_to_come();
    setup.state["lightingMode"] = json!({ "kind": "solid", "solid": solid(40, 1.0).solid });
    setup
}

#[test]
fn a_launch_lights_the_lamp_at_once_and_the_strip_when_it_is_there() {
    for lamp in [true, false] {
        let rig = rig_with(lamp, last_time_solid());
        boot(&rig);
        if lamp {
            assert_on_the_lamp_alone(&rig, Solid);
        } else {
            assert_eq!(rig.running().kind, Off);
        }

        strip_comes(&rig);
        wait_until("the strip is lit", || rig.state().drives_serial(PORT));
        assert_eq!(rig.running().with_lights, lamp);
    }
}

/// An app that has just let go of the area is gone in seconds, and Hue was only late.
#[test]
fn a_launch_on_the_lamp_waits_for_a_held_area_as_one_on_a_strip_does() {
    for lamp in [true, false] {
        let mut setup = last_time_solid();
        setup.state["lastOutputTargets"] = json!(["hue"]);
        let rig = rig_with(lamp, setup);
        rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

        boot(&rig);

        wait_until("Hue joins once the area is free", || {
            rig.state().snapshot.read().active_targets == vec![Hue]
        });
        let ran = rig.log.events();
        let ran: Vec<&str> = ran
            .iter()
            .filter_map(|event| event.strip_prefix("mode:"))
            .collect();
        let whole = if lamp {
            vec!["solid:", "solid:hue"]
        } else {
            vec!["solid:hue"]
        };
        assert_eq!(ran, whole);
    }
}

/// Hue stood in for a strip whose port was refused, which would light a bridge the user has off.
#[test]
fn a_refused_port_brings_no_hue_in_beside_the_lamp() {
    for refused_first in [false, true] {
        for lamp in [true, false] {
            let rig = rig_with(lamp, last_time_solid());
            if refused_first {
                refused(&rig);
                boot(&rig);
            } else {
                boot(&rig);
                refused(&rig);
            }

            let shown = rig.state().snapshot.read();
            assert_eq!(rig.running().kind, Solid);
            assert_eq!(shown.missing_targets, vec![Usb]);
            assert_eq!(
                shown.usb_held_out_reason,
                Some(UsbHeldOutReason::PortRefused)
            );
            let hue = if lamp { vec![] } else { vec![Hue] };
            assert_eq!(shown.selected_targets, hue);
            assert_eq!(rig.hue.starts_entered(), usize::from(!lamp));
        }
    }
}

/// Every strip switched off and the lamp on: no list an older build wrote after a refusal.
#[test]
fn a_refused_port_says_nothing_where_only_the_lamp_is_on() {
    for lamp in [true, false] {
        let mut setup = last_time_solid();
        setup.state["lastOutputTargets"] = json!([]);
        let rig = rig_with(lamp, setup);
        boot(&rig);
        refused(&rig);

        let shown = rig.state().snapshot.read();
        assert_eq!(shown.usb_held_out_reason.is_none(), lamp);
        let selected = if lamp { vec![] } else { vec![Hue] };
        assert_eq!(shown.selected_targets, selected);
    }
}

/// The launch waits in the dark for its strip, and by the time that is refused the lamp has come on.
#[test]
fn a_launch_whose_strip_is_refused_goes_on_with_the_lamp() {
    for lamp in [true, false] {
        let mut setup = last_time_solid();
        setup.hue_paired = false;
        let rig = rig_with(false, setup);
        boot(&rig);
        assert_eq!(rig.running().kind, Off);
        if lamp {
            turn_lamp(&rig, true);
        }

        assert_eq!(refused(&rig).is_some(), lamp);

        if lamp {
            assert_on_the_lamp_alone(&rig, Solid);
        } else {
            assert_eq!(rig.running().kind, Off);
        }
    }
}

/// The strip a launch waits for is switched off: the mode comes up on what is on.
#[test]
fn a_launch_goes_on_with_the_lamp_when_the_strip_it_waits_for_is_switched_off() {
    for lamp in [true, false] {
        let rig = rig_with(false, last_time_solid());
        boot(&rig);
        if lamp {
            turn_lamp(&rig, true);
        }

        switches(&rig, "strip-1", false);

        let kind = if lamp { Solid } else { Off };
        assert_eq!(rig.running().kind, kind);
        assert_eq!(saved_kind(&rig), json!(kind));
    }
}

/// The bridge is still being asked. The screen is for the launch as before, which outlives a capture that
/// is late, where one of a press would end the mode.
#[test]
fn a_launch_is_one_still_when_hue_is_switched_off_beside_the_lamp() {
    for lamp in [true, false] {
        let mut setup = last_time_solid();
        setup.state["lightingMode"] = json!({ "kind": "ambilight" });
        setup.state["lastOutputTargets"] = json!(["hue"]);
        let rig = rig_with(lamp, setup);
        let bridge = rig.hue.hold_starts();
        let app = rig.handle();
        let launch = spawn(async move {
            let request = ApplyOutputsRequest {
                origin: LightingOrigin::Boot,
                ..asks(None, None)
            };
            apply_outputs_with(&app, request).await
        });
        wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
        let app = rig.handle();
        let switched = spawn(async move {
            let request = ApplyOutputsRequest {
                lights: Some([("hue".to_string(), false)].into()),
                ..asks(None, None)
            };
            apply_outputs_with(&app, request).await
        });
        rig.wait_in_the_queue(1);
        bridge.add_permits(1);
        block_on(launch).unwrap().unwrap();
        block_on(switched).unwrap().unwrap();

        assert!(!rig.hue.streaming());
        if lamp {
            assert_on_the_lamp_alone(&rig, Ambilight);
            assert_eq!(rig.capture.asked_by(), [StartedBy::Launch]);
        } else {
            assert_eq!(rig.running().kind, Off);
        }
    }
}

// ---------------------------------------------------------------------------
// The light of an app
// ---------------------------------------------------------------------------

#[test]
fn the_light_of_an_app_starts_on_the_lamp_whatever_else_is_there() {
    // Nothing on, a strip that is not plugged in, a bridge that was never paired.
    for (targets, why) in [
        (&[][..], "OUTPUTS_NO_LIGHTS"),
        (&["usb"], "OUTPUTS_REFUSED"),
        (&["hue"], "OUTPUTS_REFUSED"),
    ] {
        for lamp in [true, false] {
            let rig = rig_with(
                lamp,
                RigSetup {
                    serial_connected: false,
                    hue_paired: false,
                    ..RigSetup::default()
                },
            );
            rig.app.manage(AwayWatch::default());
            let lights = std::sync::Arc::new(AppLighting(rig.handle()));
            rig.app.manage(AppLights::new(
                lights,
                Box::new(|| panic!("no rule is set")),
                Box::new(|_| {}),
            ));
            rig.seed(json!({ "trayMenu": scenes(1.4) }));
            choose(&rig, Off, targets);

            let started = starts(&rig, &AppLight::Scene("campfire".to_string()));

            if lamp {
                assert!(started.is_ok(), "{targets:?}");
                assert_on_the_lamp_alone(&rig, Solid);
            } else {
                let said = started.unwrap_err().0.expect("a reason");
                assert_eq!(said.status.code, why, "{targets:?}");
                assert_eq!(rig.running().kind, Off);
            }
        }
    }
}

/// The strip was never laid out, so the choice of a mode on it is answered before anything is tried.
#[test]
fn a_strip_without_a_layout_leaves_no_mode_running_on_a_light_that_is_off() {
    for lamp_goes in [false, true] {
        let rig = rig_with(
            true,
            RigSetup {
                calibrated: false,
                ..RigSetup::default()
            },
        );
        running(&rig, Solid, &[]);
        turn_lamp(&rig, !lamp_goes);
        let result = choose(&rig, Ambilight, &["usb"]);
        assert_eq!(
            result.status.code, "OUTPUTS_CALIBRATION_REQUIRED",
            "{result:?}"
        );
        assert_eq!(rig.running().kind, if lamp_goes { Off } else { Solid });
        assert_eq!(rig.state().snapshot.read().active, !lamp_goes);
        assert!(rig.log.packets().is_empty());
    }
}

/// A test has the lights. The mode it interrupted comes back when it ends, as far as it has a light.
#[test]
fn a_choice_refused_under_a_test_leaves_what_the_test_interrupted() {
    for lamp_is_on_again in [false, true] {
        let rig = rig_with(true, strip_to_come());
        running(&rig, Solid, &[]);
        let test = json!({
            "pattern": { "kind": "guide" }, "brightness": 1.0, "lights": [LAMP],
        });
        let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
        assert!(block_on(test).unwrap().active);
        turn_lamp(&rig, false);
        let result = choose(&rig, Ambilight, &["usb"]);
        let why = result.status.details.as_deref();
        assert_eq!(why, Some("DEVICE_NOT_CONNECTED"), "{result:?}");
        assert!(rig.state().test_pattern_active());

        turn_lamp(&rig, lamp_is_on_again);
        block_on(stop_led_test_pattern(rig.handle())).unwrap();
        let then = if lamp_is_on_again { Solid } else { Off };
        assert_eq!(rig.running().kind, then);
        assert_eq!(rig.running().with_lights, lamp_is_on_again);
    }
}

/// What is asked for next cannot run, and the light the mode ran on is off by then: with no output named
/// there is no other that could tell.
#[test]
fn a_refused_request_leaves_no_mode_running_on_a_light_that_is_off() {
    for kind in [Ambilight, Solid, Effect] {
        for names_a_mode in [false, true] {
            for lamp_goes in [false, true] {
                let rig = rig_with(true, strip_to_come());
                running(&rig, kind, &[]);
                assert_on_the_lamp_alone(&rig, kind);
                turn_lamp(&rig, !lamp_goes);

                // The turn of its own switch has not come, or was overtaken by this one.
                let mode = names_a_mode.then(|| mode_of(kind));
                let request = asks(mode, Some(&["usb"]));
                let result = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
                let said = format!("{kind:?}, {names_a_mode}, {lamp_goes}: {result:?}");
                if lamp_goes {
                    let why = result.status.details.as_deref();
                    assert_eq!(why, Some("DEVICE_NOT_CONNECTED"), "{said}");
                    assert_eq!(rig.running().kind, Off, "{said}");
                    assert!(!result.snapshot.active, "{said}");
                } else {
                    assert_on_the_lamp_alone(&rig, kind);
                }
            }
        }
    }
}

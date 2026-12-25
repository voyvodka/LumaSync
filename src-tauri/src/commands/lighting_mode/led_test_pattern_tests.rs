//! The LED test pattern's reading of the transition's result, and how the window that started a test
//! learns that it ended.

use serde_json::json;
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{away_changes, choose, light_a_test, send_test, unplug, wait_until};
use super::led_test_pattern::stop_led_test_pattern;
use super::outputs::{apply_outputs_with, ApplyOutputsRequest, LightingOrigin};
use super::test_support::{Rig, RigSetup};
use super::{LightingModeConfig, LightingModeKind};
use crate::away::AwayWatch;

/// The retune landed in #264 but `start_led_test_pattern` still only
/// accepted `AMBILIGHT_MODE_STARTED`, so every change after the first
/// reported "test pattern could not start" over a test that was running.
#[test]
fn a_retuned_test_is_a_success_not_a_failure() {
    assert!(
        super::led_test_pattern::is_ambilight_start_ok("AMBILIGHT_MODE_STARTED"),
        "a fresh start is a success"
    );
    assert!(
        super::led_test_pattern::is_ambilight_start_ok("AMBILIGHT_MODE_UPDATED"),
        "an in-place retune reaches the lights just as a restart does"
    );
    assert!(
        !super::led_test_pattern::is_ambilight_start_ok("AMBILIGHT_MODE_START_FAILED"),
        "a real failure must still read as one"
    );
    assert!(
        !super::led_test_pattern::is_ambilight_start_ok("DEVICE_NOT_CONNECTED"),
        "a gated start must still read as a failure"
    );
}

fn ended(rig: &Rig) -> u64 {
    rig.state().snapshot.read().ended_test_run
}

/// The tray's choice of a mode, whatever it answers.
fn try_mode(rig: &Rig, kind: LightingModeKind) -> String {
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::Tray,
        scene: None,
    };
    let result = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    result.status.code
}

/// LED Setup and the colour-order question went on as if their test still lit the strip.
#[test]
fn every_way_a_test_ends_is_told_to_its_window() {
    type End = fn(&Rig);
    let ends: [(&str, End); 5] = [
        ("a lock", |rig| away_changes(rig, true)),
        ("an unplug", unplug),
        ("a mode choice", |rig| {
            choose(rig, LightingModeKind::Solid, &["usb"]);
        }),
        ("Off", |rig| choose(rig, LightingModeKind::Off, &["usb"])),
        ("its own stop", |rig| {
            let stopped = block_on(stop_led_test_pattern(rig.handle())).unwrap();
            assert_eq!(stopped.run_id, None);
        }),
    ];
    for (what, end) in ends {
        for over_a_mode in [false, true] {
            let rig = Rig::new(RigSetup::default());
            rig.app.manage(AwayWatch::default());
            if over_a_mode {
                choose(&rig, LightingModeKind::Ambilight, &["usb"]);
            }
            let run = light_a_test(&rig);
            assert!(ended(&rig) < run, "{what}, over_a_mode={over_a_mode}");

            end(&rig);

            // What the windows heard: the snapshot moves a moment before they do.
            wait_until(what, || {
                rig.published()
                    .iter()
                    .any(|snapshot| snapshot["endedTestRun"] == json!(run))
            });
            assert!(!rig.state().test_pattern_active(), "{what}");
        }
    }
}

/// The choice stopped the test's worker before its own failed, and the test stayed marked as running:
/// the strip was dark, and nothing after it said so.
#[test]
fn a_choice_that_fails_to_start_still_ends_the_test_it_replaced() {
    for kind in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
        let rig = Rig::new(RigSetup::default());
        let run = light_a_test(&rig);
        rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
        rig.fail_usb_writes(usize::MAX);

        try_mode(&rig, kind);

        assert!(!rig.worker_running(), "{kind:?}");
        assert!(!rig.state().test_pattern_active(), "{kind:?}");
        assert_eq!(ended(&rig), run, "{kind:?}");
    }
}

#[test]
fn a_refused_choice_that_leaves_the_test_running_ends_nothing() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    light_a_test(&rig);
    let mut broken = super::calibration_for_tests();
    broken["totalLeds"] = json!(60);
    rig.seed(json!({ "ledCalibration": broken }));

    assert_eq!(
        try_mode(&rig, LightingModeKind::Ambilight),
        "OUTPUTS_REFUSED"
    );

    assert!(rig.worker_running() && rig.state().test_pattern_active());
    assert_eq!(ended(&rig), 0);

    // Its stop still brings the mode before it back.
    rig.seed(json!({ "ledCalibration": super::calibration_for_tests() }));
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

/// An edited layout or another colour restarts the test in place, and its window goes on with the run
/// it holds.
#[test]
fn a_change_to_a_running_test_keeps_its_run() {
    let rig = Rig::new(RigSetup::default());
    let run = light_a_test(&rig);

    // In the running worker, then with a source built again.
    assert_eq!(send_test(&rig, 16.0 / 9.0).run_id, Some(run));
    assert_eq!(send_test(&rig, 1.6).run_id, Some(run));

    assert_eq!(ended(&rig), 0);
}

/// The start that a change to a test sends can queue behind the choice that ends it. The answer's run
/// is how the window knows that it lit a new test over that choice.
#[test]
fn a_start_after_the_end_is_another_run() {
    let rig = Rig::new(RigSetup::default());
    let first = light_a_test(&rig);
    choose(&rig, LightingModeKind::Solid, &["usb"]);

    let second = light_a_test(&rig);

    assert!(second > first);
    assert_eq!(ended(&rig), first, "the second is running");
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(ended(&rig), second);
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

/// The strip refuses the first frame of the next worker, and takes frames again once that start has
/// ended the lights. A test pattern opens no capture that could fail.
fn fail_the_next_start(rig: &Rig) {
    rig.log.clear();
    rig.fail_usb_writes_until("mode:off:");
}

/// The worker of the test is gone with the restart that failed; its stop still brings the mode back.
#[test]
fn a_test_whose_restart_fails_is_stopped_back_to_its_mode() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    let run = light_a_test(&rig);
    fail_the_next_start(&rig);

    let refused = send_test(&rig, 1.6);
    assert!(!refused.active);
    assert_eq!(refused.run_id, None);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert_eq!(ended(&rig), run);
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

/// The page answers a refused restart with a stop. A mode chosen in between is what it leaves alone.
#[test]
fn a_mode_chosen_after_a_failed_restart_outlasts_the_tests_stop() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    light_a_test(&rig);
    fail_the_next_start(&rig);
    assert!(!send_test(&rig, 1.6).active);

    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// The mode is on the Hue lights alone, so nothing of it covers what the test left on the strip.
#[test]
fn a_strip_that_only_a_test_lit_is_dark_after_it() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Solid, &["hue"]);
    light_a_test(&rig);
    wait_until("the test never lit the strip", || {
        !rig.log.packets().is_empty()
    });

    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    assert!(super::picture_press_tests::strip_is_dark(&rig));
}

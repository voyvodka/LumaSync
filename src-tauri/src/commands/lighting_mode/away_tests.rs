//! Lights off while the user is away, and back when they return: the away Off
//! turns the lights off as the user's Off does, but saves nothing and answers
//! nobody, and the return puts back only the mode that was put out.

use serde_json::json;
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::gone_output_tests::{away_changes, wait_until};
use super::outputs::{
    apply_outputs, apply_outputs_with, away_with, drop_local_output, lapse_strip_wait,
    output_connected, prepare_away, ApplyOutputsRequest, ApplyOutputsResult, AwayEdge, ConnectedBy,
    Gone, LightingOrigin,
};
use super::snapshot::{LightingPhase, OutputTarget, UsbHeldOutReason};
use super::test_support::{calibration, Rig, RigSetup, PORT};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::away::AwayWatch;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::local_outputs::UsbOutputPlan;

use OutputTarget::{Hue, Usb};

fn ambilight() -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload::default()),
        ..LightingModeConfig::default()
    }
}

fn solid() -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r: 10,
            g: 20,
            b: 30,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ..LightingModeConfig::default()
    }
}

fn choose(
    rig: &Rig,
    mode: LightingModeConfig,
    targets: Option<&[OutputTarget]>,
) -> ApplyOutputsResult {
    let request = ApplyOutputsRequest {
        mode: Some(mode),
        targets: targets.map(|targets| targets.iter().map(|t| t.as_str().to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let result = block_on(apply_outputs_with(&rig.handle(), request)).expect("apply resolves");
    assert_eq!(result.status.code, "OUTPUTS_APPLIED", "{result:?}");
    result
}

fn away(rig: &Rig, edge: AwayEdge) -> Option<ApplyOutputsResult> {
    block_on(away_with(&rig.handle(), edge)).expect("away resolves")
}

fn last_outcome(rig: &Rig) -> serde_json::Value {
    rig.published()
        .last()
        .map(|snapshot| snapshot["lastOutcome"].clone())
        .expect("something was published")
}

#[test]
fn going_away_turns_the_lights_off_as_off_does() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb, Hue]));
    rig.log.clear();

    assert!(away(&rig, AwayEdge::Leave).is_some());

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!rig.worker_running());
    // The strip holds its last frame unless it is sent black, and the Hue
    // lights follow the user's Off choice rather than going back as they were.
    assert!(
        rig.log.seq_of("mode:off:").is_some(),
        "{:?}",
        rig.log.events()
    );
    assert!(!rig.log.packets().is_empty(), "the strip was not blanked");
    assert_eq!(rig.hue.stop_lights(), vec![HueLightsAfterStop::TurnOff]);
}

/// A crash while away must resume the last real choice at launch, so the away
/// Off writes nothing; and nobody pressed anything, so nothing is answered.
#[test]
fn going_away_saves_nothing_and_raises_no_outcome() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));
    let written = rig.written_keys().len();
    let outcome = last_outcome(&rig);

    away(&rig, AwayEdge::Leave);

    assert_eq!(
        rig.saved("lightingMode").unwrap()["kind"],
        json!("ambilight")
    );
    assert_eq!(
        rig.written_keys().len(),
        written,
        "{:?}",
        rig.written_keys()
    );
    assert_eq!(last_outcome(&rig), outcome);
}

#[test]
fn coming_back_puts_back_what_ran() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, solid(), Some(&[Usb]));
    away(&rig, AwayEdge::Leave);
    let written = rig.written_keys().len();

    assert!(away(&rig, AwayEdge::Return).is_some());

    let running = rig.running();
    assert_eq!(running.kind, LightingModeKind::Solid);
    assert_eq!(
        running.solid.map(|solid| (solid.r, solid.g, solid.b)),
        Some((10, 20, 30))
    );
    assert_eq!(rig.written_keys().len(), written);
}

/// Whatever the user chose while away is what runs; coming back does not
/// overturn it with what ran before.
#[test]
fn a_choice_made_while_away_is_not_overturned_on_return() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));
    away(&rig, AwayEdge::Leave);
    choose(&rig, solid(), None);

    assert!(away(&rig, AwayEdge::Return).is_none());
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

/// A mode chosen while the leave had read what ran and not yet put it out: the return brought the one from
/// before, or none.
#[test]
fn a_mode_chosen_as_the_user_leaves_is_not_replaced() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));
    let state = rig.state();
    let held = state.outputs.hold_the_return_for_tests();
    let app = rig.handle();
    let leaves = std::thread::spawn(move || prepare_away(&app, AwayEdge::Leave).is_some());
    wait_until("what runs is kept for the return", || {
        state.outputs.is_away_for_tests()
    });
    assert!(state.outputs.intent_is_held_for_tests());
    drop(held);
    assert!(leaves.join().unwrap());

    // The other way round: whoever takes what was put out has its place in the order by then.
    let held = state.outputs.hold_what_was_put_out_for_tests();
    let app = rig.handle();
    let chooses = std::thread::spawn(move || {
        let request = ApplyOutputsRequest {
            mode: Some(solid()),
            targets: None,
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        };
        block_on(apply_outputs_with(&app, request)).unwrap()
    });
    wait_until("the choice takes what was put out before its turn", || {
        state.outputs.intent_is_held_for_tests()
    });
    drop(held);
    assert_eq!(chooses.join().unwrap().status.code, "OUTPUTS_APPLIED");
    assert!(away(&rig, AwayEdge::Return).is_none());
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

#[test]
fn lights_that_were_off_stay_off_both_ways() {
    let rig = Rig::new(RigSetup::default());

    assert!(away(&rig, AwayEdge::Leave).is_none());
    assert!(away(&rig, AwayEdge::Return).is_none());
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn the_keep_setting_leaves_the_lights_on() {
    let rig = Rig::new(RigSetup {
        state: json!({ "awayLights": "keep" }),
        ..RigSetup::default()
    });
    choose(&rig, ambilight(), Some(&[Usb]));

    assert!(away(&rig, AwayEdge::Leave).is_none());
    assert!(rig.worker_running());
}

/// Lock, then display off, then sleep: one Off, and one return puts it back.
#[test]
fn going_away_twice_puts_out_once() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));

    assert!(away(&rig, AwayEdge::Leave).is_some());
    assert!(away(&rig, AwayEdge::Leave).is_none());
    assert!(away(&rig, AwayEdge::Return).is_some());
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// A quick lock and unlock: the return's turn may run before the leave's, and
/// must still leave the lights on.
#[test]
fn a_return_that_runs_before_its_leave_still_leaves_the_lights_on() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the lights were on");
    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("something was put out");
    block_on(back.run(&rig.handle())).expect("the return runs");
    block_on(leave.run(&rig.handle())).expect("the leave resolves");

    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// A reload while the screen is locked restores at launch; it must not light
/// the room, and the return still brings the mode back.
#[test]
fn a_launch_restore_while_away_keeps_the_lights_off_until_the_return() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(&[Usb]));
    away(&rig, AwayEdge::Leave);

    let request = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).expect("the restore resolves");
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    assert!(away(&rig, AwayEdge::Return).is_some());
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// A choice still starting when the user leaves is saved then, since the away
/// Off takes its turn first; otherwise a crash while away would resume the
/// choice before it.
#[test]
fn a_choice_still_starting_when_the_user_leaves_is_saved() {
    let rig = Rig::new(RigSetup::default());
    let held = rig.hue.hold_starts();
    let request = ApplyOutputsRequest {
        mode: Some(ambilight()),
        targets: Some(vec!["usb".to_string(), "hue".to_string()]),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    let handle = rig.handle();
    let starting =
        tauri::async_runtime::spawn(async move { apply_outputs_with(&handle, request).await });
    wait_until("the choice never reached Hue", || {
        rig.hue.starts_entered() > 0
    });
    assert_ne!(
        rig.saved("lightingMode").map(|mode| mode["kind"].clone()),
        Some(json!("ambilight"))
    );

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the lights were on");
    assert_eq!(
        rig.saved("lightingMode").unwrap()["kind"],
        json!("ambilight")
    );

    held.add_permits(8);
    let _ = block_on(starting);
    block_on(leave.run(&rig.handle())).expect("the leave resolves");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

// ---------------------------------------------------------------------------
// A strip that wakes later than its user
// ---------------------------------------------------------------------------

fn on_the_strip(targets: &[OutputTarget]) -> Rig {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, ambilight(), Some(targets));
    away(&rig, AwayEdge::Leave);
    rig.log.clear();
    rig
}

fn strip_connects(rig: &Rig) {
    rig.set_serial_connected(true);
    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(PORT.to_string()),
        ConnectedBy::Itself,
    );
}

/// The port watcher has called it lost.
fn strip_goes(rig: &Rig) {
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).expect("the unplug resolves");
}

fn lit_on(rig: &Rig, targets: &[OutputTarget]) {
    wait_until("the lights did not come back", || {
        let shown = rig.state().snapshot.read();
        shown.mode.kind == LightingModeKind::Ambilight && shown.active_targets == targets
    });
}

fn held_out(rig: &Rig) -> Option<UsbHeldOutReason> {
    rig.state().snapshot.read().usb_held_out_reason
}

#[test]
fn a_strip_that_is_not_there_yet_on_the_return_lights_when_it_is() {
    let rig = on_the_strip(&[Usb]);
    rig.set_serial_connected(false);

    away(&rig, AwayEdge::Return);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.state().outputs.waits_for_a_strip());
    assert_eq!(held_out(&rig), None, "it is only late");

    strip_connects(&rig);
    lit_on(&rig, &[Usb]);
}

#[test]
fn a_late_strip_joins_the_hue_the_return_already_lit() {
    let rig = on_the_strip(&[Usb, Hue]);
    rig.set_serial_connected(false);

    away(&rig, AwayEdge::Return);
    lit_on(&rig, &[Hue]);

    strip_connects(&rig);
    lit_on(&rig, &[Usb, Hue]);
}

/// The port watcher slept too, so for some seconds the list still names a strip that is gone.
#[test]
fn a_strip_the_list_still_names_after_the_wake_is_waited_for_too() {
    let rig = on_the_strip(&[Usb]);
    rig.fail_usb_writes(usize::MAX);

    away(&rig, AwayEdge::Return);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.state().outputs.waits_for_a_strip());

    strip_goes(&rig);
    rig.fail_usb_writes(0);
    assert!(rig.state().outputs.waits_for_a_strip(), "still waited for");
    strip_connects(&rig);
    lit_on(&rig, &[Usb]);
}

fn failed_writes(rig: &Rig) -> usize {
    let events = rig.log.events();
    events.iter().filter(|e| *e == "usb:write-failed").count()
}

/// By the writes, not by the wait: the second try takes that as it begins, and may have done so already.
fn wait_for_the_second_try(rig: &Rig) {
    wait_until("it was not asked again", || failed_writes(rig) >= 2);
    wait_until("the second try did not end", || {
        rig.state().outputs.waits_for_a_strip()
            && rig.state().snapshot.read().phase == LightingPhase::Idle
    });
}

/// It never left the list, and only the first open came too early.
#[test]
fn a_strip_that_would_not_start_after_the_wake_is_asked_once_more() {
    let rig = on_the_strip(&[Usb]);
    rig.state()
        .outputs
        .set_output_retry_wait(std::time::Duration::from_millis(20));
    rig.fail_usb_writes(1);

    away(&rig, AwayEdge::Return);
    lit_on(&rig, &[Usb]);

    // One that fails again waits for a connect, and is not asked for ever.
    away(&rig, AwayEdge::Leave);
    rig.fail_usb_writes(usize::MAX);
    rig.log.clear();
    away(&rig, AwayEdge::Return);
    wait_for_the_second_try(&rig);
    let asked = failed_writes(&rig);
    std::thread::sleep(std::time::Duration::from_millis(200));
    assert_eq!(failed_writes(&rig), asked);
}

/// The start went through on a port the system had not yet let go of.
#[test]
fn a_strip_lost_just_after_the_return_lights_again_when_it_is_back() {
    let rig = on_the_strip(&[Usb]);
    away(&rig, AwayEdge::Return);
    lit_on(&rig, &[Usb]);

    strip_goes(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(held_out(&rig), None, "it is only late");

    strip_connects(&rig);
    lit_on(&rig, &[Usb]);
}

#[test]
fn a_strip_that_never_comes_back_is_said_once_the_wait_is_over() {
    let rig = on_the_strip(&[Usb]);
    rig.seed(json!({ "ledStrips": [{
        "id": "strip-1",
        "enabled": true,
        "transport": { "kind": "serial", "portName": PORT },
        "hardware": {},
        "layout": calibration(),
    }] }));
    rig.set_serial_connected(false);
    away(&rig, AwayEdge::Return);
    let since = rig.state().outputs.waits_for_a_strip_since();

    lapse_strip_wait(&rig.handle(), since.expect("it is waited for"));

    assert_eq!(held_out(&rig), Some(UsbHeldOutReason::UnpluggedLightsOff));
    assert!(!rig.state().outputs.waits_for_a_strip());
    // Hours later it is a strip that was plugged in, and the lights are off.
    strip_connects(&rig);
    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

/// `usb` is a fresh install's default. Someone with Hue alone has no strip to plug in again, whatever
/// kept Hue from coming back.
#[test]
fn a_strip_nobody_ever_added_is_not_called_unplugged_after_a_return() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "ledStrips": [],
            "lastOutputTargets": ["usb", "hue"],
            "lightingMode": { "kind": "solid", "solid": { "r": 9, "g": 9, "b": 9, "brightness": 1.0 } },
        }),
        ..RigSetup::default()
    });
    let launch = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: None,
        origin: LightingOrigin::Boot,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), launch)).expect("the launch resolves");
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    away(&rig, AwayEdge::Leave);
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);
    away(&rig, AwayEdge::Return);
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    if let Some(since) = rig.state().outputs.waits_for_a_strip_since() {
        lapse_strip_wait(&rig.handle(), since);
    }

    assert_eq!(held_out(&rig), None);
}

/// Another program holds the port: reconnecting the strip would not help.
#[test]
fn a_strip_that_is_there_and_never_started_is_not_called_unplugged() {
    let rig = on_the_strip(&[Usb]);
    let wait = std::time::Duration::from_millis(20);
    rig.state().outputs.set_output_retry_wait(wait);
    rig.fail_usb_writes(usize::MAX);
    away(&rig, AwayEdge::Return);
    wait_for_the_second_try(&rig);

    let last = rig.state().outputs.waits_for_a_strip_since();
    let last = last.expect("it is waited for");
    lapse_strip_wait(&rig.handle(), last);

    assert_eq!(held_out(&rig), None);
    let outcome = last_outcome(&rig);
    assert_eq!(outcome["origin"], json!("boot"));
    assert_eq!(outcome["requestId"], json!(last));
    assert_eq!(outcome["status"]["code"], json!("OUTPUTS_START_FAILED"));
    let apply = &outcome["outcome"]["applyStatus"];
    assert_eq!(apply["code"], json!("AMBILIGHT_MODE_START_FAILED"));
    let reason = apply["details"].as_str().expect("a reason");
    assert!(reason.starts_with("LED_OUTPUT_WRITE_FAILED"), "{reason}");
}

/// Locked again before the hub was awake.
#[test]
fn a_lock_during_the_wait_keeps_the_mode_for_the_next_return() {
    let rig = on_the_strip(&[Usb]);
    rig.set_serial_connected(false);
    away(&rig, AwayEdge::Return);

    assert!(away(&rig, AwayEdge::Leave).is_some());
    assert!(!rig.state().outputs.waits_for_a_strip());
    strip_connects(&rig);
    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off, "nobody is there");

    rig.log.clear();
    away(&rig, AwayEdge::Return);
    lit_on(&rig, &[Usb]);
    let events = rig.log.events();
    let lit = events.iter().filter(|e| e.starts_with("mode:ambilight"));
    assert_eq!(lit.count(), 1, "{events:?}");
}

/// A light whose press was a while ago became ready behind the lock, and the room lit up for nobody.
#[test]
fn a_start_for_an_older_press_is_refused_while_the_lights_are_dark_for_a_user_who_is_away() {
    let rig = Rig::new(RigSetup::default());
    rig.app.manage(AwayWatch::default());
    let start = || {
        let request = ApplyOutputsRequest {
            mode: Some(solid()),
            targets: None,
            lights: None,
            origin: LightingOrigin::User,
            scene: None,
        };
        let applied = apply_outputs(rig.handle(), request, Some(true));
        block_on(applied).expect("apply resolves").status
    };
    away_changes(&rig, true);
    let refused = start();
    assert_eq!(refused.code, "OUTPUTS_REFUSED");
    assert!(refused.details.unwrap().contains("the user is away"));
    away_changes(&rig, false);
    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off, "nothing waited");

    assert_eq!(start().code, "OUTPUTS_APPLIED");
}

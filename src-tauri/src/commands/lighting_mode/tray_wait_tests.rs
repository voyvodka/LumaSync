//! A choice made in the tray before the page was there, and left to a wait of the launch. Where the wait
//! ends without light the user hears it once, in the words a tray choice that failed at once has; a
//! launch nobody pressed anything for stays as quiet as it was.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::async_runtime::block_on;

use super::app_light_life_tests::{closes, starts, with_the_rule};
use super::gone_output_tests::wait_until;
use super::hue_driver::HueAreaVerdict;
use super::outputs::park_tests::give_up_on_the_bridge;
use super::outputs::{
    apply_outputs_with, away_with, drop_local_output, lapse_strip_wait, note_hue_reachable,
    release_hue_with, tray_request, AwayEdge, Gone, LightingOrigin, LightingOutcome,
};
use super::scene_level_tests::{
    at_login, boot, night_from_the_tray, overtaken_by_the_launch, saved_ambilight, snapshot,
};
use super::snapshot::{BootHueRetryState, HueLeftOutReason, LightingPhase, OutputTarget};
use super::test_support::{Rig, Watchdog};
use super::tray_launch_tests::{
    before_the_strip, saved_kind, send, strip_connects, GATE, LATE, TAKEN,
};
use super::LightingModeKind;
use crate::app_light::saved::AppLight;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::test_wait::eventually_by;

const KEY_REFUSED: &str = "AUTH_INVALID_CREDENTIALS";

/// The window of the launch's wait for a strip is over.
fn no_strip_came(rig: &Rig) {
    let since = rig.state().outputs.waits_for_a_strip_since();
    lapse_strip_wait(&rig.handle(), since.expect("it is waited for"));
}

/// Every answer the page was shown, in order, each once.
fn answers(rig: &Rig) -> Vec<Value> {
    let mut seen: Vec<Value> = Vec::new();
    for snapshot in rig.published() {
        let told = &snapshot["lastOutcome"];
        if !told.is_null() && !seen.contains(told) {
            seen.push(told.clone());
        }
    }
    seen
}

fn told_once(rig: &Rig) -> LightingOutcome {
    wait_until("nobody said it", || {
        let snapshot = snapshot(rig);
        snapshot.last_outcome.is_some() && snapshot.phase == LightingPhase::Idle
    });
    // Told after it is written, so the snapshot can be ahead of the windows.
    wait_until("no window was told", || !answers(rig).is_empty());
    rig.wait_for_rest();
    let answers = answers(rig);
    assert_eq!(answers.len(), 1, "{answers:?}");
    let snapshot = snapshot(rig);
    assert_eq!(snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(snapshot.boot_hue_retry, None, "the answer says it");
    let told = snapshot.last_outcome.unwrap();
    assert_eq!(told.origin, LightingOrigin::Tray);
    assert_eq!(told.kind, LightingModeKind::Solid);
    told
}

fn hue_did_not_start(rig: &Rig, reason: HueLeftOutReason) {
    let told = told_once(rig);
    assert_eq!(told.status.code, "OUTPUTS_REFUSED");
    assert_eq!(told.status.details.as_deref(), Some("HUE_NOT_READY"));
    assert_eq!(told.outcome.hue_not_started, Some(reason));
}

fn no_strip_is_connected(rig: &Rig) {
    let told = told_once(rig);
    assert_eq!(told.status.code, "OUTPUTS_REFUSED");
    assert_eq!(told.status.details.as_deref(), Some("DEVICE_NOT_CONNECTED"));
    let apply = told.outcome.apply_status.expect("the page reads it there");
    assert_eq!(apply.code, "DEVICE_NOT_CONNECTED");
    assert_eq!(told.outcome.hue_not_started, None, "one sentence, not two");
}

/// The user's last word on what should run: the next launch and "turn on" bring it up.
fn the_scene_stays_saved(rig: &Rig) {
    assert_eq!(saved_kind(rig), json!("solid"));
    assert_eq!(rig.saved("lastLitKind"), Some(json!("solid")));
}

fn chosen_before_the_page(rig: &Rig) {
    send(rig, night_from_the_tray());
    send(rig, boot());
}

/// The area's wait runs on the clock and the thread of whoever asks: 25 s of it are over at once here.
fn paused<T>(work: impl std::future::Future<Output = T>) -> T {
    let clock = tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap();
    clock.block_on(work)
}

// ---------------------------------------------------------------------------
// Hue
// ---------------------------------------------------------------------------

/// The bridge answers and the stream does not open: the wait is over as it is set, and its one retry
/// comes to the same.
#[test]
fn a_scene_whose_bridge_answers_and_never_streams_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_bridge_answers_and_never_streams_is_told",
        Duration::from_secs(20),
    );
    for during in [true, false] {
        let rig = at_login(saved_ambilight(), &["hue"]);
        note_hue_reachable(&rig.handle(), true);
        rig.hue.script_starts(&[LATE; 4]);

        if during {
            overtaken_by_the_launch(&rig, night_from_the_tray());
        } else {
            chosen_before_the_page(&rig);
        }

        hue_did_not_start(&rig, HueLeftOutReason::Unreachable);
        the_scene_stays_saved(&rig);
    }
}

/// Another app held the area at the start. By the first look something else is wrong with it.
#[test]
fn a_scene_whose_area_was_held_and_is_no_use_after_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_area_was_held_and_is_no_use_after_is_told",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 4]);
    rig.hue.script_probes(&[HueAreaVerdict::Other]);

    chosen_before_the_page(&rig);

    hue_did_not_start(&rig, HueLeftOutReason::InUse);
    the_scene_stays_saved(&rig);
}

/// The area frees, and the start is refused for good.
#[test]
fn a_scene_whose_area_freed_and_refused_it_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_area_freed_and_refused_it_is_told",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.rescript_starts(&[
        (GATE, Some(TAKEN)),
        (GATE, Some(TAKEN)),
        (KEY_REFUSED, None),
    ]);

    chosen_before_the_page(&rig);

    hue_did_not_start(&rig, HueLeftOutReason::Auth);
}

#[test]
fn a_scene_whose_area_stays_held_is_told_in_place_of_the_launchs_notice() {
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 4]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy; 20]);
    let handle = rig.handle();
    paused(async {
        for request in [night_from_the_tray(), boot()] {
            apply_outputs_with(&handle, request).await.unwrap();
        }
        eventually_by(Duration::from_millis(500), "somebody says it", || {
            snapshot(&rig).last_outcome.is_some()
        })
        .await;
    });

    hue_did_not_start(&rig, HueLeftOutReason::InUse);
    assert!(
        rig.published()
            .iter()
            .all(|shown| shown["bootHueRetry"] != json!("gaveUp")),
        "it was said twice"
    );
}

/// The pairing went while the bridge was silent.
#[test]
fn a_scene_whose_bridge_answers_and_is_no_longer_paired_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_bridge_answers_and_is_no_longer_paired_is_told",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.script_starts(&[LATE; 4]);
    chosen_before_the_page(&rig);
    rig.seed(json!({ "lastHueAreaId": null }));

    note_hue_reachable(&rig.handle(), true);

    hue_did_not_start(&rig, HueLeftOutReason::Config);
}

#[test]
fn a_scene_whose_bridge_never_answers_is_told_in_place_of_the_launchs_notice() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_bridge_never_answers_is_told_in_place_of_the_launchs_notice",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    let window = Duration::from_millis(50);
    rig.state().outputs.set_boot_hue_park_window(window);
    rig.hue.script_starts(&[LATE; 4]);

    chosen_before_the_page(&rig);

    hue_did_not_start(&rig, HueLeftOutReason::Unreachable);
    the_scene_stays_saved(&rig);
    assert!(
        rig.published()
            .iter()
            .all(|shown| shown["bootHueRetry"] != json!("gaveUp")),
        "it was said twice"
    );
}

// ---------------------------------------------------------------------------
// The strip
// ---------------------------------------------------------------------------

/// Not plugged in, or its port was refused for a reason that is not called one (`Gone::Refused`).
#[test]
fn a_scene_whose_strip_never_comes_is_told() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    chosen_before_the_page(&rig);

    no_strip_came(&rig);

    no_strip_is_connected(&rig);
    the_scene_stays_saved(&rig);
    // Plugged in later, it stays dark: nobody expects the light any more.
    strip_connects(&rig);
    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_scene_whose_strip_connects_and_never_starts_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_strip_connects_and_never_starts_is_told",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    chosen_before_the_page(&rig);
    rig.fail_usb_writes(usize::MAX);

    strip_connects(&rig);

    let told = told_once(&rig);
    assert_eq!(told.status.code, "OUTPUTS_START_FAILED");
    let details = told.status.details.expect("a reason");
    assert!(details.starts_with("LED_OUTPUT_"), "{details}");
}

/// A loose cable: it answers the wait, and is off the list again by the turn it brings.
#[test]
fn a_scene_whose_strip_came_and_went_is_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_strip_came_and_went_is_told",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    chosen_before_the_page(&rig);
    let state = rig.state();
    let turn = state.hold_transition_for_tests();
    strip_connects(&rig);
    rig.set_serial_connected(false);
    drop(turn);

    no_strip_is_connected(&rig);
}

/// The saved port is refused while its strip is waited for, with no Hue to stand in for it.
#[test]
fn a_scene_whose_port_is_refused_during_the_wait_is_told() {
    let mut saved = saved_ambilight();
    saved["lastHueAreaId"] = Value::Null;
    let rig = before_the_strip(saved, &["usb"]);
    chosen_before_the_page(&rig);

    block_on(drop_local_output(&rig.handle(), Gone::Refused)).unwrap();

    assert_eq!(told_once(&rig).status.code, "OUTPUTS_START_FAILED");
    the_scene_stays_saved(&rig);
}

// ---------------------------------------------------------------------------
// Both late: the last wait to end speaks
// ---------------------------------------------------------------------------

#[test]
fn a_scene_that_waits_for_both_is_told_once_whichever_ends_last() {
    let _watchdog = Watchdog::arm(
        "a_scene_that_waits_for_both_is_told_once_whichever_ends_last",
        Duration::from_secs(20),
    );
    for strip_last in [true, false] {
        let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
        rig.hue.script_starts(&[LATE; 4]);
        chosen_before_the_page(&rig);
        assert!(rig.state().outputs.waits_for_a_strip());
        assert!(rig.state().outputs.waits_for_the_bridge());
        let hue_ends = || {
            let entered = rig.hue.starts_entered();
            note_hue_reachable(&rig.handle(), true);
            wait_until("Hue was never asked again", || {
                rig.hue.starts_entered() > entered
                    && snapshot(&rig).phase == LightingPhase::Idle
                    && !rig.hue.streaming()
            });
            // Its turn has let go of the lights.
            block_on(async { drop(rig.state().transitions.lock().await) });
        };

        if strip_last {
            hue_ends();
            assert_eq!(
                answers(&rig),
                Vec::<Value>::new(),
                "the strip can still come"
            );
            no_strip_came(&rig);
            no_strip_is_connected(&rig);
        } else {
            no_strip_came(&rig);
            assert_eq!(answers(&rig), Vec::<Value>::new(), "Hue can still come");
            hue_ends();
            hue_did_not_start(&rig, HueLeftOutReason::Unreachable);
        }
        the_scene_stays_saved(&rig);
    }
}

/// The area's first look can be over before the launch's turn has set its wait for the strip.
#[test]
fn a_scene_whose_area_is_no_use_still_waits_for_its_strip() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_area_is_no_use_still_waits_for_its_strip",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
    rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 4]);
    rig.hue.script_probes(&[HueAreaVerdict::Other]);

    let handle = rig.handle();
    // On one thread the look is over at the turn's first pause, before that wait.
    paused(async {
        for request in [night_from_the_tray(), boot()] {
            apply_outputs_with(&handle, request).await.unwrap();
        }
        while rig.hue.probes_made() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        drop(rig.state().transitions.lock().await);
        tokio::time::sleep(Duration::from_millis(10)).await;
    });

    assert_eq!(answers(&rig), Vec::<Value>::new());
    no_strip_came(&rig);
    no_strip_is_connected(&rig);
}

/// The strip brings it up, so the bridge that never answers is the launch's news, as it always was.
#[test]
fn a_scene_that_one_light_brought_up_is_not_called_failed() {
    let _watchdog = Watchdog::arm(
        "a_scene_that_one_light_brought_up_is_not_called_failed",
        Duration::from_secs(20),
    );
    let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
    rig.hue.script_starts(&[LATE; 6]);
    chosen_before_the_page(&rig);

    strip_connects(&rig);
    wait_until("the scene never came up", || {
        snapshot(&rig).active_targets == [OutputTarget::Usb]
    });
    block_on(give_up_on_the_bridge(&rig.handle()));
    assert_eq!(
        snapshot(&rig).boot_hue_retry,
        Some(BootHueRetryState::GaveUp)
    );

    assert_eq!(answers(&rig), Vec::<Value>::new());
}

// ---------------------------------------------------------------------------
// Whatever comes in between
// ---------------------------------------------------------------------------

/// A page that reloads and a lock each set the wait anew.
#[test]
fn a_scene_whose_wait_was_set_anew_is_told_all_the_same() {
    for reload in [true, false] {
        let rig = before_the_strip(saved_ambilight(), &["usb"]);
        chosen_before_the_page(&rig);
        if reload {
            send(&rig, boot());
        } else {
            block_on(away_with(&rig.handle(), AwayEdge::Leave)).unwrap();
            // Behind the lock a page that reloads finds nothing to bring up.
            send(&rig, boot());
            block_on(away_with(&rig.handle(), AwayEdge::Return)).unwrap();
        }
        assert_eq!(answers(&rig), Vec::<Value>::new());

        no_strip_came(&rig);

        no_strip_is_connected(&rig);
    }
}

/// An app has the lights for a while, and its light is nobody's answer to the press.
#[test]
fn a_scene_whose_wait_was_held_for_an_app_is_told_all_the_same() {
    for reload in [false, true] {
        let rig = before_the_strip(saved_ambilight(), &["usb"]);
        with_the_rule(&rig);
        chosen_before_the_page(&rig);

        starts(&rig, &AppLight::Kind(LightingModeKind::Off)).unwrap();
        assert!(!rig.state().outputs.waits_for_a_strip());
        if reload {
            send(&rig, boot());
        }
        closes(&rig);
        assert_eq!(answers(&rig), Vec::<Value>::new());

        no_strip_came(&rig);

        no_strip_is_connected(&rig);
        the_scene_stays_saved(&rig);
    }
}

#[test]
fn a_scene_whose_held_area_refused_an_app_too_is_told_all_the_same() {
    let _watchdog = Watchdog::arm(
        "a_scene_whose_held_area_refused_an_app_too_is_told_all_the_same",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    with_the_rule(&rig);
    rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 6]);
    rig.hue.script_probes(&[HueAreaVerdict::Other; 4]);
    let looks = rig.hue.hold_probes();
    chosen_before_the_page(&rig);

    starts(&rig, &AppLight::Scene("campfire".into())).unwrap_err();
    assert_eq!(answers(&rig), Vec::<Value>::new());
    looks.add_permits(8);

    hue_did_not_start(&rig, HueLeftOutReason::InUse);
    the_scene_stays_saved(&rig);
}

/// The app closes behind a lock, so its end sets no wait and the return does.
#[test]
fn a_scene_given_back_behind_a_lock_is_told_all_the_same() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    with_the_rule(&rig);
    chosen_before_the_page(&rig);
    starts(&rig, &AppLight::Kind(LightingModeKind::Off)).unwrap();
    block_on(away_with(&rig.handle(), AwayEdge::Leave)).unwrap();
    closes(&rig);
    block_on(away_with(&rig.handle(), AwayEdge::Return)).unwrap();
    assert_eq!(answers(&rig), Vec::<Value>::new());

    no_strip_came(&rig);

    no_strip_is_connected(&rig);
}

/// The app's light could not come back after a lock and waits for the strip. That wait is the scene's once
/// the app has closed.
#[test]
fn a_scene_that_takes_over_the_wait_of_an_app_is_told_all_the_same() {
    let rig = before_the_strip(saved_ambilight(), &["usb", "hue"]);
    with_the_rule(&rig);
    rig.hue.script_starts(&[LATE; 2]);
    chosen_before_the_page(&rig);
    assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Off);
    starts(&rig, &AppLight::Scene("campfire".into())).unwrap();
    block_on(away_with(&rig.handle(), AwayEdge::Leave)).unwrap();
    rig.hue.rescript_starts(&[(LATE, None); 4]);
    block_on(away_with(&rig.handle(), AwayEdge::Return)).unwrap();
    assert!(rig.state().outputs.holds_app_light());
    assert!(rig.state().outputs.waits_for_a_strip());

    closes(&rig);
    assert_eq!(answers(&rig), Vec::<Value>::new());
    no_strip_came(&rig);

    no_strip_is_connected(&rig);
}

/// Whoever says what should run, or takes the light out, is looking at the lights.
#[test]
fn a_scene_whose_wait_was_taken_back_is_not_told() {
    let rig = before_the_strip(saved_ambilight(), &["usb"]);
    chosen_before_the_page(&rig);
    let since = rig.state().outputs.waits_for_a_strip_since().unwrap();
    send(&rig, tray_request(LightingModeKind::Off));
    lapse_strip_wait(&rig.handle(), since);
    let told = answers(&rig);
    assert_eq!(told.len(), 1, "{told:?}");
    assert_eq!(told[0]["kind"], json!("off"));
    drop(rig);

    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.script_starts(&[LATE; 4]);
    chosen_before_the_page(&rig);
    let trigger = HueRuntimeTriggerSource::DeviceSurface;
    block_on(release_hue_with(&rig.handle(), trigger)).unwrap();
    // The scene is over: a launch after it is nobody's choice.
    rig.hue.rescript_starts(&[(KEY_REFUSED, None); 4]);
    send(&rig, boot());
    assert_eq!(answers(&rig), Vec::<Value>::new());
}

#[test]
fn a_launch_nobody_pressed_anything_for_ends_its_waits_as_quietly_as_ever() {
    let _watchdog = Watchdog::arm(
        "a_launch_nobody_pressed_anything_for_ends_its_waits_as_quietly_as_ever",
        Duration::from_secs(20),
    );
    // The bridge answers, and its stream never opens.
    let rig = at_login(saved_ambilight(), &["hue"]);
    note_hue_reachable(&rig.handle(), true);
    rig.hue.script_starts(&[LATE; 4]);
    send(&rig, boot());
    wait_until("Hue was never asked again", || {
        rig.hue.starts_entered() == 2 && snapshot(&rig).phase == LightingPhase::Idle
    });
    block_on(async { drop(rig.state().transitions.lock().await) });
    assert_eq!(answers(&rig), Vec::<Value>::new());
    drop(rig);

    // It never answers.
    let rig = at_login(saved_ambilight(), &["hue"]);
    let window = Duration::from_millis(50);
    rig.state().outputs.set_boot_hue_park_window(window);
    rig.hue.script_starts(&[LATE; 4]);
    send(&rig, boot());
    wait_until("the wait never gave up", || {
        snapshot(&rig).boot_hue_retry == Some(BootHueRetryState::GaveUp)
    });
    assert_eq!(answers(&rig), Vec::<Value>::new());
    drop(rig);

    // The strip never comes, or comes and does not start.
    for connects in [false, true] {
        let rig = before_the_strip(saved_ambilight(), &["usb"]);
        send(&rig, boot());
        if connects {
            rig.fail_usb_writes(usize::MAX);
            let before = snapshot(&rig).revision;
            strip_connects(&rig);
            wait_until("the strip was never asked", || {
                let snapshot = snapshot(&rig);
                snapshot.revision > before + 2 && snapshot.phase == LightingPhase::Idle
            });
        } else {
            no_strip_came(&rig);
        }
        assert_eq!(answers(&rig), Vec::<Value>::new());
        assert_eq!(snapshot(&rig).usb_held_out_reason, None);
        assert_eq!(saved_kind(&rig), json!("ambilight"));
    }
}

#[test]
fn a_scene_that_still_waits_is_not_told() {
    let _watchdog = Watchdog::arm(
        "a_scene_that_still_waits_is_not_told",
        Duration::from_secs(20),
    );
    let rig = at_login(saved_ambilight(), &["hue"]);
    rig.hue.rescript_starts(&[(GATE, Some(TAKEN)); 4]);
    rig.hue.script_probes(&[HueAreaVerdict::Busy]);
    // The second look is never answered: the paused clock runs on while a turn waits for another thread, and
    // the whole wait could be over by the time it is read.
    rig.hue.hold_probes().add_permits(1);
    let handle = rig.handle();
    paused(async {
        for request in [night_from_the_tray(), boot()] {
            apply_outputs_with(&handle, request).await.unwrap();
        }
        // Said after the look at the area that it follows from.
        while snapshot(&rig).boot_hue_retry != Some(BootHueRetryState::Waiting) {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    });
    assert_eq!(answers(&rig), Vec::<Value>::new());
}

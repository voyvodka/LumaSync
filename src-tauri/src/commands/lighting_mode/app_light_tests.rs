//! The light of an app, told one thing at a time: how the lights are handed back, what a refused start
//! leaves and says, and answers of the rule that cross with somebody else's.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};
use tauri::Manager;

use super::app_light_life_tests::{
    ambilight, apps, boot, choose, closes, kind_only, request, retune, save, scenes, send, solid,
    starts, strip_comes, strip_goes, with_the_rule, YOURS,
};
use super::gone_output_tests::{away_changes, light_a_test, wait_until};
use super::led_test_pattern::stop_led_test_pattern;
use super::outputs::{
    apply_outputs_with, prepare_away, restart_hue_with, tray_looks, AppLighting,
    ApplyOutputsRequest, AwayEdge, LightingOrigin, LightingOutcome,
};
use super::picture_press_tests::strip_is_dark;
use super::snapshot::HueLeftOutReason;
use super::test_support::{Rig, RigSetup, Watchdog};
use super::tuning::ScenePlay;
use super::LightingModeKind;
use crate::app_light::desktop::{Desktop, Seen, Stands, WindowId};
use crate::app_light::key::AppKey;
use crate::app_light::saved::{AppLight, AppRule, AppRules};
use crate::app_light::watch::{AppLights, Lights, NotStarted};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

fn scene(id: &str) -> AppLight {
    AppLight::Scene(id.to_string())
}

fn rig_with(setup: RigSetup) -> Rig {
    let rig = Rig::new(setup);
    with_the_rule(&rig);
    rig
}

fn rig() -> Rig {
    rig_with(RigSetup::default())
}

/// The user lit `targets` once and switched them off.
fn off(rig: &Rig, targets: &[&str]) {
    choose(rig, solid(40, YOURS), Some(targets));
    choose(rig, kind_only(LightingModeKind::Off), None);
    rig.log.clear();
}

fn running(rig: &Rig) -> LightingModeKind {
    rig.state().snapshot.read().mode.kind
}

/// Why the light did not start, as the list would say it.
fn why(answer: Result<(), NotStarted>) -> LightingOutcome {
    *answer.unwrap_err().0.expect("a reason")
}

fn black(packet: &[u8]) -> bool {
    packet.iter().skip(5).take(3).all(|byte| *byte == 0)
}

fn wait_for_the_choice(
    rig: &Rig,
    chosen: ApplyOutputsRequest,
) -> JoinHandle<Result<super::outputs::ApplyOutputsResult, String>> {
    let app = rig.handle();
    let before = apps(rig).heard_for_tests().len();
    let chosen = spawn(async move { apply_outputs_with(&app, chosen).await });
    wait_until("the choice never arrived", || {
        apps(rig).heard_for_tests().len() > before
    });
    chosen
}

fn start_behind(rig: &Rig, light: AppLight) -> JoinHandle<bool> {
    let turn = apps(rig).turn_for_tests();
    let lighting = AppLighting(rig.handle());
    spawn_blocking(move || lighting.start(&light, &turn).is_ok())
}

fn close_behind(rig: &Rig) -> JoinHandle<()> {
    let turn = apps(rig).turn_for_tests();
    let lighting = AppLighting(rig.handle());
    spawn_blocking(move || lighting.give_back(&turn))
}

// ---------------------------------------------------------------------------
// Handing back over lights that were off
// ---------------------------------------------------------------------------

/// "Off turns the lights off" is about an Off. The lamps may have been on from the Hue app.
#[test]
fn over_off_the_strip_gets_one_black_frame_and_the_lamps_go_back_to_how_they_were() {
    for behavior in [None, Some("turnOff"), Some("restore")] {
        let rig = rig();
        if let Some(behavior) = behavior {
            rig.seed(json!({ "hueOffBehavior": behavior }));
        }
        off(&rig, &["usb", "hue"]);
        let stops = rig.hue.stop_lights().len();
        starts(&rig, &scene("campfire")).unwrap();
        assert!(rig.hue.streaming());
        let lit = rig.log.packets().len();
        assert!(!strip_is_dark(&rig));

        closes(&rig);

        assert_eq!(running(&rig), LightingModeKind::Off);
        let after = rig.log.packets().split_off(lit);
        assert_eq!(after.len(), 1, "{behavior:?}");
        assert!(black(&after[0].1));
        assert_eq!(
            rig.hue.stop_lights()[stops..],
            [HueLightsAfterStop::Restore],
            "{behavior:?}"
        );
        assert!(!rig.hue.streaming());
    }
}

/// A plain Off there would switch the lamps off, and that would be what the end of the app found.
#[test]
fn a_lock_under_an_apps_light_over_off_hands_the_lights_back_too() {
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    let stops = rig.hue.stop_lights().len();
    starts(&rig, &scene("film")).unwrap();

    away_changes(&rig, true);
    wait_until("the lights stay on", || {
        running(&rig) == LightingModeKind::Off
    });
    wait_until("Hue stays on", || !rig.hue.streaming());
    assert!(strip_is_dark(&rig));
    rig.wait_for_rest();

    away_changes(&rig, false);
    wait_until("the app's light never came back", || {
        running(&rig) == LightingModeKind::Ambilight && rig.hue.streaming()
    });
    closes(&rig);
    wait_until("the lights stay on", || !rig.hue.streaming());
    let stops = &rig.hue.stop_lights()[stops..];
    assert!(
        stops
            .iter()
            .all(|lights| *lights == HueLightsAfterStop::Restore),
        "{stops:?}"
    );
}

/// Between the mark that the user is away and the return's ticket nothing would say that the light comes
/// back, and it would be lit as nobody's.
#[test]
fn an_apps_light_never_counts_as_ended_while_the_user_comes_back() {
    let rig = rig();
    off(&rig, &["usb"]);
    starts(&rig, &scene("campfire")).unwrap();
    away_changes(&rig, true);
    rig.wait_for_rest();
    let state = rig.state();
    let outputs = &state.outputs;
    let app = rig.handle();

    let ended = std::thread::scope(|scope| {
        let held = outputs.hold_the_return_for_tests();
        scope.spawn(move || prepare_away(&app, AwayEdge::Return));
        wait_until("the return never began", || !outputs.is_away_for_tests());
        let ended = outputs.takes_off_for_an_end_for_tests();
        drop(held);
        ended
    });
    assert!(!ended);
}

/// The strip's own turn runs on the newest ticket, which is the return's.
#[test]
fn a_strip_that_connects_ahead_of_the_return_leaves_the_apps_light_to_it() {
    let rig = rig();
    off(&rig, &["usb"]);
    starts(&rig, &scene("campfire")).unwrap();
    away_changes(&rig, true);
    rig.wait_for_rest();

    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("something to light");
    strip_comes(&rig);
    rig.wait_for_rest();
    assert!(rig.state().outputs.holds_app_light());

    block_on(back.run(&rig.handle())).unwrap();
    assert_eq!(running(&rig), LightingModeKind::Solid);
    closes(&rig);
    assert_eq!(running(&rig), LightingModeKind::Off);
}

/// A return that comes in between would light what the app's light was before.
#[test]
fn an_apps_light_changed_while_away_leaves_nothing_older_to_return_to() {
    let rig = rig();
    off(&rig, &["usb"]);
    starts(&rig, &scene("campfire")).unwrap();
    away_changes(&rig, true);
    rig.wait_for_rest();

    let state = rig.state();
    let is_away = state
        .outputs
        .is_away_after_a_change_for_tests(LightingModeKind::Effect);
    assert_eq!(is_away, Some(false));
}

fn wled() -> WledSinkConfig {
    WledSinkConfig {
        ip: "127.0.0.1".parse().expect("loopback"),
        port: 9,
        led_count: 1,
        protocol: WledProtocol::Drgb,
    }
}

/// It leaves live mode by itself and goes back to its own light, which a switch-off would end.
#[test]
fn a_wled_device_is_let_go_of_without_being_switched_off() {
    let rig = rig_with(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    rig.app.state::<LocalOutputRegistry>().wled_bound(wled());
    off(&rig, &["usb"]);
    let ends: [fn(&Rig); 3] = [
        closes,
        |rig| {
            away_changes(rig, true);
            wait_until("the lights stay on", || {
                running(rig) == LightingModeKind::Off
            });
            rig.wait_for_rest();
            away_changes(rig, false);
            wait_until("it never came back", || {
                running(rig) != LightingModeKind::Off
            });
            closes(rig);
        },
        |rig| {
            rig.state().mark_closing();
            super::stop_lighting_blocking(&rig.handle()).unwrap();
        },
    ];
    for end in ends {
        starts(&rig, &scene("campfire")).unwrap();

        end(&rig);

        assert_eq!(rig.running().kind, LightingModeKind::Off);
        let events = rig.log.events();
        assert!(
            !events.iter().any(|event| event.starts_with("wled:off")),
            "{events:?}"
        );
    }
}

/// The light of an app that the user switches off by hand is any light: the lamps go out.
#[test]
fn an_off_by_hand_under_an_apps_light_is_an_off() {
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    starts(&rig, &scene("campfire")).unwrap();

    choose(&rig, kind_only(LightingModeKind::Off), None);

    assert!(strip_is_dark(&rig));
    assert_eq!(
        rig.hue.stop_lights().last(),
        Some(&HueLightsAfterStop::TurnOff)
    );
    closes(&rig);
    assert_eq!(running(&rig), LightingModeKind::Off);
}

// ---------------------------------------------------------------------------
// Nothing of it is saved
// ---------------------------------------------------------------------------

#[test]
fn an_apps_light_and_everything_changed_under_it_writes_nothing() {
    let rig = rig();
    choose(&rig, ambilight(1.0), Some(&["usb"]));
    rig.wait_for_rest();
    let written = rig.written_keys();

    starts(&rig, &scene("film")).unwrap();
    let mut look = rig.state().snapshot.read().mode;
    look.stamp_brightness(0.9);
    retune(&rig, look, None);
    save(&rig, json!({ "lightingIntensityPreset": "intense" }));

    let running = rig.running().ambilight.unwrap();
    assert_eq!(
        serde_json::to_value(running.lighting_smoothing_preset).unwrap(),
        "intense",
        "the light never got the response"
    );
    assert_eq!(rig.written_keys(), written);
    assert_eq!(rig.saved("lightingIntensityPreset"), None);

    closes(&rig);
    rig.wait_for_the_settings();
    let running = rig.running().ambilight.unwrap();
    assert_eq!(
        serde_json::to_value(running.lighting_smoothing_preset).unwrap(),
        "moderate"
    );
    assert_eq!(running.brightness, 0.8);
}

/// How late the screen shows its picture is no part of a look.
#[test]
fn the_delay_set_under_an_apps_light_stays() {
    let rig = rig();
    choose(&rig, ambilight(1.0), Some(&["usb"]));
    starts(&rig, &scene("film")).unwrap();
    let mut look = rig.state().snapshot.read().mode;
    look.ambilight.as_mut().unwrap().output_delay_ms = Some(120);
    retune(&rig, look, None);

    wait_until("the delay was not saved", || {
        rig.saved("lightingMode")
            .is_some_and(|saved| saved["ambilight"]["outputDelayMs"] == json!(120))
    });
    closes(&rig);

    assert_eq!(rig.running().ambilight.unwrap().output_delay_ms, Some(120));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["ambilight"]["saturation"], json!(1.0), "{saved}");
}

#[test]
fn a_mode_pressed_under_an_apps_light_has_the_users_own_look() {
    let rig = rig();
    choose(&rig, ambilight(1.0), Some(&["usb"]));
    starts(&rig, &scene("film")).unwrap();

    choose(&rig, kind_only(LightingModeKind::Ambilight), None);

    let running = rig.running().ambilight.unwrap();
    assert_eq!(
        (running.brightness, running.saturation),
        (0.8, Some(1.0)),
        "it took over the app's"
    );
    closes(&rig);
    assert_eq!(rig.running().ambilight.unwrap().saturation, Some(1.0));
}

// ---------------------------------------------------------------------------
// A light that does not start
// ---------------------------------------------------------------------------

#[test]
fn with_no_output_nothing_is_touched_and_the_words_are_a_choices() {
    let rig = rig_with(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    rig.seed(json!({ "lastOutputTargets": ["usb"] }));
    boot(&rig);
    rig.log.clear();

    let why = why(starts(&rig, &scene("campfire")));

    assert_eq!(why.status.code, "OUTPUTS_REFUSED");
    let gate = why.outcome.apply_status.expect("what a choice reads");
    assert_eq!(gate.code, "DEVICE_NOT_CONNECTED");
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
    assert!(rig.state().snapshot.read().last_outcome.is_none());
}

/// The strip is there and is only switched off, so nothing is said of one that is missing.
#[test]
fn with_every_light_switched_off_the_answer_is_not_that_a_strip_is_missing() {
    let rig = rig();
    off(&rig, &["usb"]);
    send(&rig, request(None, Some(&[]), LightingOrigin::User, None));

    let why = why(starts(&rig, &scene("campfire")));

    assert_eq!(why.status.code, "OUTPUTS_NO_LIGHTS", "as a choice has it");
    assert!(why.outcome.apply_status.is_none());
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
}

#[test]
fn hue_alone_says_why_it_was_not_asked() {
    let rig = rig();
    off(&rig, &["hue"]);
    rig.seed(json!({ "lastHueBridge": null, "lastHueAreaId": null }));

    let why = why(starts(&rig, &scene("campfire")));

    assert_eq!(why.status.code, "OUTPUTS_REFUSED");
    assert_eq!(why.outcome.hue_not_started, Some(HueLeftOutReason::Config));
    assert!(!rig.hue.streaming());
}

/// The tray's brackets are about a press, which brings the user's own look; its percent is what runs.
#[test]
fn under_an_apps_light_the_tray_names_the_users_own_colour_at_the_runs_brightness() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    choose(&rig, kind_only(LightingModeKind::Ambilight), None);
    starts(&rig, &AppLight::Kind(LightingModeKind::Solid)).unwrap();
    retune(&rig, solid(90, 0.6), None);

    let looks = tray_looks(&rig.handle());

    assert_eq!(looks.solid.unwrap().r, 40);
    assert_eq!(looks.brightness, Some(0.6));
}

/// Lights says by it that a change lasts for that run alone.
#[test]
fn the_windows_are_told_whose_light_runs() {
    let rig = rig();
    let for_app = || rig.state().snapshot.read().for_app;
    choose(&rig, ambilight(1.1), Some(&["usb"]));
    assert!(!for_app());

    // The same light as the one that runs.
    starts(&rig, &AppLight::Kind(LightingModeKind::Ambilight)).unwrap();
    assert!(for_app());
    closes(&rig);
    assert!(!for_app());

    starts(&rig, &scene("campfire")).unwrap();
    assert!(for_app());
    let run = rig.state().snapshot.read();
    choose(&rig, solid(40, YOURS), None);
    assert!(!for_app());
    assert!(rig.state().snapshot.read().revision > run.revision);

    starts(&rig, &scene("film")).unwrap();
    let response = rig.running().ambilight.unwrap().lighting_smoothing_preset;
    assert_eq!(
        rig.state()
            .snapshot
            .read()
            .mode
            .ambilight
            .unwrap()
            .lighting_smoothing_preset,
        response
    );
    strip_goes(&rig);
    wait_until("its strip went and the light with it", || !for_app());

    // Off over lights that are off asks nothing of them.
    let off = AppLight::Kind(LightingModeKind::Off);
    starts(&rig, &off).unwrap();
    assert!(for_app());
    closes(&rig);
    assert!(!for_app());
}

#[test]
fn a_strip_without_a_layout_is_lit_by_the_light_of_an_app() {
    let rig = rig_with(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    });
    rig.seed(json!({ "lastOutputTargets": ["usb"] }));
    boot(&rig);

    starts(&rig, &scene("campfire")).unwrap();

    wait_until("it is lit", || !rig.log.packets().is_empty());
}

/// The bridge is asked, and answers that another app has the area.
#[test]
fn a_bridge_that_is_taken_says_so_and_leaves_the_lights_off() {
    let rig = rig();
    off(&rig, &["hue"]);
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "gate; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER",
    );

    let why = why(starts(&rig, &scene("campfire")));

    assert_eq!(why.outcome.hue_not_started, Some(HueLeftOutReason::InUse));
    assert_eq!(why.kind, LightingModeKind::Solid);
    assert!(!rig.hue.streaming());
    let shown = rig.state().snapshot.read();
    assert_eq!(shown.mode.kind, LightingModeKind::Off);
    assert!(shown
        .last_outcome
        .is_none_or(|told| told.status.code == "OUTPUTS_APPLIED"));

    // A choice asks the bridge anew, as if no app had.
    choose(&rig, solid(40, YOURS), None);
    assert!(rig.hue.streaming());
}

/// The start ends what ran before it fails, so that has to be put back.
#[test]
fn what_ran_is_back_after_a_screen_that_could_not_be_seen_and_a_strip_that_would_not_open() {
    for fails in ["screen", "strip"] {
        let rig = rig();
        choose(&rig, solid(40, YOURS), Some(&["usb"]));
        let light = if fails == "screen" {
            rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
            scene("film")
        } else {
            // The write, and the one after the port was opened again for it.
            rig.fail_usb_writes(2);
            scene("campfire")
        };

        let why = why(starts(&rig, &light));

        assert_eq!(why.status.code, "OUTPUTS_START_FAILED", "{fails}");
        let running = rig.running();
        assert_eq!(running.kind, LightingModeKind::Solid, "{fails}");
        assert_eq!(running.solid.unwrap().r, 40, "{fails}");
        assert!(!rig.state().outputs.holds_app_light());
        let saved = rig.saved("lightingMode").unwrap();
        assert_eq!(saved["solid"]["r"], json!(40));
    }
}

#[test]
fn another_light_that_does_not_start_leaves_the_apps_first_one_on() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    starts(&rig, &scene("campfire")).unwrap();
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    assert!(starts(&rig, &scene("film")).is_err());

    assert_eq!(rig.running().solid.unwrap().r, 250);
    closes(&rig);
    assert_eq!(rig.running().solid.unwrap().r, 40);
}

/// The light was over all the same: the choice said so.
#[test]
fn a_choice_that_is_refused_under_an_apps_light_brings_back_what_was_there_before() {
    for over_off in [false, true] {
        let rig = rig();
        if over_off {
            off(&rig, &["usb"]);
        } else {
            choose(&rig, solid(40, YOURS), Some(&["usb"]));
        }
        starts(&rig, &scene("party")).unwrap();
        rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

        choose(&rig, kind_only(LightingModeKind::Ambilight), None);

        let told = rig.state().snapshot.read().last_outcome.unwrap();
        assert_eq!(told.kind, LightingModeKind::Ambilight);
        assert!(!told.status.code.starts_with("OUTPUTS_APPLIED"));
        assert!(!rig.state().outputs.holds_app_light());
        // The start had ended the app's light before it failed, as it would have any mode.
        assert_ne!(rig.running().kind, LightingModeKind::Effect);
    }
}

/// Refused before anything was touched, which would leave the app's light on.
#[test]
fn a_choice_that_no_output_takes_does_not_leave_the_apps_light_on() {
    for over_off in [false, true] {
        let rig = rig();
        if over_off {
            off(&rig, &["usb"]);
        } else {
            choose(&rig, solid(40, YOURS), Some(&["usb"]));
        }
        starts(&rig, &scene("campfire")).unwrap();
        // The watcher has not called it lost yet.
        rig.set_serial_connected(false);

        choose(&rig, kind_only(LightingModeKind::Ambilight), None);

        let told = rig.state().snapshot.read().last_outcome.unwrap();
        assert_eq!(told.status.code, "OUTPUTS_REFUSED");
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        assert!(strip_is_dark(&rig), "over off: {over_off}");
    }
}

#[test]
fn a_choice_over_the_light_of_an_app_takes_in_a_strip_without_a_layout() {
    let rig = rig_with(RigSetup {
        calibrated: false,
        ..RigSetup::default()
    });
    choose(&rig, solid(40, YOURS), Some(&["hue"]));
    starts(&rig, &scene("campfire")).unwrap();

    choose(
        &rig,
        kind_only(LightingModeKind::Ambilight),
        Some(&["usb", "hue"]),
    );

    let told = rig.state().snapshot.read().last_outcome.unwrap();
    assert_eq!(told.status.code, "OUTPUTS_APPLIED");
    assert!(rig.hue.streaming());
    wait_until("the strip is lit too", || !rig.log.packets().is_empty());
}

// ---------------------------------------------------------------------------
// Answers that cross
// ---------------------------------------------------------------------------

#[test]
fn an_answer_made_before_a_choice_by_hand_does_nothing() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    let turn = apps(&rig).turn_for_tests();
    choose(&rig, ambilight(1.0), None);

    let started = AppLighting(rig.handle()).start(&scene("campfire"), &turn);

    assert!(started.unwrap_err().0.is_none(), "nothing was refused");
    assert_eq!(running(&rig), LightingModeKind::Ambilight);
}

/// The bridge takes its time with the app's light, and the user does not wait for it.
#[test]
fn a_choice_by_hand_during_a_slow_start_has_the_lights() {
    let _watchdog = Watchdog::arm(
        "a_choice_by_hand_during_a_slow_start_has_the_lights",
        Duration::from_secs(30),
    );
    for kind in [LightingModeKind::Off, LightingModeKind::Ambilight] {
        let rig = rig();
        off(&rig, &["usb", "hue"]);
        let gate = rig.hue.hold_starts();
        let entered = rig.hue.starts_entered();
        let started = start_behind(&rig, scene("campfire"));
        wait_until("the bridge was not asked", || {
            rig.hue.starts_entered() > entered
        });
        let origin = LightingOrigin::User;
        let chosen = wait_for_the_choice(&rig, request(Some(kind_only(kind)), None, origin, None));
        rig.wait_in_the_queue(1);
        gate.add_permits(8);

        block_on(chosen).unwrap().unwrap();
        assert!(!block_on(started).unwrap(), "{kind:?}");

        assert_eq!(running(&rig), kind);
        assert!(!rig.state().outputs.holds_app_light());
        let saved = rig.saved("lightingMode").unwrap();
        assert_eq!(saved["kind"], json!(kind));
        assert_eq!(saved["solid"]["r"], json!(40), "{saved}");
    }
}

/// The queue at the lights is fair, so a choice made before the app came to the front is through by then.
#[test]
fn a_start_waits_for_the_choice_before_it() {
    let _watchdog = Watchdog::arm(
        "a_start_waits_for_the_choice_before_it",
        Duration::from_secs(30),
    );
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    let entered = rig.hue.starts_entered();
    let gate = rig.hue.hold_starts();
    let origin = LightingOrigin::User;
    let mode = kind_only(LightingModeKind::Ambilight);
    let chosen = wait_for_the_choice(&rig, request(Some(mode), None, origin, None));
    wait_until("the bridge was not asked", || {
        rig.hue.starts_entered() > entered
    });
    let started = start_behind(&rig, scene("campfire"));
    rig.wait_in_the_queue(1);
    gate.add_permits(8);

    block_on(chosen).unwrap().unwrap();
    assert!(block_on(started).unwrap());

    assert_eq!(rig.running().solid.unwrap().r, 250);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], "ambilight");
    closes(&rig);
    assert_eq!(running(&rig), LightingModeKind::Ambilight);
}

/// It has its ticket and is still on its way to the queue: a start that slipped in would take its turn.
#[test]
fn a_start_does_not_slip_in_before_a_request_on_its_way() {
    let _watchdog = Watchdog::arm(
        "a_start_does_not_slip_in_before_a_request_on_its_way",
        Duration::from_secs(30),
    );
    let rig = rig();
    off(&rig, &["usb"]);
    let request = rig.state().outputs.request_on_its_way_for_tests();
    let started = rig.let_it_look(|| start_behind(&rig, scene("campfire")));
    assert!(!rig.state().outputs.holds_app_light());

    rig.state().outputs.answered_for_tests(request);
    assert!(block_on(started).unwrap());
    assert_eq!(rig.running().solid.unwrap().r, 250);
}

/// An output switched off while the bridge is asked for the app's light: that turn starts it.
#[test]
fn a_start_an_output_change_took_the_turn_from_runs_in_that_one() {
    let _watchdog = Watchdog::arm(
        "a_start_an_output_change_took_the_turn_from_runs_in_that_one",
        Duration::from_secs(30),
    );
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    let gate = rig.hue.hold_starts();
    let entered = rig.hue.starts_entered();
    let started = start_behind(&rig, scene("campfire"));
    wait_until("the bridge was not asked", || {
        rig.hue.starts_entered() > entered
    });
    let app = rig.handle();
    let switched = request(None, Some(&["usb"]), LightingOrigin::User, None);
    let switched = spawn(async move { apply_outputs_with(&app, switched).await });
    wait_until("the start goes on", || rig.hue.start_unwanted());
    gate.add_permits(8);
    block_on(switched).unwrap().unwrap();

    assert!(block_on(started).unwrap());

    let running = rig.running();
    assert_eq!(running.solid.unwrap().r, 250);
    assert_eq!(running.targets, Some(vec!["usb".to_string()]));
    closes(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn nothing_starts_or_ends_while_a_test_has_the_lights() {
    let _watchdog = Watchdog::arm(
        "nothing_starts_or_ends_while_a_test_has_the_lights",
        Duration::from_secs(30),
    );
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    light_a_test(&rig);
    assert!(apps(&rig)
        .heard_for_tests()
        .contains(&"Hold(LedTest)".into()));
    let refused = starts(&rig, &scene("campfire")).unwrap_err();
    assert!(refused.0.is_none(), "it is asked for again after the test");
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert!(apps(&rig)
        .heard_for_tests()
        .contains(&"GoOn(LedTest)".into()));

    starts(&rig, &scene("campfire")).unwrap();
    light_a_test(&rig);
    // Decided just before the test took the lights.
    let closed = rig.let_it_look(|| close_behind(&rig));
    assert!(rig.state().test_pattern_active());
    assert!(rig.state().outputs.holds_app_light());
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    block_on(closed).unwrap();

    assert_eq!(rig.running().solid.unwrap().r, 40);
}

/// LED Setup and an edit are held by the page, which can go without a word.
#[test]
fn what_the_page_holds_ends_with_the_page() {
    use crate::app_light::hold_app_lights;
    use crate::commands::preview::session::{hold_preview, HoldPreviewPayload};
    let rig = rig();
    let last = |rig: &Rig| apps(rig).heard_for_tests().pop();
    let led_setup = |held| {
        let session = rig
            .app
            .state::<crate::commands::preview::PreviewSessionState>();
        hold_preview(rig.handle(), session, HoldPreviewPayload { held }).unwrap();
    };
    led_setup(true);
    assert_eq!(last(&rig).as_deref(), Some("Hold(LedSetup)"));
    led_setup(false);
    assert_eq!(last(&rig).as_deref(), Some("GoOn(LedSetup)"));

    led_setup(true);
    hold_app_lights(rig.handle(), true);
    assert_eq!(last(&rig).as_deref(), Some("Hold(SceneEdit)"));
    crate::main_page_loads_anew(&rig.handle());
    let heard = apps(&rig).heard_for_tests();
    assert_eq!(
        heard[heard.len() - 2..],
        ["GoOn(LedSetup)", "GoOn(SceneEdit)"]
    );
    // A page that opens says at its start that it holds nothing, and that is no end of a hold.
    hold_app_lights(rig.handle(), false);
    assert_eq!(apps(&rig).heard_for_tests().len(), heard.len());
}

/// The app closed just before the lock.
#[test]
fn an_end_that_meets_the_lock_is_what_the_return_brings_back() {
    for over_off in [false, true] {
        let rig = rig();
        if over_off {
            off(&rig, &["usb"]);
        } else {
            choose(&rig, solid(40, YOURS), Some(&["usb"]));
        }
        starts(&rig, &scene("film")).unwrap();
        away_changes(&rig, true);
        wait_until("the lights stay on", || {
            running(&rig) == LightingModeKind::Off
        });

        closes(&rig);
        assert_eq!(running(&rig), LightingModeKind::Off);
        assert!(!rig.worker_running());

        away_changes(&rig, false);
        let expected = if over_off {
            LightingModeKind::Off
        } else {
            LightingModeKind::Solid
        };
        rig.wait_for_rest();
        wait_until("it never came back", || running(&rig) == expected);
        assert!(!rig.worker_running());
    }
}

/// The lights are off for the app, so the lock puts nothing out. What closes behind it lights nothing.
#[test]
fn an_app_whose_lights_are_off_closes_behind_a_lock_in_the_dark() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    starts(&rig, &AppLight::Kind(LightingModeKind::Off)).unwrap();
    assert!(strip_is_dark(&rig));
    away_changes(&rig, true);
    rig.wait_for_rest();

    closes(&rig);
    assert_eq!(running(&rig), LightingModeKind::Off);
    assert!(strip_is_dark(&rig));

    away_changes(&rig, false);
    wait_until("it never came back", || {
        running(&rig) == LightingModeKind::Solid
    });
    assert_eq!(rig.running().solid.unwrap().r, 40);
}

/// The rule's thread goes on, and nothing is left that nobody ends.
#[test]
fn a_start_that_breaks_off_gives_the_lights_back() {
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    let gate = rig.hue.hold_starts();
    gate.close();

    let started = starts(&rig, &scene("campfire"));

    assert!(started.unwrap_err().0.is_none());
    assert!(!rig.state().outputs.holds_app_light());
    assert_eq!(running(&rig), LightingModeKind::Off);
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    assert_eq!(rig.running().solid.unwrap().r, 40);
}

// ---------------------------------------------------------------------------
// What the rule hears, and what it follows
// ---------------------------------------------------------------------------

/// The rule has stopped by then, and the light went out for the quit alone.
#[test]
fn a_turn_that_ends_behind_the_quit_tells_no_end_of_the_apps_light() {
    let rig = rig();
    off(&rig, &["usb", "hue"]);
    starts(&rig, &scene("campfire")).unwrap();
    let entered = rig.hue.starts_entered();
    let gate = rig.hue.hold_starts();
    let app = rig.handle();
    let turn = spawn(async move { restart_hue_with(&app).await });
    wait_until("the bridge was not asked", || {
        rig.hue.starts_entered() > entered
    });
    rig.state().mark_closing();
    super::stop_lighting_blocking(&rig.handle()).unwrap();
    let heard = apps(&rig).heard_for_tests();

    gate.add_permits(8);
    let _ = block_on(turn).unwrap();

    assert_eq!(apps(&rig).heard_for_tests(), heard);
}

#[test]
fn a_light_that_goes_with_its_strip_is_told_and_nothing_comes_back_for_it() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    starts(&rig, &scene("campfire")).unwrap();

    strip_goes(&rig);
    wait_until("the rule never heard", || {
        apps(&rig).heard_for_tests().contains(&"LightEnded".into())
    });

    assert!(!rig.state().outputs.holds_app_light());
    closes(&rig);
    assert_eq!(running(&rig), LightingModeKind::Off);
    rig.set_serial_connected(true);
    choose(&rig, kind_only(LightingModeKind::Solid), None);
    assert_eq!(rig.running().solid.unwrap().r, 40, "it kept the app's look");
}

/// The user's own scene was held under it, and is what the strip took with it. The app's own level is not.
#[test]
fn a_scene_held_for_an_app_whose_strip_goes_comes_back_at_its_level() {
    let apps_lights = [scene("campfire"), AppLight::Kind(LightingModeKind::Off)];
    for (light, night) in apps_lights
        .iter()
        .flat_map(|light| [(light, true), (light, false)])
    {
        let rig = rig();
        choose(&rig, solid(40, YOURS), Some(&["usb"]));
        if night {
            let at_night = Some(ScenePlay::at(Some(0.12)));
            let origin = LightingOrigin::User;
            send(&rig, request(Some(solid(41, 0.12)), None, origin, at_night));
        }
        starts(&rig, light).unwrap();

        strip_goes(&rig);
        wait_until("the light never ended", || {
            running(&rig) == LightingModeKind::Off
        });
        rig.wait_for_rest();
        closes(&rig);
        rig.set_serial_connected(true);
        choose(&rig, kind_only(LightingModeKind::Solid), None);

        let own = rig.running().solid.unwrap();
        let expected = if night { (41, 0.12) } else { (40, YOURS) };
        assert_eq!((own.r, own.brightness), expected, "{light:?}");
    }
}

#[test]
fn every_choice_of_a_light_is_told_and_nothing_else_is() {
    let rig = rig();
    let choices = |rig: &Rig| {
        let heard = apps(rig).heard_for_tests();
        heard.iter().filter(|said| *said == "HandChoice").count()
    };
    boot(&rig);
    assert!(apps(&rig).heard_for_tests().contains(&"Ready".into()));
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    assert_eq!(choices(&rig), 1);
    // A dim and an output are no choice of a light.
    retune(&rig, solid(40, 0.6), None);
    send(
        &rig,
        request(None, Some(&["usb", "hue"]), LightingOrigin::User, None),
    );
    assert_eq!(choices(&rig), 1);
    // A scene of the kind that runs is.
    retune(&rig, solid(9, 0.6), Some(ScenePlay::at(None)));
    assert_eq!(choices(&rig), 2);
    send(
        &rig,
        request(
            Some(kind_only(LightingModeKind::Off)),
            None,
            LightingOrigin::Tray,
            None,
        ),
    );
    assert_eq!(choices(&rig), 3);
}

/// As editing a scene that plays does today.
#[test]
fn a_scene_edited_while_an_app_plays_it_changes_the_light_at_once() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    starts(&rig, &scene("film")).unwrap();
    let opened = rig.capture.asked().len();

    save(&rig, json!({ "trayMenu": scenes(1.1) }));

    wait_until("the light never followed", || {
        rig.running()
            .ambilight
            .is_some_and(|look| look.saturation == Some(1.1))
    });
    assert_eq!(
        rig.capture.asked().len(),
        opened,
        "the capture was reopened"
    );
    closes(&rig);
    assert_eq!(rig.running().solid.unwrap().r, 40);
}

/// The launch still waits for its bridge, which answers the app first.
#[test]
fn a_bridge_that_answers_an_app_first_has_the_launchs_light_after_it() {
    let rig = rig();
    rig.seed(json!({
        "lightingMode": { "kind": "solid", "solid": solid(40, YOURS).solid },
        "lastLitKind": "solid",
        "lastOutputTargets": ["hue"],
    }));
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    boot(&rig);
    assert_eq!(running(&rig), LightingModeKind::Off);

    starts(&rig, &scene("campfire")).unwrap();
    super::outputs::note_hue_reachable(&rig.handle(), false);
    super::outputs::note_hue_reachable(&rig.handle(), true);
    rig.wait_for_rest();
    assert_eq!(rig.running().solid.unwrap().r, 250);

    closes(&rig);
    assert_eq!(rig.running().solid.unwrap().r, 40);
    assert!(rig.hue.streaming());
}

// ---------------------------------------------------------------------------
// The whole way: a window in front, the rule's own thread, the lights
// ---------------------------------------------------------------------------

#[derive(Clone, Default)]
struct Screen {
    open: Arc<Mutex<Vec<Seen>>>,
    /// How often one was asked for whose end is waited for.
    looks: Arc<AtomicUsize>,
    /// How many looks have found it gone, counted when the last thing they read is read.
    gone: Arc<AtomicUsize>,
    missed: bool,
}

impl Screen {
    /// `count` looks more, each a second of the rule's own time after the last.
    fn wait_for_looks(&self, count: usize) {
        let before = self.looks.load(Ordering::SeqCst);
        wait_until("nobody looks at the windows", || {
            self.looks.load(Ordering::SeqCst) >= before + count
        });
    }

    /// The second look that finds it gone comes a second after the first, and it counts as closed. No look
    /// follows that one, and a window that is back before it has read them all was never away.
    fn wait_until_closed(&self) {
        wait_until("nobody saw it gone", || {
            self.gone.load(Ordering::SeqCst) >= 2
        });
    }
}

impl Desktop for Screen {
    fn listen(&mut self, _: Box<dyn Fn() + Send>) -> Result<(), String> {
        Ok(())
    }

    fn front(&mut self) -> Option<Seen> {
        self.open_windows().into_iter().next()
    }

    fn open_windows(&mut self) -> Vec<Seen> {
        let open = self.open.lock().unwrap().clone();
        if std::mem::take(&mut self.missed) {
            self.gone.fetch_add(1, Ordering::SeqCst);
        }
        open
    }

    fn still_open(&mut self, window: WindowId) -> Option<Stands> {
        self.looks.fetch_add(1, Ordering::SeqCst);
        let is_open = self.open_windows().iter().any(|seen| seen.window == window);
        self.missed = !is_open;
        is_open.then_some(Stands::Normal)
    }
}

#[test]
fn a_game_in_front_has_its_light_until_it_closes_and_a_refusal_is_kept_for_the_list() {
    let rig = Rig::new(RigSetup::default());
    rig.app.manage(crate::away::AwayWatch::default());
    rig.seed(json!({ "trayMenu": scenes(1.4) }));
    let game = AppKey::file(r"D:\Games\Game\game.exe");
    let screen = Screen::default();
    screen.open.lock().unwrap().push(Seen {
        window: WindowId {
            handle: 1,
            process: 7,
        },
        key: game.clone(),
        full_screen: false,
    });
    let desktop = screen.clone();
    let apps = AppLights::new(
        Arc::new(AppLighting(rig.handle())),
        Box::new(move || Box::new(desktop.clone())),
        Box::new(|_| {}),
    );
    let rules = |light: &str| AppRules {
        listed: vec![AppRule {
            id: "a".into(),
            key: game.clone().unwrap(),
            light: Some(scene(light)),
        }],
        full_screen: None,
    };
    apps.hurry();
    apps.set_rules(rules("campfire"));
    rig.app.manage(apps);
    boot(&rig);
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    // The game was open then, so it is quiet until it opens again.
    screen.wait_for_looks(10);
    assert_eq!(rig.running().solid.unwrap().r, 40);
    let window = screen.open.lock().unwrap().pop().unwrap();
    screen.wait_until_closed();
    screen.open.lock().unwrap().push(window);
    // The list is told again with every save, and a look goes with it.
    let apps = rig.app.state::<AppLights>();
    apps.set_rules(rules("campfire"));

    wait_until("the light never started", || {
        rig.running().solid.is_some_and(|solid| solid.r == 250)
    });
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    apps.set_rules(rules("film"));
    wait_until("nothing says why", || apps.shown().refused.is_some());
    // The change was refused, so the light from before it runs on.
    let shown = apps.shown();
    assert_eq!(shown.on.as_deref(), Some("a"));
    let refused = shown.refused.unwrap();
    assert_eq!(refused.row, "a");
    assert_eq!(refused.why.kind, LightingModeKind::Ambilight);
    assert_eq!(rig.running().solid.unwrap().r, 250);

    screen.open.lock().unwrap().clear();
    wait_until("the light stays on", || {
        rig.running().solid.is_some_and(|solid| solid.r == 40)
    });
    apps.quit();
}

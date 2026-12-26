//! What a light with a thread of its own is told through the turns at the lights: whose word it is when a
//! bridge is slow, a turn is overtaken or the app quits. The table itself is in `driven_said_tests.rs`.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use lights::driver::End;
use lights::life::Want;
use serde_json::json;
use tauri::async_runtime::{block_on, spawn, spawn_blocking, JoinHandle};

use super::app_light_life_tests::{
    ambilight, boot, closes, kind_only, solid, starts, strip_comes, with_the_rule,
};
use super::driven::{Word, LIGHT_ROWS_CHANGED};
use super::gone_output_tests::away_changes;
use super::led_test_pattern::{start_led_test_pattern, stop_led_test_pattern};
use super::outputs::{
    apply_outputs_with, drop_local_output, note_settings_saved, refresh_running_with,
    restart_hue_with, set_from_outside, ApplyOutputsRequest, ApplyOutputsResult, Gone,
    LightingOrigin, OutsideRequest,
};
use super::preview_scene::{start_scene_queued, stop_scene_lighting};
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
use crate::app_light::saved::AppLight;
use crate::commands::preview::SceneKind;
use crate::test_wait::wait_until;

use LightingModeKind::{Ambilight, Off, Solid};

const LAMP: &str = "lamp";
const DARK: Want = Want::Left(End::Dark);
const BACK: Want = Want::Left(End::PutBack);

/// `kind` runs on `targets`, and the lamp has been lit for it.
fn lit(kind: LightingModeKind, targets: &[&str]) -> Rig {
    let rig = Rig::new(RigSetup::default());
    rig.state().outputs.driven.put_for_tests(LAMP, true);
    choose(&rig, kind, Some(targets));
    assert_eq!(told(&rig, LAMP), Want::Lit);
    rig
}

fn words(rig: &Rig, id: &str) -> Vec<Word> {
    let mut log = rig.state().outputs.driven.log();
    log.retain(|word| word.id == id);
    log
}

/// The last word a light was given.
fn told(rig: &Rig, id: &str) -> Want {
    words(rig, id).pop().unwrap().wish.want
}

fn asks(kind: Option<LightingModeKind>, targets: Option<&[&str]>) -> ApplyOutputsRequest {
    let mode = |kind| match kind {
        Solid => solid(40, 1.0),
        Ambilight => ambilight(1.0),
        _ => kind_only(kind),
    };
    ApplyOutputsRequest {
        mode: kind.map(mode),
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn choose(rig: &Rig, kind: LightingModeKind, targets: Option<&[&str]>) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), asks(Some(kind), targets))).unwrap()
}

fn send(rig: &Rig, request: ApplyOutputsRequest) -> JoinHandle<()> {
    let app = rig.handle();
    spawn(async move {
        apply_outputs_with(&app, request).await.unwrap();
    })
}

fn campfire() -> AppLight {
    AppLight::Scene("campfire".to_string())
}

fn runs(rig: &Rig) -> LightingModeKind {
    rig.running().kind
}

/// It has a bad radio: the black frame is still on its way when the screen locks, the strip goes and a test
/// comes and goes.
#[test]
fn an_off_the_lamp_has_not_answered_stays_an_off() {
    let rig = lit(Ambilight, &["usb"]);
    with_the_rule(&rig);
    choose(&rig, Off, None);
    let said = words(&rig, LAMP).len();
    assert_eq!(told(&rig, LAMP), DARK);

    away_changes(&rig, true);
    rig.wait_for_rest();
    away_changes(&rig, false);
    rig.wait_for_rest();
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
    strip_comes(&rig);
    rig.wait_for_rest();
    choose(&rig, Off, None);
    assert_eq!(words(&rig, LAMP).len(), said);

    let test = json!({ "pattern": { "kind": "guide" }, "brightness": 1.0 });
    let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
    assert!(block_on(test).unwrap().active);
    assert_eq!(told(&rig, LAMP), Want::Lit);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(told(&rig, LAMP), DARK);

    starts(&rig, &campfire()).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Lit);
    closes(&rig);
    assert_eq!(told(&rig, LAMP), DARK);
}

/// A bridge that is unplugged keeps the turn for seconds, and nobody waits for it: not to go dark, and not
/// for the picture of the next run.
#[test]
fn a_slow_bridge_holds_up_no_word() {
    // The user's Off, whose own turn waits for the stop; an unplug overtakes it meanwhile.
    let rig = lit(Ambilight, &["usb", "hue"]);
    let bridge = rig.hue.hold_stops();
    let off = send(&rig, asks(Some(Off), None));
    wait_until("the bridge is asked", || rig.hue.stops_entered() == 1);
    assert_eq!(told(&rig, LAMP), DARK);
    let said = words(&rig, LAMP).len();
    rig.set_serial_connected(false);
    let app = rig.handle();
    let gone = spawn(async move { drop_local_output(&app, Gone::Unplugged).await });
    rig.wait_in_the_queue(1);
    bridge.add_permits(9);
    block_on(off).unwrap();
    block_on(gone).unwrap().unwrap();
    assert_eq!(words(&rig, LAMP).len(), said);
    drop(rig);

    // The same for a lock.
    let rig = lit(Ambilight, &["hue"]);
    with_the_rule(&rig);
    let bridge = rig.hue.hold_stops();
    away_changes(&rig, true);
    wait_until("the bridge is asked", || rig.hue.stops_entered() == 1);
    assert_eq!(told(&rig, LAMP), Want::Paused);
    bridge.add_permits(9);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), Want::Paused);
    drop(rig);

    // Hue is switched off, and the run that goes on without it is another one.
    let rig = lit(Ambilight, &["hue"]);
    let first = words(&rig, LAMP).pop().unwrap().wish.source;
    let bridge = rig.hue.hold_stops();
    let without_hue = send(&rig, asks(None, Some(&[])));
    wait_until("the bridge is asked", || rig.hue.stops_entered() == 1);
    let now = words(&rig, LAMP).pop().unwrap().wish;
    assert_eq!(now.want, Want::Lit);
    assert!(now.source > first);
    bridge.add_permits(9);
    block_on(without_hue).unwrap();
}

/// An Off behind a turn that waits on the bridge ends the lights inside that turn.
#[test]
fn an_off_behind_a_waiting_turn_darkens_the_lamp_at_once() {
    for (away, is) in [(false, DARK), (true, Want::Paused)] {
        // The next mode is waiting for Hue, over what runs.
        let rig = lit(Ambilight, &["usb"]);
        with_the_rule(&rig);
        let bridge = rig.hue.hold_starts();
        let next = send(&rig, asks(None, Some(&["usb", "hue"])));
        wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
        let mut off = None;
        if away {
            away_changes(&rig, true);
        } else {
            off = Some(send(&rig, asks(Some(Off), None)));
        }
        wait_until("the lamp goes dark", || told(&rig, LAMP) == is);
        assert_eq!(rig.hue.starts_entered(), 1, "the bridge had answered");
        bridge.add_permits(9);
        block_on(next).unwrap();
        if let Some(off) = off {
            block_on(off).unwrap();
        }
        rig.wait_for_rest();
        assert_eq!(told(&rig, LAMP), is);
    }

    // The mode has failed by then, and its last picture is on the lamp while Hue is let go of.
    let rig = lit(Ambilight, &["hue"]);
    choose(&rig, Solid, None);
    let bridge = rig.hue.hold_stops();
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    let next = send(&rig, asks(Some(Ambilight), None));
    wait_until("Hue is let go of", || rig.hue.stops_entered() == 1);
    assert_eq!(runs(&rig), Off);
    assert_eq!(told(&rig, LAMP), Want::Lit);
    let off = send(&rig, asks(Some(Off), None));
    wait_until("the lamp goes dark", || told(&rig, LAMP) == DARK);
    bridge.add_permits(9);
    block_on(next).unwrap();
    block_on(off).unwrap();
    assert_eq!(told(&rig, LAMP), DARK);
}

#[test]
fn a_mode_that_could_not_start_puts_the_lamp_back() {
    let rig = lit(Solid, &[]);
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    let failed = choose(&rig, Ambilight, None);
    assert_eq!(failed.status.code, "OUTPUTS_START_FAILED");
    assert_eq!(told(&rig, LAMP), BACK);
}

/// The start tears the mode down and fails, and an Off is waiting behind it by then.
#[test]
fn a_failed_start_with_an_off_behind_it_never_puts_the_lamp_back() {
    let rig = lit(Solid, &[]);
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    let state = rig.state();
    let turn = state.hold_transition_for_tests();
    let next = send(&rig, asks(Some(Ambilight), None));
    rig.wait_in_the_queue(1);
    let opens = rig.capture.hold_opens();
    drop(turn);
    opens.entered.recv().unwrap();
    let off = send(&rig, asks(Some(Off), None));
    rig.wait_in_the_queue(1);
    opens.go_on.send(()).unwrap();
    block_on(next).unwrap();
    block_on(off).unwrap();
    let wants: Vec<Want> = words(&rig, LAMP)
        .iter()
        .map(|word| word.wish.want)
        .collect();
    assert_eq!(wants, [Want::Lit, DARK]);
}

#[test]
fn a_test_pauses_the_lamps_it_does_not_name_and_they_come_back() {
    let rig = lit(Ambilight, &["usb"]);
    rig.state().outputs.driven.put_for_tests("shelf", true);
    choose(&rig, Ambilight, None);
    let test = json!({
        "pattern": { "kind": "guide" }, "brightness": 1.0, "lights": ["shelf"],
    });
    let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
    assert!(block_on(test).unwrap().active);
    assert_eq!(told(&rig, LAMP), Want::Paused);
    assert_eq!(told(&rig, "shelf"), Want::Lit);

    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    for id in [LAMP, "shelf"] {
        let last = words(&rig, id).pop().unwrap().wish;
        assert_eq!(last.want, Want::Lit, "{id}");
        assert_eq!(
            Some(last.source),
            rig.state().outputs.driven.run().map(|run| run.source)
        );
    }
}

/// Nothing measures the delay of a lamp, so the scene that does is none of its business.
#[test]
fn the_scene_that_measures_the_delay_pauses_the_lamp() {
    let rig = lit(Solid, &["usb"]);
    for (scene, is) in [
        (SceneKind::Spiral, Want::Lit),
        (SceneKind::Latency, Want::Paused),
    ] {
        block_on(start_scene_queued(rig.handle(), scene)).unwrap();
        assert_eq!(told(&rig, LAMP), is, "{scene:?}");
    }
    stop_scene_lighting(&rig.handle()).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Lit);
}

/// Somebody has the lamp in their own app. "Start again" on the page of the bridge is about the bridge, and
/// so is every setting; a mode that is chosen is about the lamp too.
#[test]
fn only_a_choice_of_a_mode_takes_the_lamp_back() {
    let rig = lit(Ambilight, &["hue"]);
    let pressed = |rig: &Rig| {
        words(rig, LAMP)
            .iter()
            .filter(|word| word.wish.pressed)
            .count()
    };
    assert_eq!(pressed(&rig), 1);

    block_on(restart_hue_with(&rig.handle())).unwrap();
    block_on(refresh_running_with(&rig.handle())).unwrap();
    block_on(apply_outputs_with(
        &rig.handle(),
        asks(None, Some(&["usb", "hue"])),
    ))
    .unwrap();
    with_the_rule(&rig);
    away_changes(&rig, true);
    rig.wait_for_rest();
    away_changes(&rig, false);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), Want::Lit);
    assert_eq!(pressed(&rig), 1);

    choose(&rig, Ambilight, None);
    assert_eq!(pressed(&rig), 2, "the mode that runs, chosen again");

    let from_a_program = OutsideRequest {
        mode: Some(solid(40, 1.0)),
        ..OutsideRequest::default()
    };
    block_on(set_from_outside(&rig.handle(), from_a_program)).unwrap();
    assert_eq!((runs(&rig), told(&rig, LAMP)), (Solid, Want::Lit));
    assert_eq!(pressed(&rig), 2, "it takes nothing from anybody");
}

/// The rows are written by somebody else than a turn, and with the lights off no turn follows.
#[test]
fn a_change_of_the_rows_reaches_the_lamp_also_while_nothing_runs() {
    let rig = lit(Solid, &[]);
    rig.state().outputs.driven.put_for_tests("shelf", true);
    with_the_rule(&rig);
    let changed = |rig: &Rig| {
        note_settings_saved(&rig.handle(), [LIGHT_ROWS_CHANGED]);
        rig.wait_for_the_settings();
    };
    changed(&rig);
    let source = |id| words(&rig, id).pop().unwrap().wish.source;
    assert_eq!(
        (told(&rig, "shelf"), source("shelf")),
        (Want::Lit, source(LAMP))
    );

    rig.state().outputs.driven.put_for_tests("shelf", false);
    changed(&rig);
    assert_eq!(told(&rig, "shelf"), DARK);
    assert_eq!(runs(&rig), Solid);

    away_changes(&rig, true);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), Want::Paused);
    rig.state().outputs.driven.put_for_tests(LAMP, false);
    changed(&rig);
    wait_until("the empty turn", || told(&rig, LAMP) == DARK);
}

/// Lit again by what paused it, and where that has nothing to light, no longer held.
#[test]
fn a_pause_ends_with_what_paused_the_lamp() {
    // An app has the lights off.
    let rig = lit(Ambilight, &[]);
    with_the_rule(&rig);
    starts(&rig, &AppLight::Kind(Off)).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Paused);
    choose_nothing(&rig);
    assert_eq!(
        told(&rig, LAMP),
        Want::Paused,
        "another turn is no end of it"
    );
    closes(&rig);
    assert_eq!(told(&rig, LAMP), Want::Lit);
    drop(rig);

    // Locked; the mode that was to come back is replaced by one that fails.
    let rig = lit(Solid, &[]);
    with_the_rule(&rig);
    away_changes(&rig, true);
    rig.wait_for_rest();
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
    choose(&rig, Ambilight, None);
    assert_eq!(runs(&rig), Off);
    assert_eq!(told(&rig, LAMP), Want::Paused, "the room is still locked");
    away_changes(&rig, false);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), BACK);
}

/// While an app has the lights off a test or a scene can still be looked at; while the user is away neither
/// starts.
#[test]
fn a_picture_shown_over_a_pause_goes_back_to_the_pause() {
    let rig = lit(Ambilight, &["usb"]);
    with_the_rule(&rig);
    let test = || {
        let test = json!({ "pattern": { "kind": "guide" }, "brightness": 1.0 });
        let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
        block_on(test).unwrap().active
    };
    away_changes(&rig, true);
    rig.wait_for_rest();
    assert!(!test());
    assert_eq!(told(&rig, LAMP), Want::Paused);
    away_changes(&rig, false);
    rig.wait_for_rest();

    starts(&rig, &AppLight::Kind(Off)).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Paused);
    assert!(test());
    assert_eq!(told(&rig, LAMP), Want::Lit);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Paused);

    block_on(start_scene_queued(rig.handle(), SceneKind::Spiral)).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Lit);
    stop_scene_lighting(&rig.handle()).unwrap();
    rig.wait_for_rest();
    choose_nothing(&rig);
    assert_eq!(told(&rig, LAMP), Want::Paused);

    closes(&rig);
    assert_eq!(told(&rig, LAMP), Want::Lit);
}

/// A turn at the lights that ends with nothing done.
fn choose_nothing(rig: &Rig) {
    block_on(async { drop(rig.state().take_turn().await) });
}

/// The light of an app over lights that were off is handed back at a lock, as Hue is.
#[test]
fn a_lock_under_an_apps_light_over_off_hands_the_lamp_back() {
    let rig = lit(Solid, &[]);
    with_the_rule(&rig);
    choose(&rig, Off, None);
    rig.state().outputs.driven.hear_for_tests();
    starts(&rig, &campfire()).unwrap();
    assert_eq!(told(&rig, LAMP), Want::Lit);
    away_changes(&rig, true);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), BACK);
    away_changes(&rig, false);
    rig.wait_for_rest();
    assert_eq!(told(&rig, LAMP), Want::Lit, "the app is still in front");
    closes(&rig);
    assert_eq!(told(&rig, LAMP), BACK);
}

/// Behind a lock a crash is not made good: whatever the lamps show, nobody is there to see it, and put back
/// one could light the room.
#[test]
fn a_launch_behind_a_lock_leaves_the_lamp_dark_until_the_return() {
    for saved in ["ambilight", "off"] {
        let rig = Rig::new(RigSetup {
            state: json!({
                "lightingMode": { "kind": saved },
                "lastOutputTargets": [],
            }),
            ..RigSetup::default()
        });
        with_the_rule(&rig);
        // One that starts lights the lamp, as it lights a strip.
        rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
        rig.state().outputs.driven.put_for_tests(LAMP, true);
        away_changes(&rig, true);
        rig.wait_for_rest();
        boot(&rig);
        rig.wait_for_rest();
        let word = || words(&rig, LAMP).pop().map(|word| word.wish.want);
        assert_eq!(word(), Some(Want::Paused), "{saved}");
        away_changes(&rig, false);
        rig.wait_for_rest();
        assert_eq!(word(), Some(BACK), "{saved}");
    }
}

/// The system suspends soon after it said so, and a lamp keeps its last picture through the whole sleep.
#[test]
fn the_computer_goes_to_sleep_once_the_lamp_is_dark() {
    sleeps_once_the_lamp_is_dark(false);
}

/// It crosses no edge then, and the lamp may still be on its way.
#[test]
fn a_computer_that_sleeps_right_after_its_lock_waits_for_the_lamp_too() {
    sleeps_once_the_lamp_is_dark(true);
}

fn sleeps_once_the_lamp_is_dark(is_locked: bool) {
    let rig = lit(Solid, &[]);
    with_the_rule(&rig);
    if is_locked {
        crate::away::note(&rig.handle(), crate::away::Reason::Locked, true);
    }
    let lamp = rig.state().outputs.driven.light(LAMP).unwrap().light;
    let (app, sleeps) = (rig.handle(), Arc::new(AtomicBool::new(false)));
    let goes = {
        let sleeps = Arc::clone(&sleeps);
        std::thread::spawn(move || {
            crate::away::note(&app, crate::away::Reason::Asleep, true);
            sleeps.store(true, Ordering::SeqCst);
        })
    };
    wait_until("the lamp is told", || told(&rig, LAMP) == Want::Paused);
    rig.wait_for_rest();
    (0..1_000).for_each(|_| std::thread::yield_now());
    assert!(!sleeps.load(Ordering::SeqCst), "the lamp is lit still");
    lamp.says(|report| report.at_rest = true);
    goes.join().unwrap();
}

/// A start that was waiting for its turn, or for the bridge, when the app quit.
#[test]
fn a_turn_still_under_way_when_the_app_quits_tells_the_lamp_nothing() {
    let rig = lit(Solid, &["usb"]);
    let bridge = rig.hue.hold_starts();
    let next = send(&rig, asks(Some(Ambilight), Some(&["usb", "hue"])));
    wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
    let behind = send(&rig, asks(Some(Solid), Some(&[])));
    rig.wait_in_the_queue(1);

    rig.state().mark_closing();
    let said = rig.state().outputs.driven.log();
    let app = rig.handle();
    let quits = spawn_blocking(move || super::stop_lighting_blocking(&app).unwrap());
    bridge.add_permits(9);
    block_on(quits).unwrap();
    block_on(next).unwrap();
    block_on(behind).unwrap();
    assert_eq!(rig.state().outputs.driven.log(), said);
}

#[test]
fn a_launch_lights_the_lamp_and_is_no_press() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "solid", "solid": solid(40, 1.0).solid },
            "lastOutputTargets": [],
        }),
        ..RigSetup::default()
    });
    rig.state().outputs.driven.put_for_tests(LAMP, true);
    boot(&rig);
    let last = words(&rig, LAMP).pop().unwrap().wish;
    assert_eq!((last.want, last.pressed), (Want::Lit, false));
}

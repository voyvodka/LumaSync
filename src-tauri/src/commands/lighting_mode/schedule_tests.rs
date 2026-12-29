//! An entry of the schedule at the lights: behind a lock, asleep, under the light of an app, and while the user has
//! them in hand. When it is due is the table's (`schedule/table/tests.rs`).

use chrono::{DateTime, Local, TimeDelta, Utc};
use serde_json::{json, Value};
use tauri::Manager;

use super::app_light_life_tests::{ambilight, choose, closes, solid, starts, with_the_rule, YOURS};
use super::picture_press_tests::strip_is_dark;
use super::test_support::{calibration, Rig, RigSetup};
use super::LightingModeKind::{self, Ambilight, Off, Solid};
use crate::app_light::rule::Hold;
use crate::app_light::saved::AppLight;
use crate::away::{self, Reason};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::schedule::{self, Schedule};

/// A strip and Hue, both on, and `entry` due `minutes` ago. Nothing was looked at for two hours.
fn rig(minutes: i64, entry: Value) -> Rig {
    let rig = Rig::new(RigSetup {
        state: json!({
            "ledStrips": [{
                "id": "strip-1",
                "enabled": true,
                "transport": { "kind": "serial", "portName": super::TEST_PORT },
                "hardware": {},
                "layout": calibration(),
            }],
            "lastOutputTargets": ["usb", "hue"],
        }),
        ..RigSetup::default()
    });
    with_the_rule(&rig);
    schedule::install(&rig.handle());
    let mut entry = entry;
    entry["id"] = json!("entry");
    entry["on"] = json!(true);
    entry["days"] = json!([1, 2, 3, 4, 5, 6, 7]);
    entry["time"] = json!(ago(minutes)
        .with_timezone(&Local)
        .format("%H:%M")
        .to_string());
    rig.seed(json!({
        "scenes": [{ "id": "campfire" }],
        "lightSchedule": [entry],
        "lightScheduleNote": { "lookedAt": ago(120).timestamp_millis() },
    }));
    rig
}

fn ago(minutes: i64) -> DateTime<Utc> {
    Utc::now() - TimeDelta::minutes(minutes)
}

/// The launch is over with `mode` on the strip and Hue, and no thread runs: the test looks at the clock.
fn lit(rig: &Rig, mode: super::LightingModeConfig) {
    choose(rig, mode, Some(&["usb", "hue"]));
    let schedule = rig.app.state::<Schedule>();
    schedule.begin_without_a_thread(&rig.handle());
}

fn look(rig: &Rig) {
    let schedule = rig.app.state::<Schedule>().inner().clone();
    schedule.round(&rig.handle(), Utc::now());
    rig.wait_for_rest();
}

fn hears(rig: &Rig, reason: Reason, active: bool) {
    away::note(&rig.handle(), reason, active);
    rig.wait_for_rest();
}

fn runs(rig: &Rig) -> LightingModeKind {
    rig.state().snapshot.read().mode.kind
}

fn runs_on(rig: &Rig) -> Vec<String> {
    rig.running().targets.unwrap_or_default()
}

fn saved_kind(rig: &Rig) -> Value {
    rig.saved("lightingMode").unwrap()["kind"].clone()
}

fn campfire() -> AppLight {
    AppLight::Scene("campfire".to_string())
}

/// The colour of `campfire`, as the strip is lit with it.
fn is_campfire(rig: &Rig) -> bool {
    let shown = rig.state().snapshot.read().mode.solid;
    shown.map(|solid| (solid.r, solid.brightness)) == Some((250, 0.6))
}

#[test]
fn due_behind_a_lock_it_is_saved_at_once_and_comes_back_in_place_of_what_ran() {
    let rig = rig(1, json!({ "sceneId": "campfire" }));
    lit(&rig, ambilight(1.0));
    hears(&rig, Reason::Locked, true);

    look(&rig);

    assert_eq!(runs(&rig), Off, "the lock holds");
    assert_eq!(saved_kind(&rig), json!("solid"));
    hears(&rig, Reason::Locked, false);
    assert_eq!(runs(&rig), Solid);
    assert!(is_campfire(&rig));
}

#[test]
fn an_off_behind_a_lock_leaves_nothing_to_come_back() {
    let rig = rig(1, json!({ "kind": "off" }));
    lit(&rig, solid(40, YOURS));
    hears(&rig, Reason::Locked, true);

    look(&rig);
    hears(&rig, Reason::Locked, false);

    assert_eq!(runs(&rig), Off);
    assert_eq!(saved_kind(&rig), json!("off"));
}

/// Asleep nothing looked at the clock: the return does, and an entry of an hour ago counts.
#[test]
fn what_was_due_while_the_computer_slept_comes_up_at_the_return() {
    let rig = rig(60, json!({ "sceneId": "campfire" }));
    lit(&rig, ambilight(1.0));
    hears(&rig, Reason::Asleep, true);

    hears(&rig, Reason::Asleep, false);

    assert!(is_campfire(&rig));
    assert!(!rig.worker_running(), "Ambilight never came up");
}

#[test]
fn it_comes_up_at_the_return_where_nothing_was_lit_at_the_lock() {
    let rig = rig(1, json!({ "sceneId": "campfire" }));
    lit(&rig, solid(40, YOURS));
    choose(&rig, super::app_light_life_tests::kind_only(Off), None);
    hears(&rig, Reason::Locked, true);

    look(&rig);
    assert!(strip_is_dark(&rig));
    hears(&rig, Reason::Locked, false);

    assert!(is_campfire(&rig));
}

/// The app's light keeps its lights until it is over; then the entry has the ones it names.
#[test]
fn under_an_apps_light_it_changes_what_the_app_gives_back() {
    let rig = rig(1, json!({ "sceneId": "campfire", "lights": ["strip-1"] }));
    lit(&rig, solid(40, YOURS));
    starts(&rig, &AppLight::Scene("film".to_string())).unwrap();

    look(&rig);

    assert_eq!(runs(&rig), Ambilight);
    assert_eq!(runs_on(&rig), ["usb", "hue"]);
    assert_eq!(saved_kind(&rig), json!("solid"));
    assert_eq!(
        rig.saved("lightScheduleNote").unwrap()["lights"],
        json!({ "hue": false, "strip-1": true })
    );

    closes(&rig);
    rig.wait_for_rest();

    assert!(is_campfire(&rig));
    assert_eq!(runs_on(&rig), ["usb"]);
    assert_eq!(rig.saved("lastOutputTargets").unwrap(), json!(["usb"]));
    assert!(rig.saved("lightScheduleNote").unwrap()["lights"].is_null());
}

#[test]
fn an_off_under_an_apps_light_ends_dark_with_the_app() {
    let rig = rig(1, json!({ "kind": "off" }));
    lit(&rig, solid(40, YOURS));
    starts(&rig, &campfire()).unwrap();

    look(&rig);
    assert_eq!(runs(&rig), Solid, "the app's light stays");
    closes(&rig);
    rig.wait_for_rest();

    assert!(strip_is_dark(&rig));
    assert_eq!(saved_kind(&rig), json!("off"));
    assert_eq!(
        rig.hue.stop_lights().last(),
        Some(&HueLightsAfterStop::TurnOff)
    );
}

/// LumaSync ended under the app's light: the next launch switches what the entry named.
#[test]
fn lights_that_were_owed_are_switched_before_a_launch() {
    let rig = rig(1, json!({ "kind": "off" }));
    rig.seed(json!({ "lightScheduleNote": { "lights": { "hue": false, "strip-1": true } } }));

    schedule::install(&rig.handle());

    assert_eq!(rig.saved("lastOutputTargets").unwrap(), json!(["usb"]));
    assert!(rig.saved("lightScheduleNote").unwrap()["lights"].is_null());
}

#[test]
fn it_waits_for_led_setup_and_a_choice_by_hand_drops_it() {
    for chooses in [false, true] {
        let rig = rig(1, json!({ "sceneId": "campfire" }));
        lit(&rig, solid(40, YOURS));
        crate::app_light::hold_while(&rig.handle(), Hold::LedSetup, true);
        look(&rig);
        assert!(!is_campfire(&rig));
        if chooses {
            choose(&rig, solid(90, YOURS), None);
        }
        crate::app_light::hold_while(&rig.handle(), Hold::LedSetup, false);

        look(&rig);

        assert_eq!(is_campfire(&rig), !chooses);
    }
}

#[test]
fn with_the_lights_free_it_runs_on_the_lights_it_names_and_is_saved() {
    let rig = rig(
        1,
        json!({ "sceneId": "campfire", "lights": ["strip-1", "sold"] }),
    );
    lit(&rig, ambilight(1.0));

    look(&rig);

    assert!(is_campfire(&rig));
    assert_eq!(runs_on(&rig), ["usb"]);
    assert_eq!(saved_kind(&rig), json!("solid"));
    look(&rig);
    choose(&rig, ambilight(1.0), None);
    look(&rig);
    assert_eq!(runs(&rig), Ambilight, "it ran once");
}

#[test]
fn a_light_that_is_forgotten_under_an_apps_light_holds_the_others_up_neither_then_nor_at_a_launch()
{
    let owed = json!({ "hue": false, "sold": true, "strip-1": true });
    let rig = rig(1, json!({ "kind": "off" }));
    rig.seed(json!({ "lightScheduleNote": { "lights": owed } }));

    schedule::install(&rig.handle());

    assert_eq!(rig.saved("lastOutputTargets").unwrap(), json!(["usb"]));
}

#[test]
fn with_every_light_gone_that_was_to_come_on_the_others_are_left_on() {
    let rig = rig(1, json!({ "kind": "off" }));
    let owed = json!({ "hue": false, "sold": true, "strip-1": false });
    rig.seed(json!({ "lightScheduleNote": { "lights": owed } }));

    schedule::install(&rig.handle());

    assert_eq!(
        rig.saved("lastOutputTargets").unwrap(),
        json!(["usb", "hue"])
    );
    assert!(rig.saved("lightScheduleNote").unwrap()["lights"].is_null());
}

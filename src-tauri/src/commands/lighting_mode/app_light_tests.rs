//! The light of an app, told one thing at a time: how the lights are handed back, what a refused start
//! leaves and says, and answers of the rule that cross with somebody else's.

use super::app_light_life_tests::{
    ambilight, choose, closes, kind_only, retune, save, solid, starts, with_the_rule, YOURS,
};
use super::picture_press_tests::strip_is_dark;
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
use crate::app_light::saved::AppLight;
use crate::commands::hue::light_restore::HueLightsAfterStop;
use serde_json::json;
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

fn black(packet: &[u8]) -> bool {
    packet.iter().skip(5).take(3).all(|byte| *byte == 0)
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

// ---------------------------------------------------------------------------
// A light that does not start
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Answers that cross
// ---------------------------------------------------------------------------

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

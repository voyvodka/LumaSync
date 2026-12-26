//! Lights off while the user is away, and back when they return: the away Off
//! turns the lights off as the user's Off does, but saves nothing and answers
//! nobody, and the return puts back only the mode that was put out.

use serde_json::json;
use tauri::async_runtime::block_on;

use super::gone_output_tests::wait_until;
use super::outputs::{
    apply_outputs_with, away_with, output_connected, ApplyOutputsRequest, ApplyOutputsResult,
    AwayEdge, ConnectedBy, LightingOrigin,
};
use super::snapshot::{OutputTarget, UsbHeldOutReason};
use super::test_support::{Rig, RigSetup, PORT};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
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

//! An Off, a lock and a sleep win over whatever is still running, whoever ends up running them and
//! however long the bridge takes.

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};

use super::outputs::{
    apply_outputs_with, restart_hue_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use super::runtime::LightingRuntimeOwner;
use super::snapshot::{
    LightingPhase,
    OutputTarget::{self, Hue, Usb},
};
use super::test_support::{Rig, RigSetup};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType,
};
use crate::test_wait::wait_until;

type Answer = JoinHandle<Result<ApplyOutputsResult, String>>;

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

fn off() -> LightingModeConfig {
    LightingModeConfig::default()
}

fn user(mode: Option<LightingModeConfig>, targets: Option<&[OutputTarget]>) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|targets| targets.iter().map(|t| t.as_str().to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn send(rig: &Rig, request: ApplyOutputsRequest) -> Answer {
    let handle = rig.handle();
    spawn(async move { apply_outputs_with(&handle, request).await })
}

fn answer(answer: Answer) -> ApplyOutputsResult {
    block_on(answer).unwrap().expect("the request resolves")
}

fn code(result: Answer) -> String {
    answer(result).status.code
}

fn running(mode: LightingModeConfig, targets: &[OutputTarget]) -> Rig {
    let rig = Rig::new(RigSetup::default());
    let started = answer(send(&rig, user(Some(mode), Some(targets))));
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
    rig
}

/// The user's Off is recorded and waits its turn.
fn send_off(rig: &Rig) -> Answer {
    let sent = send(rig, user(Some(off()), None));
    wait_until("the Off was recorded", || {
        rig.state().outputs.intent().kind == LightingModeKind::Off
    });
    sent
}

/// The last packet the strip got lights nothing.
fn strip_is_black(rig: &Rig) -> bool {
    let packets: Vec<Vec<u8>> = rig.log.packets().into_iter().map(|(_, p)| p).collect();
    packets.last().is_some_and(|last| last == &black_frame())
}

/// What the rig's strip is sent on Off: 59 LEDs, the rig's saved layout.
fn black_frame() -> Vec<u8> {
    encode_packet_for_output(
        FirmwareProfile::default(),
        LedChipType::default(),
        1.0,
        &[[0, 0, 0]; 59],
        &EncoderPlan::new(&ColorCorrectionConfig::default()),
        0,
    )
}

/// The colour that ran has ended by then, and the strip would hold its last frame for good.
#[test]
fn a_start_that_fails_leaves_no_strip_lit_and_an_off_puts_out_whatever_is() {
    let solid = LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(super::config::DEFAULT_SOLID),
        ..LightingModeConfig::default()
    };
    let rig = running(solid.clone(), &[Usb]);
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let failed = answer(send(&rig, user(Some(ambilight()), None)));

    assert_eq!(failed.snapshot.mode.kind, LightingModeKind::Off);
    assert!(strip_is_black(&rig), "the strip kept the colour");

    // A mode that ends without anybody's Off leaves its strip as it is.
    answer(send(&rig, user(Some(solid), None)));
    super::transition::end_lighting_blocking(&rig.handle(), false).unwrap();
    assert!(!strip_is_black(&rig), "setup");
    answer(send(&rig, user(Some(off()), None)));
    assert!(strip_is_black(&rig), "the Off did not reach it");
}

/// No mode runs by name, and the colour the start sent is sent again and again.
#[test]
fn an_off_puts_out_what_a_start_from_off_lit_before_it_panicked() {
    let solid = LightingModeConfig {
        kind: LightingModeKind::Solid,
        ..LightingModeConfig::default()
    };
    let rig = running(solid.clone(), &[Usb]);
    let _ = std::thread::scope(|scope| {
        let state = rig.state();
        let broken = scope.spawn(move || {
            let mut owner = state.runtime.lock().unwrap();
            let strip = owner.strips.running().next().unwrap().clone();
            owner.strips = Default::default();
            owner.strips.opened(&strip);
            owner.active_mode = off();
            panic!("a start that breaks off");
        });
        broken.join()
    });

    answer(send(&rig, user(Some(off()), None)));

    assert!(rig.state().lock_owner_recovered().solid_holds.is_empty());
    assert!(strip_is_black(&rig));
    let again = answer(send(&rig, user(Some(solid), None)));
    assert_eq!(again.status.code, "OUTPUTS_APPLIED");
}

// ---------------------------------------------------------------------------
// The turn held by a call to the bridge
// ---------------------------------------------------------------------------

/// Nothing writes the strip any more, and it shows black. Asserted while the bridge still holds the
/// call the turn waits on.
fn assert_dark_now(rig: &Rig) {
    wait_until("the strip went dark while the bridge kept the turn", || {
        !rig.worker_running() && strip_is_black(rig)
    });
}

fn spawn_restart(rig: &Rig) -> Answer {
    let handle = rig.handle();
    let entered = rig.hue.starts_entered();
    let restart = spawn(async move { restart_hue_with(&handle).await });
    wait_until("the restart reached the bridge", || {
        rig.hue.starts_entered() > entered
    });
    restart
}

fn assert_off_ran(rig: &Rig) {
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!rig.hue.streaming());
    assert!(strip_is_black(rig));
    assert_eq!(
        rig.hue.stop_lights().last(),
        Some(&HueLightsAfterStop::TurnOff)
    );
}

/// Hue added to a mode on the strip: the start holds the turn, and the strip plays on meanwhile.
#[test]
fn an_off_darkens_the_strip_while_a_hue_start_waits_on_the_bridge() {
    let rig = running(ambilight(), &[Usb]);
    let gate = rig.hue.hold_starts();
    let adding = send(&rig, user(None, Some(&[Usb, Hue])));
    wait_until("the start reached the bridge", || {
        rig.hue.starts_entered() == 1
    });
    assert!(rig.worker_running(), "a start alone darkens nothing");

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    gate.add_permits(1);

    assert_eq!(code(adding), "OUTPUTS_SUPERSEDED");
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
    assert_off_ran(&rig);
}

/// Every window reads Off once the strip is dark, seconds before the Off gets its turn, and a user who
/// then quits has turned the lights off. The next launch used to light them again.
#[test]
fn an_off_that_is_shown_is_saved_even_when_the_quit_comes_before_its_turn() {
    let rig = running(ambilight(), &[Usb, Hue]);
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart(&rig);

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    rig.state().mark_closing();
    gate.add_permits(1);

    answer(restart);
    assert_eq!(code(stop), "OUTPUTS_SHUTTING_DOWN");
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

// ---------------------------------------------------------------------------
// The launch restore
// ---------------------------------------------------------------------------

/// A launch whose strip has not connected yet, caught while it applies the saved mode on Hue alone.
/// Hands back what holds it there.
fn launching_on_hue(rig: &Rig) -> (Answer, std::sync::MutexGuard<'_, LightingRuntimeOwner>) {
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    let gate = rig.hue.hold_starts();
    let launch = send(rig, launch);
    wait_until("the launch reached the bridge", || {
        rig.hue.starts_entered() == 1
    });
    // Read inside the turn before the start, so the apply is what meets the lock.
    let held = rig.state().inner().hold_runtime_for_tests();
    gate.add_permits(8);
    wait_until("the launch applies", || {
        rig.hue.streaming() && rig.state().snapshot.read().phase == LightingPhase::Applying
    });
    (launch, held)
}

fn launch_rig(targets: serde_json::Value) -> Rig {
    Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 } },
            "lastOutputTargets": targets
        }),
        ..RigSetup::default()
    })
}

/// The launch set its wait for the strip after the Off had taken it back, and the strip's connect a
/// second later lit the room again.
#[test]
fn an_off_during_the_launch_restore_is_not_undone_by_the_strip() {
    let rig = launch_rig(json!(["usb", "hue"]));
    let (launch, held) = launching_on_hue(&rig);
    let stop = send_off(&rig);
    drop(held);
    answer(launch);
    assert_eq!(code(stop), "OUTPUTS_APPLIED");

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(
        !rig.state().outputs.waits_for_a_strip(),
        "the next strip to connect would light the mode again"
    );
}

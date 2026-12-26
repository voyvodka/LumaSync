//! An Off, a lock and a sleep win over whatever is still running, whoever ends up running them and
//! however long the bridge takes.

use std::time::Duration;

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};
use tauri::{Listener, Manager};

use super::hue_driver::HueAreaVerdict;
use super::outputs::{
    apply_outputs_with, drop_local_output, note_hue_reachable, output_connected, prepare_away,
    refresh_running_with, release_hue_with, restart_hue_with, ApplyOutputsRequest,
    ApplyOutputsResult, AwayEdge, ConnectedBy, Gone, LightingOrigin,
};
use super::runtime::LightingRuntimeOwner;
use super::snapshot::{
    LightingPhase,
    OutputTarget::{self, Hue, Usb},
    UsbHeldOutReason,
};
use super::test_support::{Rig, RigSetup};
use super::{
    AmbilightPayload, LightingModeConfig, LightingModeKind, LightingRuntimeState, SolidColorPayload,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType,
};
use crate::commands::local_outputs::{LocalOutputRegistry, UsbOutputPlan};
use crate::events::LIGHTING_RUNTIME_CHANGED_EVENT;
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

fn solid(r: u8) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Solid,
        solid: Some(SolidColorPayload {
            r,
            g: 20,
            b: 30,
            brightness: 1.0,
            kelvin: None,
            painted: None,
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

// ---------------------------------------------------------------------------
// An Off whose turn something else takes
// ---------------------------------------------------------------------------

/// The strip's cable pulled while the Off waited: the Off's own turn never ran, and the Hue lights
/// were put back on.
#[test]
fn an_off_an_unplug_overtook_still_switches_the_hue_lights_off() {
    let rig = running(ambilight(), &[Usb, Hue]);
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let stop = send_off(&rig);
    rig.set_serial_connected(false);
    let handle = rig.handle();
    let unplug = spawn(async move { drop_local_output(&handle, Gone::Unplugged).await });
    wait_until("the unplug was recorded", || {
        !state.outputs.intent().targets.contains(&Usb)
    });
    drop(turn);

    assert_eq!(code(stop), "OUTPUTS_SUPERSEDED");
    block_on(unplug).unwrap().unwrap();

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(rig.hue.stop_lights(), vec![HueLightsAfterStop::TurnOff]);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

/// Stop Hue, or Forget, pressed while the Off waited: the strip kept its last frame under an app
/// that said Off.
#[test]
fn an_off_a_hue_release_overtook_still_darkens_everything() {
    let rig = running(solid(200), &[Usb, Hue]);
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let stop = send_off(&rig);
    let handle = rig.handle();
    let release =
        spawn(
            async move { release_hue_with(&handle, HueRuntimeTriggerSource::DeviceSurface).await },
        );
    wait_until("the release was recorded", || {
        !state.outputs.intent().targets.contains(&Hue)
    });
    drop(turn);

    assert_eq!(code(stop), "OUTPUTS_SUPERSEDED");
    assert_eq!(code(release), "OUTPUTS_APPLIED");

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(strip_is_black(&rig), "{:?}", rig.log.packets());
    assert_eq!(rig.hue.stop_lights(), vec![HueLightsAfterStop::TurnOff]);
    assert!(
        rig.log.seq_of("hue:stop:device_surface").is_some(),
        "{:?}",
        rig.log.events()
    );
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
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

#[test]
fn an_off_darkens_the_strip_while_a_hue_restart_waits_on_the_bridge() {
    let rig = running(ambilight(), &[Usb, Hue]);
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart(&rig);

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    assert_eq!(
        rig.state().snapshot.read().mode.kind,
        LightingModeKind::Off,
        "every window says so at once"
    );
    gate.add_permits(1);

    assert_eq!(code(restart), "OUTPUTS_SUPERSEDED");
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
    assert_off_ran(&rig);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

#[test]
fn a_lock_darkens_the_strip_while_a_hue_restart_waits_on_the_bridge() {
    let rig = running(solid(200), &[Usb, Hue]);
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart(&rig);

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the lights were on");
    let handle = rig.handle();
    let leave = spawn(async move { leave.run(&handle).await });
    assert_dark_now(&rig);
    gate.add_permits(1);

    assert_eq!(code(restart), "OUTPUTS_SUPERSEDED");
    assert_eq!(code(leave), "OUTPUTS_APPLIED");
    assert_off_ran(&rig);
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

/// A switch pressed meanwhile sends what the window reads here with one light changed: an empty list, or
/// the one from before, saved the other light as off.
#[test]
fn the_outputs_a_request_asks_for_are_told_before_the_bridge_answers() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "ambilight" },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });
    let selected = || rig.state().snapshot.read().selected_targets;
    let gate = rig.hue.hold_starts();
    let launch = send(
        &rig,
        ApplyOutputsRequest {
            mode: None,
            targets: None,
            lights: None,
            origin: LightingOrigin::Boot,
            scene: None,
        },
    );
    wait_until("the start reached the bridge", || {
        rig.hue.starts_entered() == 1
    });
    assert_eq!(selected(), [Usb, Hue], "at the launch");
    gate.add_permits(1);
    assert_eq!(code(launch), "OUTPUTS_APPLIED");

    let gate = rig.hue.hold_stops();
    let leaving = send(&rig, user(None, Some(&[Usb])));
    wait_until("the stop reached the bridge", || {
        rig.hue.stops_entered() == 1
    });
    assert_eq!(selected(), [Usb], "while Hue is let go of");
    gate.add_permits(1);
    assert_eq!(code(leaving), "OUTPUTS_APPLIED");
}

/// Hue taken out of the mode: the old stream's stop holds the turn. The transaction then goes on to
/// save what it ran, which must not count as the Off's own save.
#[test]
fn an_off_darkens_the_strip_while_a_hue_stop_waits_on_the_bridge() {
    let rig = running(ambilight(), &[Usb, Hue]);
    let gate = rig.hue.hold_stops();
    let removing = send(&rig, user(Some(solid(90)), Some(&[Usb])));
    wait_until("the stop reached the bridge", || {
        rig.hue.stops_entered() == 1
    });

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    gate.add_permits(8);

    answer(removing);
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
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

/// The turn that waited saves the mode it ran once the bridge answers, and must not write it over the
/// Off behind it.
#[test]
fn the_choice_an_off_waits_behind_does_not_save_over_it() {
    let rig = running(ambilight(), &[Usb, Hue]);
    let gate = rig.hue.hold_stops();
    let removing = send(&rig, user(Some(solid(90)), Some(&[Usb])));
    wait_until("the stop reached the bridge", || {
        rig.hue.stops_entered() == 1
    });

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    rig.state().mark_closing();
    gate.add_permits(8);

    answer(removing);
    assert_eq!(code(stop), "OUTPUTS_SHUTTING_DOWN");
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

/// Nothing is lit yet to go dark, and the app has said Off all along.
#[test]
fn an_off_over_a_launch_still_waiting_on_the_bridge_is_saved_before_a_quit() {
    let rig = launch_rig(json!(["hue"]));
    let gate = rig.hue.hold_starts();
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    let launch = send(&rig, launch);
    wait_until("the launch reached the bridge", || {
        rig.hue.starts_entered() == 1
    });

    let stop = send_off(&rig);
    wait_until("the Off was saved", || {
        rig.saved("lightingMode").unwrap()["kind"] == json!("off")
    });
    gate.add_permits(8);
    answer(launch);
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
}

/// A test pattern borrowing Hue waits on the bridge in the same turn.
#[test]
fn an_off_darkens_the_strip_while_a_test_waits_for_hue() {
    let rig = running(ambilight(), &[Usb]);
    let gate = rig.hue.hold_starts();
    let mut borrowing = user(None, Some(&[Hue]));
    borrowing.origin = LightingOrigin::LeaseHue;
    let lease = send(&rig, borrowing);
    wait_until("the lease reached the bridge", || {
        rig.hue.starts_entered() == 1
    });

    let stop = send_off(&rig);
    assert_dark_now(&rig);
    gate.add_permits(1);

    answer(lease);
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

/// A choice the backend refuses settles on what still runs. Done after an Off had arrived, it wrote
/// the running mode over it, and the Off then found nothing to do.
#[test]
fn an_off_is_not_overwritten_by_a_refused_choice_that_ends_after_it() {
    let rig = running(ambilight(), &[Usb]);
    rig.app.state::<LocalOutputRegistry>().poison_for_tests();
    let gate = rig.hue.hold_stops();
    // Hue comes up, the strips cannot be read, and the stream nothing feeds is given back.
    let refused = send(&rig, user(Some(solid(90)), Some(&[Usb, Hue])));
    wait_until("the stop reached the bridge", || {
        rig.hue.stops_entered() == 1
    });

    let stop = send_off(&rig);
    gate.add_permits(8);

    assert_eq!(code(refused), "OUTPUTS_REFUSED");
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(strip_is_black(&rig));
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

/// The bridge work itself is told, so it can stop short: by an Off, and by a mode without Hue, but
/// not by one that still wants the stream it is opening.
#[test]
fn a_hue_start_learns_that_nobody_wants_it_any_more() {
    let rig = running(ambilight(), &[Usb]);
    let gate = rig.hue.hold_starts();
    let adding = send(&rig, user(None, Some(&[Usb, Hue])));
    wait_until("the start reached the bridge", || {
        rig.hue.starts_entered() == 1
    });
    assert!(!rig.hue.start_unwanted());

    let still_wanting = send(&rig, user(Some(solid(9)), None));
    wait_until("the choice was recorded", || {
        rig.state().outputs.intent().kind == LightingModeKind::Solid
    });
    assert!(!rig.hue.start_unwanted());

    let stop = send_off(&rig);
    assert!(rig.hue.start_unwanted());

    gate.add_permits(8);
    answer(adding);
    answer(still_wanting);
    assert_eq!(code(stop), "OUTPUTS_APPLIED");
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

#[test]
fn a_lock_during_the_launch_restore_is_not_undone_by_the_strip() {
    let rig = launch_rig(json!(["usb", "hue"]));
    let (launch, held) = launching_on_hue(&rig);
    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("a mode is coming up");
    drop(held);
    answer(launch);
    block_on(leave.run(&rig.handle())).unwrap();

    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!rig.state().outputs.waits_for_a_strip());
}

/// The strip connected while the restore ran: the wait was answered the moment it was set, ahead of
/// the Off already in the queue.
#[test]
fn an_off_behind_the_launch_restore_wins_over_a_strip_that_came_meanwhile() {
    let rig = launch_rig(json!(["usb", "hue"]));
    let (launch, held) = launching_on_hue(&rig);
    rig.set_serial_connected(true);
    let stop = send_off(&rig);
    drop(held);
    answer(launch);

    assert_eq!(code(stop), "OUTPUTS_APPLIED", "nothing overtook the Off");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

/// Autostart before Wi-Fi is up, and the computer locked while the restore waits for the bridge: the
/// bridge's first answer lit the locked room.
#[test]
fn a_lock_takes_over_a_launch_restore_still_waiting_for_the_bridge() {
    let rig = launch_rig(json!(["hue"]));
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED",
    );
    rig.hue.script_probes(&[HueAreaVerdict::Unreachable]);
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    answer(send(&rig, launch));
    wait_until("the restore parked", || {
        rig.state().outputs.waits_for_the_bridge()
    });

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the restore is taken over");
    block_on(leave.run(&rig.handle())).unwrap();
    assert!(!rig.state().outputs.waits_for_the_bridge());
    note_hue_reachable(&rig.handle(), true);
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the restore comes back");
    block_on(back.run(&rig.handle())).unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    assert!(rig.hue.streaming());
}

/// Locked a few seconds earlier, while the restore was still asking: the return ran it as an ordinary
/// one, which waits for nothing, and a bridge still silent then left the room dark for good.
#[test]
fn a_lock_during_the_launchs_hue_start_brings_the_restore_back_as_a_launch() {
    let rig = launch_rig(json!(["hue"]));
    let refuse = || {
        rig.hue.script_start_with_details(
            "CONFIG_NOT_READY_GATE_BLOCKED",
            "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED",
        );
        rig.hue.script_probes(&[HueAreaVerdict::Unreachable]);
    };
    refuse();
    let gate = rig.hue.hold_starts();
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    let launch = send(&rig, launch);
    wait_until("the launch reached the bridge", || {
        rig.hue.starts_entered() == 1
    });

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("a mode is coming up");
    gate.add_permits(8);
    answer(launch);
    block_on(leave.run(&rig.handle())).unwrap();
    assert!(!rig.state().outputs.waits_for_the_bridge());

    refuse();
    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the restore comes back");
    block_on(back.run(&rig.handle())).unwrap();
    wait_until("the restore waits for the bridge again", || {
        rig.state().outputs.waits_for_the_bridge()
    });
    note_hue_reachable(&rig.handle(), true);
    wait_until("the restore resumed", || {
        rig.running().kind == LightingModeKind::Solid
    });
}

/// A launch that has ended is no launch any more: what runs comes back as it ran.
#[test]
fn a_lock_after_the_launch_ended_brings_its_mode_back_without_a_wait() {
    let rig = launch_rig(json!(["hue"]));
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    answer(send(&rig, launch));
    assert_eq!(rig.running().kind, LightingModeKind::Solid);

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the lights were on");
    block_on(leave.run(&rig.handle())).unwrap();
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED",
    );
    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the mode comes back");
    block_on(back.run(&rig.handle())).unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(rig.hue.probes_made(), 0);
}

/// The same with the strip as what the restore waits for.
#[test]
fn a_lock_takes_over_a_launch_restore_still_waiting_for_the_strip() {
    let rig = launch_rig(json!(["usb"]));
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    answer(send(&rig, launch));
    assert!(rig.state().outputs.waits_for_a_strip());

    let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the restore is taken over");
    block_on(leave.run(&rig.handle())).unwrap();
    assert!(!rig.state().outputs.waits_for_a_strip());

    let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the restore comes back");
    block_on(back.run(&rig.handle())).unwrap();
    assert!(
        rig.state().outputs.waits_for_a_strip(),
        "the strip may still be settling after the wake"
    );
    rig.set_serial_connected(true);
    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(super::TEST_PORT.to_string()),
        ConnectedBy::Itself,
    );
    wait_until("the restore resumed on the strip", || {
        rig.running().kind == LightingModeKind::Solid
    });
}

/// The next Hue start finds a bridge that is silent, and so does the wait's one look at the area.
fn bridge_is_silent(rig: &Rig) {
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED",
    );
    rig.hue.script_probes(&[HueAreaVerdict::Unreachable]);
}

fn connect_strip(rig: &Rig) {
    rig.set_serial_connected(true);
    output_connected(
        &rig.handle(),
        &UsbOutputPlan::Serial(super::TEST_PORT.to_string()),
        ConnectedBy::Itself,
    );
}

/// A launch on both outputs whose strip runs the mode while Hue waits for the bridge.
fn launched_on_the_strip_alone(strip_first: bool) -> Rig {
    launched_on_the_strip_alone_with(launch_rig(json!(["usb", "hue"])), strip_first)
}

fn launched_on_the_strip_alone_with(rig: Rig, strip_first: bool) -> Rig {
    rig.set_serial_connected(strip_first);
    bridge_is_silent(&rig);
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    answer(send(&rig, launch));
    wait_until("Hue waits for the bridge", || {
        rig.state().outputs.waits_for_the_bridge()
    });
    if !strip_first {
        connect_strip(&rig);
    }
    wait_until("the strip runs the mode", || {
        rig.state().snapshot.read().active_targets == [Usb]
    });
    // The turn that lit the strip has ended.
    drop(block_on(rig.state().transitions.lock()));
    rig
}

/// The strip came up first and Hue was still to join it. The lock took that wait back, and the return
/// asked Hue once or not at all: its lights stayed dark until the user picked Hue again.
#[test]
fn a_lock_while_hue_is_still_to_join_the_launch_leaves_it_to_join_on_return() {
    for strip_first in [true, false] {
        let rig = launched_on_the_strip_alone(strip_first);

        let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("the strip is lit");
        block_on(leave.run(&rig.handle())).unwrap();
        assert!(!rig.state().outputs.waits_for_the_bridge());
        assert_eq!(rig.running().kind, LightingModeKind::Off);

        bridge_is_silent(&rig);
        let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the mode comes back");
        block_on(back.run(&rig.handle())).unwrap();
        assert_eq!(rig.state().snapshot.read().active_targets, [Usb]);
        wait_until("Hue waits for the bridge again", || {
            rig.state().outputs.waits_for_the_bridge()
        });

        note_hue_reachable(&rig.handle(), true);
        wait_until("Hue joined the strip", || {
            rig.state().snapshot.read().active_targets == [Usb, Hue]
        });
    }
}

/// With the strip gone too, the launch goes on waiting for the light it still has.
#[test]
fn an_unplug_while_hue_is_still_to_join_the_launch_leaves_the_mode_to_hue() {
    for strip_first in [true, false] {
        let rig = launched_on_the_strip_alone(strip_first);
        bridge_is_silent(&rig);

        rig.set_serial_connected(false);
        block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        wait_until("Hue still waits for the bridge", || {
            rig.state().outputs.waits_for_the_bridge()
        });

        note_hue_reachable(&rig.handle(), true);
        wait_until("the mode went on with Hue", || {
            rig.state().snapshot.read().active_targets == [Hue]
        });
        assert_eq!(rig.running().kind, LightingModeKind::Solid);
        assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
        wait_until("the strip is said to be out, not the lights", || {
            rig.state().snapshot.read().usb_held_out_reason == Some(UsbHeldOutReason::Unplugged)
        });
    }
}

/// The cable goes, and the unplug is on record.
fn unplug(rig: &Rig) -> JoinHandle<Result<Option<ApplyOutputsResult>, String>> {
    rig.set_serial_connected(false);
    rig.state().lose_serial_port(super::TEST_PORT);
    let handle = rig.handle();
    let unplug = spawn(async move { drop_local_output(&handle, Gone::Unplugged).await });
    wait_until("the unplug was recorded", || {
        let outputs = &rig.state().outputs;
        !outputs.intent().targets.contains(&Usb) && !outputs.waits_for_the_bridge()
    });
    unplug
}

/// The cable went back in while the unplug's turn waited for a bridge that then refused. The turn still
/// read the strip as deselected and stopped the mode: the strip kept its last frame, or stayed dark
/// under a Solid colour, and nothing the user pressed under that Off reached it.
#[test]
fn a_strip_plugged_back_in_while_its_unplug_asks_the_bridge_keeps_the_mode() {
    for kind in ["solid", "ambilight"] {
        let rig = launch_rig(json!(["usb", "hue"]));
        rig.seed(json!({
            "lightingMode": { "kind": kind, "solid": { "r": 200, "g": 60, "b": 70, "brightness": 1 } }
        }));
        let rig = launched_on_the_strip_alone_with(rig, true);
        bridge_is_silent(&rig);
        let gate = rig.hue.hold_starts();
        let asked = rig.hue.starts_entered();
        let unplug = unplug(&rig);
        wait_until("the unplug asks the bridge", || {
            rig.hue.starts_entered() > asked
        });

        rig.log.clear();
        connect_strip(&rig);
        gate.add_permits(8);
        block_on(unplug).unwrap().unwrap();

        assert_eq!(json!(rig.running().kind), json!(kind));
        let shown = rig.state().snapshot.read();
        assert_eq!(shown.active_targets, [Usb]);
        assert_eq!(shown.usb_held_out_reason, None);
        wait_until("the strip is written again", || {
            !rig.log.packets().is_empty() && !strip_is_black(&rig)
        });

        // As beside any launch on the strip, Hue joins once the bridge answers.
        wait_until("Hue waits for the bridge again", || {
            rig.state().outputs.waits_for_the_bridge()
        });
        note_hue_reachable(&rig.handle(), true);
        wait_until("Hue joined the strip", || {
            rig.state().snapshot.read().active_targets == [Usb, Hue]
        });
    }
}

/// The same with a mode chosen before the unplug got its turn, which asks the bridge in its place.
#[test]
fn a_choice_that_overtook_an_unplug_runs_on_the_strip_that_came_back() {
    let rig = launched_on_the_strip_alone(true);
    bridge_is_silent(&rig);
    let gate = rig.hue.hold_starts();
    let asked = rig.hue.starts_entered();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    let unplug = unplug(&rig);
    let chosen = send(&rig, user(Some(ambilight()), None));
    wait_until("the choice was recorded", || {
        state.outputs.intent().kind == LightingModeKind::Ambilight
    });
    drop(turn);
    wait_until("the choice asks the bridge", || {
        rig.hue.starts_entered() > asked
    });

    connect_strip(&rig);
    gate.add_permits(8);
    block_on(unplug).unwrap().unwrap();

    let chosen = answer(chosen);
    assert_eq!(chosen.status.code, "OUTPUTS_APPLIED_PARTIAL", "{chosen:?}");
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    assert_eq!(rig.state().snapshot.read().active_targets, [Usb]);
}

/// The computer locked before the unplug got its turn, or while that turn asked the bridge. The unplug had
/// taken the wait back and the lock saw no launch in what it put out: the return asked Hue once and gave up.
#[test]
fn a_lock_that_overtakes_an_unplug_still_leaves_hue_to_join() {
    for asking in [false, true] {
        let rig = launched_on_the_strip_alone(true);
        let state = rig.state();
        bridge_is_silent(&rig);
        let gate = rig.hue.hold_starts();
        let asked = rig.hue.starts_entered();
        let mut turn = Some(block_on(state.transitions.lock()));
        let unplug = unplug(&rig);
        if asking {
            turn.take();
            wait_until("the unplug asks the bridge", || {
                rig.hue.starts_entered() > asked
            });
        }

        let leave = prepare_away(&rig.handle(), AwayEdge::Leave).expect("a mode is still wanted");
        drop(turn);
        gate.add_permits(8);
        block_on(unplug).unwrap().unwrap();
        block_on(leave.run(&rig.handle())).unwrap();
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        assert!(!state.outputs.waits_for_the_bridge());

        if asking {
            bridge_is_silent(&rig);
        }
        let back = prepare_away(&rig.handle(), AwayEdge::Return).expect("the mode comes back");
        block_on(back.run(&rig.handle())).unwrap();
        wait_until("Hue waits for the bridge again", || {
            state.outputs.waits_for_the_bridge()
        });
        note_hue_reachable(&rig.handle(), true);
        wait_until("the mode went on with Hue", || {
            state.snapshot.read().active_targets == [Hue]
        });
    }
}

/// The cable is pulled while the launch still asks the bridge, with nothing lit yet: the unplug asked Hue once
/// and gave it up for the session.
#[test]
fn an_unplug_while_the_launch_asks_the_bridge_leaves_hue_to_come() {
    let rig = launch_rig(json!(["usb", "hue"]));
    let state = rig.state();
    rig.set_serial_connected(true);
    for _ in 0..3 {
        bridge_is_silent(&rig);
    }
    let gate = rig.hue.hold_starts();
    let mut boot = user(None, None);
    boot.origin = LightingOrigin::Boot;
    let launch = send(&rig, boot);
    wait_until("the launch asks the bridge", || {
        rig.hue.starts_entered() == 1
    });
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    let unplug = unplug(&rig);
    gate.add_permits(8);
    answer(launch);
    block_on(unplug).unwrap().unwrap();

    wait_until("Hue is waited for", || state.outputs.waits_for_the_bridge());
    rig.hue.rescript_starts(&[]);
    note_hue_reachable(&rig.handle(), true);
    wait_until("the mode comes up on Hue", || {
        state.snapshot.read().active_targets == [Hue]
    });
}

/// The cable went back in and out again before the bridge answered the first unplug, which had taken the wait
/// back: the second saw none, asked Hue once and gave it up for the session.
#[test]
fn a_second_unplug_before_the_bridge_answers_still_leaves_hue_to_join() {
    let rig = launched_on_the_strip_alone(true);
    let state = rig.state();
    for _ in 0..3 {
        bridge_is_silent(&rig);
    }
    let gate = rig.hue.hold_starts();
    let asked = rig.hue.starts_entered();
    let first = unplug(&rig);
    wait_until("the unplug asks the bridge", || {
        rig.hue.starts_entered() > asked
    });
    connect_strip(&rig);
    wait_until("the strip is selected again", || {
        state.outputs.intent().targets.contains(&Usb)
    });
    let second = unplug(&rig);
    gate.add_permits(8);
    block_on(first).unwrap().unwrap();
    block_on(second).unwrap().unwrap();

    wait_until("Hue waits for the bridge again", || {
        state.outputs.waits_for_the_bridge()
    });
    rig.hue.rescript_starts(&[]);
    note_hue_reachable(&rig.handle(), true);
    wait_until("the mode goes on with Hue", || {
        state.snapshot.read().active_targets == [Hue]
    });
}

/// A saved setting is applied and the strip fails while a bridge that is forgotten waits for its turn. The mode
/// ended and was still wanted, so the next lock and unlock lit it by itself.
#[test]
fn a_mode_that_a_refresh_ends_ahead_of_a_forgotten_bridge_stays_over() {
    let rig = running(solid(90), &[Usb]);
    let state = rig.state();
    rig.fail_usb_writes(usize::MAX);
    let handle = rig.handle();
    let (tell, told) = std::sync::mpsc::channel();
    let tell = std::sync::Mutex::new(Some(tell));
    rig.app.listen(LIGHTING_RUNTIME_CHANGED_EVENT, move |_| {
        let state = handle.state::<LightingRuntimeState>();
        if state.snapshot.read().phase != LightingPhase::Applying {
            return;
        }
        let Some(tell) = tell.lock().unwrap().take() else {
            return;
        };
        let app = handle.clone();
        let trigger = HueRuntimeTriggerSource::DeviceSurface;
        tell.send(spawn(async move { release_hue_with(&app, trigger).await }))
            .unwrap();
        wait_until("the bridge is on its way out", || {
            state.waiting_for_the_turn() > 0
        });
    });

    block_on(refresh_running_with(&rig.handle())).unwrap();
    let forgets = told.try_recv().expect("it came during the refresh");
    block_on(forgets).unwrap().unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(state.outputs.intent().kind, LightingModeKind::Off);
    assert!(prepare_away(&rig.handle(), AwayEdge::Leave).is_none());
    assert!(prepare_away(&rig.handle(), AwayEdge::Return).is_none());
}

/// Off stays Off for a lock too: a wait the user's own Off took back brings nothing back.
#[test]
fn a_lock_after_off_brings_nothing_back() {
    let rig = launch_rig(json!(["usb"]));
    let mut launch = user(None, None);
    launch.origin = LightingOrigin::Boot;
    answer(send(&rig, launch));
    answer(send_off(&rig));

    assert!(prepare_away(&rig.handle(), AwayEdge::Leave).is_none());
    assert!(prepare_away(&rig.handle(), AwayEdge::Return).is_none());
}

// ---------------------------------------------------------------------------
// A choice while the Hue stream reconnects
// ---------------------------------------------------------------------------

/// The start answers "already active" while the monitor brings the stream back. The choice then found
/// no stream to run on, left Hue out as unreachable and stopped the reconnect.
#[test]
fn a_choice_during_a_hue_reconnect_keeps_hue() {
    for outputs in [&[Usb, Hue][..], &[Hue]] {
        let rig = running(ambilight(), outputs);
        rig.hue.stream_drops();
        rig.hue.script_starts(&["HUE_START_NOOP_ALREADY_ACTIVE"]);

        let chosen = answer(send(&rig, user(Some(solid(90)), None)));

        assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
        assert_eq!(chosen.outcome.hue_left_out, None);
        assert!(rig.hue.stop_lights().is_empty(), "{:?}", rig.log.events());
        assert_eq!(rig.running().kind, LightingModeKind::Solid);
        assert_eq!(chosen.snapshot.selected_targets, outputs);

        rig.hue.stream_up();
        assert!(
            rig.hue.received_frame(Duration::from_secs(2)),
            "the stream that comes back is handed the colour"
        );
    }
}

/// The bridge page moved to another area while the old one's stream was coming back: the start said
/// "already active", and the old area's lamps played the mode under a page that named the new one.
#[test]
fn a_mode_or_setting_during_a_reconnect_goes_to_the_area_saved_since() {
    for by_choice in [true, false] {
        for outputs in [&[Usb, Hue][..], &[Hue]] {
            let rig = running(ambilight(), outputs);
            rig.hue.stream_drops();
            rig.seed(json!({ "lastHueAreaId": "area-2" }));

            if by_choice {
                let chosen = answer(send(&rig, user(Some(solid(90)), None)));
                assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
            } else {
                block_on(refresh_running_with(&rig.handle())).unwrap();
            }

            assert_eq!(rig.hue.start_areas(), ["area-1", "area-2"]);
            assert_eq!(rig.hue.live_area().as_deref(), Some("area-2"));
            assert_eq!(rig.hue.stop_lights(), [HueLightsAfterStop::Restore]);
            assert_eq!(rig.state().snapshot.read().active_targets, outputs);
        }
    }
}

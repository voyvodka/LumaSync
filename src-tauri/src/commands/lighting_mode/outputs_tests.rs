//! The lighting transaction, scenario by scenario. Each test drives the real
//! `apply_mode_change` over a still frame and a recording serial sender, a
//! fake Hue driver that publishes into a real `HueOutputLive`, and an
//! in-memory shell state, then reads what the hardware saw (one ordered event
//! log), what was published, and what was saved.
//!
//! Most scenarios port a case of the frontend orchestrator's suite
//! (`useLightingModeOrchestrator.test.ts`); the name says the behaviour, the
//! comment above it names the case it came from.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};
use tauri::Manager;

use super::hue_driver::HueAreaVerdict;
use super::outputs::{
    apply_outputs_with, drop_local_output, note_hue_reachable, output_connected, release_hue_with,
    restart_hue_with, ApplyOutputsRequest, ApplyOutputsResult, ConnectedBy, Gone, LightingOrigin,
    BOOT_HUE_RETRY_WINDOW,
};
use super::snapshot::{HueLeftOutReason, LightingPhase, OutputTarget};
use super::test_support::{calibration, Rig, RigSetup};
use super::transition::set_lighting_mode_blocking;
use super::tuning::{retune_lighting, LightingTuning};
use super::usb_output::SOLID_HOLD_INTERVAL;
use super::{
    stop_lighting_blocking, AmbilightPayload, LightingModeConfig, LightingModeKind,
    SolidColorPayload, ACTIVE_AMBILIGHT_WORKERS,
};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType,
};
use crate::commands::local_outputs::{LocalOutputRegistry, UsbOutputPlan};
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};
use crate::shutdown::{app_cleanup_steps, run_cleanup, CleanupBudget};
use crate::test_wait::{wait_until, FAR_OFF};

use OutputTarget::{Hue, Usb};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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

fn ambilight(brightness: f32) -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Ambilight,
        ambilight: Some(AmbilightPayload {
            brightness,
            ..AmbilightPayload::default()
        }),
        ..LightingModeConfig::default()
    }
}

fn off() -> LightingModeConfig {
    LightingModeConfig::default()
}

fn request(
    origin: LightingOrigin,
    mode: Option<LightingModeConfig>,
    targets: Option<&[OutputTarget]>,
) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|targets| targets.iter().map(|t| t.as_str().to_string()).collect()),
        lights: None,
        origin,
        scene: None,
    }
}

fn user(mode: Option<LightingModeConfig>, targets: Option<&[OutputTarget]>) -> ApplyOutputsRequest {
    request(LightingOrigin::User, mode, targets)
}

fn apply(rig: &Rig, request: ApplyOutputsRequest) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

fn spawn_apply(
    rig: &Rig,
    request: ApplyOutputsRequest,
) -> JoinHandle<Result<ApplyOutputsResult, String>> {
    let handle = rig.handle();
    spawn(async move { apply_outputs_with(&handle, request).await })
}

/// The strip every rig connects.
fn strip() -> UsbOutputPlan {
    UsbOutputPlan::Serial(super::TEST_PORT.to_string())
}

/// That strip as saved: one that is not connected is missing, rather than never added.
fn strip_saved() -> serde_json::Value {
    json!({ "ledStrips": [{
        "id": "strip-1",
        "enabled": true,
        "transport": { "kind": "serial", "portName": super::TEST_PORT },
        "hardware": {},
        "layout": calibration(),
    }] })
}

/// The watcher's half of a cable pulled, once the registry holds no other output.
fn unplug(rig: &Rig) -> Option<ApplyOutputsResult> {
    rig.set_serial_connected(false);
    block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).expect("the drop resolves")
}

fn release(rig: &Rig, trigger: HueRuntimeTriggerSource) -> ApplyOutputsResult {
    block_on(release_hue_with(&rig.handle(), trigger)).expect("release resolves")
}

fn spawn_restart_hue(rig: &Rig) -> JoinHandle<Result<ApplyOutputsResult, String>> {
    let handle = rig.handle();
    spawn(async move { restart_hue_with(&handle).await })
}

/// Brings a mode up as a user choice and forgets what that took.
fn running(rig: &Rig, mode: LightingModeConfig, targets: &[OutputTarget]) {
    let started = apply(rig, user(Some(mode), Some(targets)));
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
}

fn events(rig: &Rig) -> Vec<String> {
    rig.log.events()
}

fn has(rig: &Rig, event: &str) -> bool {
    events(rig).iter().any(|e| e == event)
}

fn order(rig: &Rig, first: &str, then: &str) -> bool {
    match (rig.log.seq_of(first), rig.log.seq_of(then)) {
        (Some(a), Some(b)) => a < b,
        _ => false,
    }
}

fn mode_events(rig: &Rig) -> Vec<String> {
    events(rig)
        .into_iter()
        .filter(|e| e.starts_with("mode:"))
        .collect()
}

fn poison<T: Send>(mutex: &Mutex<T>) {
    let _ = std::thread::scope(|scope| {
        scope
            .spawn(|| {
                let _guard = mutex.lock();
                panic!("poisoning the lock on purpose");
            })
            .join()
    });
}

// ---------------------------------------------------------------------------
// Removing a target from a running mode
// ---------------------------------------------------------------------------

/// "drops USB by re-applying the mode on Hue, not by stopping the runtime"
#[test]
fn dropping_usb_re_applies_the_mode_on_hue() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);

    let result = apply(&rig, user(None, Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(events(&rig), vec!["mode:solid:hue"]);
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.mode.targets, Some(vec!["hue".to_string()]));
}

/// "falls back to stopping the runtime when the re-apply is refused with the
/// old mode still running"
#[test]
fn a_refused_usb_removal_stops_the_strip_rather_than_leave_it_lit() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    rig.hue.stream_drops();
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    let result = apply(&rig, user(None, Some(&[Hue])));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert!(result.outcome.mode_ended);
    assert!(has(&rig, "mode:off:"), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!result.snapshot.active_targets.contains(&Usb));
}

#[test]
fn unplugging_the_only_target_ends_the_mode_and_keeps_the_selection() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    let written_before = rig.written_keys().len();

    let result = unplug(&rig).expect("the mode follows");

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(result.outcome.mode_ended);
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert!(!rig.worker_running());
    assert_eq!(rig.written_keys().len(), written_before);
}

// ---------------------------------------------------------------------------
// Off
// ---------------------------------------------------------------------------

/// "routes the OFF transition to stopLighting and clears active targets"
#[test]
fn off_stops_the_worker_and_clears_the_outputs() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);

    let result = apply(&rig, user(Some(off()), None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(has(&rig, "mode:off:"));
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(result.snapshot.active_targets.is_empty());
    assert_eq!(result.snapshot.phase, LightingPhase::Idle);
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

/// "still asks the other target to stop" and "drops the target that stopped
/// and keeps the one that did not"
#[test]
fn off_still_stops_hue_when_the_strip_stop_fails() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb, Hue]);
    poison(&rig.state().runtime);

    let result = apply(&rig, user(Some(off()), None));

    assert!(has(&rig, "hue:stop:mode_control"), "{:?}", events(&rig));
    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.outcome.stop_failed, vec![Usb]);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.snapshot.phase, LightingPhase::Idle);
}

// ---------------------------------------------------------------------------
// Off turns the lights off — a user's Off only
// ---------------------------------------------------------------------------

/// What a blank of the rig's 59-LED strip puts on the wire.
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

/// Strip packets sent after `event`.
fn packets_after(rig: &Rig, event: &str) -> Vec<Vec<u8>> {
    let at = rig.log.seq_of(event).expect("the event happened");
    rig.log
        .packets()
        .into_iter()
        .filter(|(seq, _)| *seq > at)
        .map(|(_, packet)| packet)
        .collect()
}

fn hue_stops(rig: &Rig) -> Vec<HueLightsAfterStop> {
    rig.hue.stop_lights()
}

/// A strip holds the last frame it was sent, so stopping the worker alone
/// left Ambilight's last colours up.
#[test]
fn off_paints_the_strip_black_once_the_worker_has_stopped() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb]);
    wait_until("the worker never drove the strip", || {
        !rig.log.packets().is_empty()
    });

    apply(&rig, user(Some(off()), None));

    assert_eq!(packets_after(&rig, "mode:off:"), vec![black_frame()]);
    assert!(!rig.worker_running());
}

#[test]
fn off_switches_the_hue_lights_off_by_default() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);

    apply(&rig, user(Some(off()), None));

    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::TurnOff]);
    assert!(
        order(&rig, "mode:off:", "hue:stop:mode_control"),
        "{:?}",
        events(&rig)
    );
}

/// Only pressing Off turns lights off. Taking Hue out of a running mode, the
/// Devices card's stop, and a mode that ends because its outputs went all
/// let the lights go back as they were — and leave the strip alone.
#[test]
fn every_other_way_hue_output_ends_puts_the_lights_back() {
    // One rig at a time: each holds the worker-test guard.
    let ended_by = |end: &dyn Fn(&Rig)| {
        let rig = Rig::new(RigSetup::default());
        running(&rig, solid(1), &[Usb, Hue]);
        end(&rig);
        let blanked = rig
            .log
            .seq_of("mode:off:")
            .is_some_and(|_| !packets_after(&rig, "mode:off:").is_empty());
        (hue_stops(&rig), blanked)
    };
    let restored = (vec![HueLightsAfterStop::Restore], false);

    assert_eq!(
        ended_by(&|rig| {
            apply(rig, user(None, Some(&[Usb])));
        }),
        restored,
        "Hue taken out of the running mode"
    );
    assert_eq!(
        ended_by(&|rig| {
            release(rig, HueRuntimeTriggerSource::DeviceSurface);
        }),
        restored,
        "the Devices card's stop"
    );
    assert_eq!(
        ended_by(&|rig| {
            apply(rig, user(None, Some(&[])));
        }),
        restored,
        "every output deselected is not pressing Off"
    );
}

/// A launch that finds Off saved has nothing running to switch off.
#[test]
fn a_launch_whose_saved_mode_is_off_touches_no_light() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "off" },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });

    let result = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(hue_stops(&rig).is_empty(), "{:?}", events(&rig));
    assert!(rig.log.packets().is_empty());
}

/// A WLED device leaves realtime mode ~2 s after the last frame and goes back
/// to its own effect, so black alone does not keep it dark.
#[test]
fn off_on_a_wled_strip_paints_it_black_and_switches_it_off() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let receiver = std::net::UdpSocket::bind("127.0.0.1:0").unwrap();
    receiver.set_read_timeout(Some(FAR_OFF)).unwrap();
    let config = WledSinkConfig {
        ip: "127.0.0.1".parse().unwrap(),
        port: receiver.local_addr().unwrap().port(),
        led_count: 59,
        protocol: WledProtocol::Drgb,
    };
    rig.app.state::<LocalOutputRegistry>().wled_bound(config);
    running(&rig, solid(200), &[Usb]);
    let mut datagram = [0u8; 2048];
    let (len, _) = receiver.recv_from(&mut datagram).expect("the Solid frame");
    assert!(datagram[2..len].iter().any(|byte| *byte != 0));

    apply(&rig, user(Some(off()), None));

    // Resends of the Solid frame from before the Off may still be queued.
    let len = loop {
        let (len, _) = receiver.recv_from(&mut datagram).expect("a black frame");
        if datagram[2..len].iter().all(|byte| *byte == 0) {
            break len;
        }
    };
    assert_eq!(datagram[0], 2, "DRGB");
    assert_eq!(len, 2 + 59 * 3);
    let lets_go = rig.state().lock_owner_recovered().solid_holds.is_empty();
    assert!(lets_go, "the Solid frame is still held");
    receiver
        .set_read_timeout(Some(SOLID_HOLD_INTERVAL + SOLID_HOLD_INTERVAL / 5))
        .unwrap();
    assert!(
        receiver.recv_from(&mut datagram).is_err(),
        "nothing may follow the black frame: a held Solid frame would light the switched-off device again"
    );
    assert!(
        order(&rig, "mode:off:", "wled:off:127.0.0.1"),
        "{:?}",
        events(&rig)
    );
}

// ---------------------------------------------------------------------------
// Starts that fail, and starts that run
// ---------------------------------------------------------------------------

/// "does not commit or persist a mode the backend refused to start"
#[test]
fn a_start_that_failed_is_neither_shown_nor_saved() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb])));

    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Off);
    assert!(!result.snapshot.active_targets.contains(&Usb));
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert!(!rig.written_keys().contains(&"lightingMode".to_string()));
}

/// "does not commit when a gate refuses while another kind is still live"
#[test]
fn a_gate_refusal_keeps_the_mode_that_runs() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    rig.set_serial_connected(false);
    let saved_before = rig.saved("lightingMode");

    let result = apply(&rig, user(Some(ambilight(1.0)), None));

    assert_eq!(result.status.code, "OUTPUTS_REFUSED");
    assert_eq!(
        result.status.details.as_deref(),
        Some("DEVICE_NOT_CONNECTED")
    );
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Solid);
    assert_eq!(rig.saved("lightingMode"), saved_before);
}

/// "commits the mode when the backend accepts it" and "stays silent when the
/// start succeeds"
#[test]
fn an_accepted_start_is_shown_and_saved() {
    let rig = Rig::new(RigSetup::default());

    let result = apply(&rig, user(Some(ambilight(0.8)), Some(&[Usb])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.kind, LightingModeKind::Ambilight);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(
        result.outcome.apply_status.map(|s| s.code).as_deref(),
        Some("AMBILIGHT_MODE_STARTED")
    );
    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
    wait_until("the strip never received a frame", || {
        !rig.log.packets().is_empty()
    });
}

// ---------------------------------------------------------------------------
// A strip nobody has laid out
// ---------------------------------------------------------------------------

/// "fills omitted payloads from the current mode and carries the selected targets"
#[test]
fn a_mode_choice_keeps_the_last_payloads_and_saves_the_selection() {
    let rig = Rig::new(RigSetup::default());
    let mut first = solid(10);
    first.ambilight = Some(AmbilightPayload {
        brightness: 0.7,
        saturation: Some(1.3),
        ..AmbilightPayload::default()
    });
    running(&rig, first, &[Usb]);

    let bare = LightingModeConfig {
        kind: LightingModeKind::Solid,
        ..LightingModeConfig::default()
    };
    let result = apply(&rig, user(Some(bare), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.mode.solid.as_ref().map(|s| s.r), Some(10));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["r"], json!(10));
    assert_eq!(
        saved["ambilight"]["saturation"]
            .as_f64()
            .map(|s| (s * 10.0).round()),
        Some(13.0)
    );
    // One brightness: the Ambilight kept is saved at the one Solid was chosen with.
    assert_eq!(
        saved["ambilight"]["brightness"],
        saved["solid"]["brightness"]
    );
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

// ---------------------------------------------------------------------------
// Hue left out of a [usb, hue] start
// ---------------------------------------------------------------------------

/// "re-dispatches once on USB alone and runs the mode" — Rust knows the start
/// failed, so the doomed [usb, hue] apply is never sent.
#[test]
fn a_gated_hue_start_runs_the_mode_on_usb_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(mode_events(&rig), vec!["mode:ambilight:usb"]);
    assert_eq!(result.snapshot.mode.targets, Some(vec!["usb".to_string()]));
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert_eq!(
        result.outcome.hue_left_out,
        Some(HueLeftOutReason::Unreachable)
    );
    assert_eq!(
        result.snapshot.hue_held_out_reason,
        Some(HueLeftOutReason::Unreachable)
    );
    assert!(
        !has(&rig, "hue:stop:system"),
        "an idle, gated start has nothing to cancel"
    );
}

/// "never persists the reduced target set"
#[test]
fn a_left_out_hue_is_never_saved_away() {
    let rig = Rig::new(RigSetup {
        state: json!({ "lastOutputTargets": ["usb", "hue"] }),
        ..RigSetup::default()
    });
    rig.hue.script_starts(&["CONFIG_NOT_READY_GATE_BLOCKED"]);

    apply(&rig, user(Some(ambilight(1.0)), None));

    assert!(!rig
        .written_keys()
        .contains(&"lastOutputTargets".to_string()));
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved.get("targets"), None);
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
}

// ---------------------------------------------------------------------------
// Hue restarted from its page (Start again, Reconnect)
// ---------------------------------------------------------------------------

fn running_on_both() -> Rig {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    rig
}

#[test]
fn an_off_behind_a_hue_restart_leaves_no_stream() {
    let rig = running_on_both();
    let gate = rig.hue.hold_starts();
    let restart = spawn_restart_hue(&rig);
    let entered = rig.hue.starts_entered();
    wait_until("the restart reached Hue", || {
        rig.hue.starts_entered() > entered || has(&rig, "hue:restart")
    });
    let stop = spawn_apply(&rig, user(Some(off()), None));
    wait_until("the Off was recorded", || {
        rig.state().outputs.intent().kind == LightingModeKind::Off
    });
    gate.add_permits(1);

    let restart = block_on(restart).unwrap().unwrap();
    let stop = block_on(stop).unwrap().unwrap();

    assert_eq!(restart.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(stop.status.code, "OUTPUTS_APPLIED");
    assert!(!rig.hue.streaming());
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(hue_stops(&rig), vec![HueLightsAfterStop::TurnOff]);
}

// ---------------------------------------------------------------------------
// USB added to a running Hue mode
// ---------------------------------------------------------------------------

// A strip unplugged and plugged back in leaves a dead cached session: the next start's first write
// fails. That used to end the whole mode, Hue with it (live, 27 Sep).

#[test]
fn an_ambilight_start_whose_usb_write_fails_runs_on_hue_alone() {
    let rig = Rig::new(RigSetup::default());
    rig.fail_usb_writes(1);

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(
        result.snapshot.mode.kind,
        LightingModeKind::Ambilight,
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
}

// ---------------------------------------------------------------------------
// Releasing Hue from outside the mode controls
// ---------------------------------------------------------------------------

#[test]
fn releasing_hue_from_usb_and_hue_re_applies_on_usb_first() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, ambilight(1.0), &[Usb, Hue]);
    let written_before = rig.written_keys().len();

    let result = release(&rig, HueRuntimeTriggerSource::DeviceSurface);

    assert!(
        order(&rig, "mode:ambilight:usb", "hue:stop:device_surface"),
        "{:?}",
        events(&rig)
    );
    assert_eq!(result.snapshot.selected_targets, vec![Usb]);
    assert_eq!(result.snapshot.active_targets, vec![Usb]);
    assert_eq!(rig.written_keys().len(), written_before);
}

// ---------------------------------------------------------------------------
// The test lease
// ---------------------------------------------------------------------------

#[test]
fn the_lease_gives_back_only_what_it_opened() {
    let rig = Rig::new(RigSetup::default());
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));
    assert_eq!(events(&rig), vec!["hue:start", "hue:stop:mode_control"]);

    // Already streaming: someone else's, so neither opened nor stopped.
    rig.log.clear();
    rig.hue.stream_up();
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[Hue])));
    apply(&rig, request(LightingOrigin::LeaseHue, None, Some(&[])));
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
}

// ---------------------------------------------------------------------------
// Tickets: the newest request wins
// ---------------------------------------------------------------------------

#[test]
fn a_queued_off_supersedes_a_start_in_flight() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);
    let stop = spawn_apply(&rig, user(Some(off()), None));
    // The Off is queued behind the start's turn; the start has not resumed.
    rig.wait_in_the_queue(1);
    gate.add_permits(1);

    let start = block_on(start).unwrap().unwrap();
    let stop = block_on(stop).unwrap().unwrap();

    assert_eq!(start.status.code, "OUTPUTS_SUPERSEDED");
    assert_eq!(stop.status.code, "OUTPUTS_APPLIED");
    assert!(stop.request_id > start.request_id);
    assert!(
        mode_events(&rig)
            .iter()
            .all(|e| !e.starts_with("mode:ambilight")),
        "{:?}",
        events(&rig)
    );
    assert!(
        has(&rig, "hue:stop:mode_control"),
        "the stream the start opened is given back"
    );
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
    assert_eq!(rig.saved("lightingMode").unwrap()["kind"], json!("off"));
}

// ---------------------------------------------------------------------------
// Retunes
// ---------------------------------------------------------------------------

fn solid_tuning(r: u8) -> LightingTuning {
    LightingTuning {
        effect: None,
        solid: Some(SolidColorPayload {
            r,
            g: 0,
            b: 0,
            brightness: 1.0,
            kelvin: None,
            painted: None,
        }),
        ambilight: None,
        ..LightingTuning::default()
    }
}

#[test]
fn no_solid_packet_is_sent_after_off_begins() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &[Usb]);
    let stop = Arc::new(AtomicBool::new(false));
    let late_answers = Arc::new(Mutex::new(Vec::new()));
    let off_returned = Arc::new(AtomicBool::new(false));

    let hammer = {
        let handle = rig.handle();
        let stop = Arc::clone(&stop);
        let late_answers = Arc::clone(&late_answers);
        let off_returned = Arc::clone(&off_returned);
        std::thread::spawn(move || {
            let mut step = 0u8;
            while !stop.load(Ordering::SeqCst) {
                step = step.wrapping_add(1);
                let after_off = off_returned.load(Ordering::SeqCst);
                let code = block_on(retune_lighting(handle.clone(), solid_tuning(step)))
                    .unwrap()
                    .status
                    .code;
                if after_off {
                    late_answers.lock().unwrap().push(code);
                }
            }
        })
    };
    wait_until("no retune reached the strip", || {
        rig.log.packets().len() >= 5
    });
    apply(&rig, user(Some(off()), None));
    off_returned.store(true, Ordering::SeqCst);
    wait_until("no retune came after the Off", || {
        late_answers.lock().unwrap().len() >= 5
    });
    stop.store(true, Ordering::SeqCst);
    hammer.join().unwrap();

    let late = packets_after(&rig, "mode:off:");
    // The strip gets the one black frame Off sends, and no colour after it.
    assert_eq!(
        late,
        vec![black_frame()],
        "{} packets after Off",
        late.len()
    );
    let answers = late_answers.lock().unwrap();
    assert!(
        answers.iter().all(|code| code == "RETUNE_NOT_RUNNING"),
        "{answers:?}"
    );
}

// ---------------------------------------------------------------------------
// Quit
// ---------------------------------------------------------------------------

#[test]
fn a_start_is_refused_under_the_runtime_lock_once_closing() {
    let rig = Rig::new(RigSetup::default());
    let handle = rig.handle();
    rig.state().mark_closing();

    let mut mode = solid(4);
    mode.targets = Some(vec!["usb".to_string()]);
    let refused = set_lighting_mode_blocking(&handle, mode).unwrap();

    assert_eq!(refused.status.code, "LIGHTING_MODE_SHUTTING_DOWN");
    assert_eq!(refused.mode.kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
    let stopped = stop_lighting_blocking(&handle).unwrap();
    assert_eq!(
        stopped.status.code, "LIGHTING_MODE_STOPPED",
        "Off still runs"
    );
}

#[test]
fn quit_completes_while_a_start_waits_on_hue_and_nothing_starts_after() {
    let rig = Rig::new(RigSetup::default());
    let gate = rig.hue.hold_starts();
    let start = spawn_apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));
    wait_until("the start reached Hue", || rig.hue.starts_entered() == 1);

    let began = Instant::now();
    run_cleanup(
        app_cleanup_steps(rig.app.handle()),
        &CleanupBudget {
            lighting: FAR_OFF,
            hue_deadline: FAR_OFF,
            hue_grace: FAR_OFF,
            lights_deadline: FAR_OFF,
        },
    );
    assert!(began.elapsed() < FAR_OFF, "a step waited for the start");

    gate.add_permits(1);
    let result = block_on(start).unwrap().unwrap();

    assert_eq!(result.status.code, "OUTPUTS_SHUTTING_DOWN");
    rig.wait_for_rest();
    assert!(!rig.worker_running());
    assert_eq!(ACTIVE_AMBILIGHT_WORKERS.load(Ordering::SeqCst), 0);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(rig.log.packets().is_empty());
}

// ---------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------

#[test]
fn a_boot_restore_without_a_strip_runs_on_hue_and_keeps_the_selection() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 0.6 } },
            "lastOutputTargets": ["usb", "hue"]
        }),
        ..RigSetup::default()
    });

    let result = apply(&rig, request(LightingOrigin::Boot, None, None));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.snapshot.selected_targets, vec![Usb, Hue]);
    assert!(rig.written_keys().is_empty());
}

#[test]
fn launch_lights_off_starts_off_and_a_later_reload_keeps_what_the_user_turned_on() {
    let rig = Rig::new(RigSetup {
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 }, "targets": ["usb"] },
            "lastOutputTargets": ["usb"],
            "launchLights": "off"
        }),
        ..RigSetup::default()
    });

    let launch = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(launch.snapshot.mode.kind, LightingModeKind::Off);
    assert!(
        rig.written_keys().is_empty(),
        "the saved mode is kept for the next choice"
    );

    apply(&rig, request(LightingOrigin::Tray, Some(solid(9)), None));
    let reload = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(reload.snapshot.mode.kind, LightingModeKind::Solid);
}

fn paused_runtime() -> tokio::runtime::Runtime {
    tokio::runtime::Builder::new_current_thread()
        .enable_time()
        .start_paused(true)
        .build()
        .unwrap()
}

// ---------------------------------------------------------------------------
// The launch's wait for a strip
// ---------------------------------------------------------------------------

fn restoring(targets: serde_json::Value) -> Rig {
    Rig::new(RigSetup {
        serial_connected: false,
        state: json!({
            "lightingMode": { "kind": "solid", "solid": { "r": 5, "g": 6, "b": 7, "brightness": 1 } },
            "lastOutputTargets": targets
        }),
        ..RigSetup::default()
    })
}

fn strip_connects(rig: &Rig) {
    rig.set_serial_connected(true);
    output_connected(&rig.handle(), &strip(), ConnectedBy::User);
}

/// Auto-reconnect is still settling the strip when the restore runs; the
/// restore used to end Off and stay there.
#[test]
fn a_restore_that_found_no_strip_resumes_on_it_once_it_connects() {
    let rig = restoring(json!(["usb"]));

    let restore = apply(&rig, request(LightingOrigin::Boot, None, None));
    assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);

    strip_connects(&rig);

    wait_until("the restore never resumed on the strip", || {
        rig.state().snapshot.read().mode.kind == LightingModeKind::Solid
    });
    assert_eq!(rig.state().snapshot.read().active_targets, vec![Usb]);
    assert!(rig.written_keys().is_empty(), "a resume saves nothing");
}

#[test]
fn a_join_queued_behind_off_does_nothing() {
    let rig = restoring(json!(["usb", "hue"]));
    apply(&rig, request(LightingOrigin::Boot, None, None));
    rig.state().outputs.lapse_boot_sink_wait();
    let state = rig.state();
    let turn = block_on(state.transitions.lock());
    strip_connects(&rig);
    rig.wait_in_the_queue(1);
    let off = spawn_apply(&rig, user(Some(off()), None));
    rig.wait_in_the_queue(2);
    rig.log.clear();

    drop(turn);
    block_on(off).unwrap().unwrap();

    rig.wait_for_rest();
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(mode_events(&rig), vec!["mode:off:"], "{:?}", events(&rig));
}

// ---------------------------------------------------------------------------
// A refused choice says why
// ---------------------------------------------------------------------------

#[test]
fn a_choice_with_the_strip_missing_runs_on_hue_and_drops_the_strip() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        state: strip_saved(),
        ..RigSetup::default()
    });

    let result = apply(&rig, user(Some(ambilight(1.0)), Some(&[Usb, Hue])));

    assert_eq!(result.status.code, "OUTPUTS_APPLIED_PARTIAL");
    assert_eq!(result.snapshot.active_targets, vec![Hue]);
    assert_eq!(result.outcome.dropped_targets, vec![Usb]);
    assert_eq!(result.snapshot.selected_targets, vec![Hue]);
    let saved = rig.saved("lightingMode").expect("the mode was saved");
    assert_eq!(saved.get("targets"), None);
    assert_eq!(
        rig.saved("lastOutputTargets"),
        Some(json!(["usb", "hue"])),
        "only the session drops it"
    );
}

// ---------------------------------------------------------------------------
// The launch's wait for the bridge — autostart before Wi-Fi is up
// ---------------------------------------------------------------------------

/// What the start gate answers when readiness could not reach the bridge.
const BRIDGE_SILENT: &str =
    "Missing prerequisites: readiness; readiness: HUE_STREAM_READINESS_FAILED";

fn restoring_on(targets: serde_json::Value, serial_connected: bool) -> Rig {
    Rig::new(RigSetup {
        serial_connected,
        state: json!({
            "lightingMode": { "kind": "ambilight", "ambilight": { "brightness": 1 } },
            "lastOutputTargets": targets
        }),
        ..RigSetup::default()
    })
}

fn hue_starts(rig: &Rig) -> usize {
    events(rig).iter().filter(|e| *e == "hue:start").count()
}

/// The start gate refused and the area wait's first probe found the bridge
/// silent. The wait used to read that as "not busy" and give up for good, so
/// a Hue-only setup stayed Off until the user chose again.
#[test]
fn a_hue_only_restore_resumes_once_the_bridge_answers() {
    let rig = restoring_on(json!(["hue"]), true);
    rig.hue
        .script_start_with_details("CONFIG_NOT_READY_GATE_BLOCKED", BRIDGE_SILENT);
    rig.hue.script_probes(&[HueAreaVerdict::Unreachable]);
    let handle = rig.handle();

    paused_runtime().block_on(async {
        let restore = apply_outputs_with(&handle, request(LightingOrigin::Boot, None, None))
            .await
            .unwrap();
        assert_eq!(restore.snapshot.mode.kind, LightingModeKind::Off);
        while rig.hue.probes_made() == 0 {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        // The park polls nothing: the wait ended at the silent probe.
        tokio::time::sleep(BOOT_HUE_RETRY_WINDOW * 2).await;
    });
    assert_eq!(rig.hue.probes_made(), 1);
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    note_hue_reachable(&handle, false);
    note_hue_reachable(&handle, true);

    wait_until("the restore never resumed on Hue", || {
        let snapshot = rig.state().snapshot.read();
        snapshot.mode.kind == LightingModeKind::Ambilight && snapshot.phase == LightingPhase::Idle
    });
    assert_eq!(rig.state().snapshot.read().active_targets, vec![Hue]);
    assert!(rig.written_keys().is_empty(), "a resume saves nothing");

    // Once per launch: the next reachable edge finds nothing parked.
    apply(&rig, user(Some(off()), None));
    assert!(!rig.state().outputs.launch_waits_for_the_bridge());
    note_hue_reachable(&handle, false);
    note_hue_reachable(&handle, true);
    rig.wait_for_rest();
    assert_eq!(hue_starts(&rig), 2, "{:?}", events(&rig));
}

#[test]
fn forgetting_the_bridge_takes_the_parked_resume_back() {
    use crate::commands::hue::credential_store::NoopStore;
    use crate::commands::hue::forget::forget_hue_bridge_with;

    let rig = restoring_on(json!(["hue"]), true);
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    apply(&rig, request(LightingOrigin::Boot, None, None));

    let status = block_on(forget_hue_bridge_with(
        &rig.handle(),
        "abc",
        &NoopStore::new(),
    ));
    assert!(status.code.starts_with("HUE_FORGET_"), "{status:?}");
    rig.log.clear();

    assert!(!rig.state().outputs.launch_waits_for_the_bridge());
    note_hue_reachable(&rig.handle(), true);

    rig.wait_for_rest();
    assert!(events(&rig).is_empty(), "{:?}", events(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

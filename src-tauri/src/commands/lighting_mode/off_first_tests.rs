//! An Off, a lock and a sleep win over whatever is still running, whoever ends up running them and
//! however long the bridge takes.

use std::time::{Duration, Instant};

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};

use super::outputs::{
    apply_outputs_with, drop_local_output, release_hue_with, ApplyOutputsRequest,
    ApplyOutputsResult, Gone, LightingOrigin,
};
use super::snapshot::OutputTarget::{self, Hue, Usb};
use super::test_support::{Rig, RigSetup};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::hue::light_restore::HueLightsAfterStop;
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::led_output::{
    encode_packet_for_output, ColorCorrectionConfig, EncoderPlan, FirmwareProfile, LedChipType,
};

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
        origin: LightingOrigin::User,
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

fn wait_until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !done() {
        assert!(Instant::now() < deadline, "timed out: {what}");
        std::thread::sleep(Duration::from_millis(2));
    }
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
    std::thread::sleep(Duration::from_millis(50));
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
    std::thread::sleep(Duration::from_millis(50));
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

//! A mode over a capture the test scripts, through the production path between the two.

use std::sync::Arc;
use std::time::Duration;

use tauri::Manager;

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::test_support::{Rig, RigSetup};
use super::LightingModeKind;
use crate::commands::ambilight_capture::{
    AmbilightCaptureError, CaptureTarget, CapturedFrame, LatestFrame,
};
use crate::commands::led_output::LED_FRAME_HEADER_BYTES;
use crate::commands::runtime_telemetry::{read_runtime_telemetry, RuntimeTelemetryState};

const GONE: &str = "AMBILIGHT_CAPTURE_MONITOR_NOT_FOUND";

fn picture(level: u8) -> CapturedFrame {
    CapturedFrame::new(2, 2, vec![[level; 3]; 4])
}

/// The slot the running worker reads.
fn slot(rig: &Rig) -> Arc<LatestFrame> {
    let state = rig.state();
    let owner = state.lock_owner_recovered();
    let worker = owner.worker.as_ref().expect("a worker runs");
    Arc::clone(worker.frame_signal.as_ref().expect("a pushed capture"))
}

fn first_byte_on_the_strip(rig: &Rig) -> Option<u8> {
    let (_, packet) = rig.log.packets().pop()?;
    packet.get(LED_FRAME_HEADER_BYTES).copied()
}

#[test]
fn the_capture_is_opened_for_the_display_the_mode_names() {
    let rig = Rig::new(RigSetup {
        state: serde_json::json!({ "selectedDisplayId": "DISPLAY2:1920:0" }),
        ..RigSetup::default()
    });
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let asked = rig.capture.asked();
    assert_eq!(asked.len(), 1);
    assert_eq!(
        asked[0].0,
        CaptureTarget::Saved(Some("DISPLAY2:1920:0".to_string()))
    );
    // 59 LEDs take less time on the wire than the 33 ms a strip is fed at.
    assert_eq!(asked[0].1, Duration::from_millis(33));
}

#[test]
fn an_effect_and_a_test_pattern_open_no_capture() {
    let rig = Rig::new(RigSetup::default());
    choose(&rig, LightingModeKind::Effect, &["usb"]);
    light_a_test(&rig);
    assert!(rig.worker_running());
    assert!(rig.capture.asked().is_empty(), "{:?}", rig.capture.asked());
}

#[test]
fn a_held_frame_reaches_the_strip_while_the_capture_still_reads_as_failed() {
    let rig = Rig::new(RigSetup::default());
    let screen = rig.push_frames(|| picture(200));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    wait_until("the picture did not reach the strip", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level > 100)
    });

    screen
        .newest_session()
        .fail(AmbilightCaptureError::InvalidFrame(GONE));
    assert!(slot(&rig).hold(picture(0)));

    wait_until("the held black did not reach the strip", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level < 20)
    });
    assert!(slot(&rig).failed() && rig.state().worker_dead());

    // Back: the first real frame ends both.
    screen.newest_session().publish(picture(200));
    assert!(slot(&rig).failed(), "that session is over");
    slot(&rig).begin_session().publish(picture(200));
    wait_until("the picture did not come back", || {
        first_byte_on_the_strip(&rig).is_some_and(|level| level > 100)
    });
    assert!(!rig.state().worker_dead());
}

/// The warm-up counts as the one capture there was.
#[test]
fn a_held_frame_is_not_counted_as_a_capture() {
    let rig = Rig::new(RigSetup::default());
    rig.push_frames(|| picture(200));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let slot = slot(&rig);
    let telemetry = rig
        .handle()
        .state::<RuntimeTelemetryState>()
        .shared_snapshot();
    let capture_fps = || read_runtime_telemetry(&telemetry).unwrap().capture_fps;
    // The first window has the warm-up and the first analysis in it.
    wait_until("the first window did not close", || capture_fps() > 0.0);

    slot.fail(AmbilightCaptureError::InvalidFrame(GONE));
    for _ in 0..2 {
        assert!(slot.hold(picture(100)));
    }
    wait_until("a window without a real frame counted one", || {
        slot.hold(picture(100));
        capture_fps() == 0.0
    });
}

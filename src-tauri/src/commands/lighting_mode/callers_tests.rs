//! What the callers moved onto the transaction rely on: the LED control popup,
//! the tray, the settings refresh that replaced the per-panel re-dispatches,
//! and the coded refusals for a request or a config nothing should run.

use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::async_runtime::block_on;

use super::outputs::{apply_outputs_with, ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin};
use super::snapshot::OutputTarget::{self};
use super::test_support::{PushSource, Rig, RigSetup};
use super::{AmbilightPayload, LightingModeConfig, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::{AmbilightCaptureError, CapturedFrame, LatestFrame};
fn kind_only(kind: LightingModeKind) -> LightingModeConfig {
    LightingModeConfig {
        kind,
        ..LightingModeConfig::default()
    }
}

fn request(
    origin: LightingOrigin,
    mode: Option<LightingModeConfig>,
    targets: Option<&[&str]>,
) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode,
        targets: targets.map(|names| names.iter().map(|n| n.to_string()).collect()),
        lights: None,
        origin,
        scene: None,
    }
}

fn apply(rig: &Rig, request: ApplyOutputsRequest) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), request)).expect("apply_outputs resolves")
}

fn running(rig: &Rig, mode: LightingModeConfig, targets: &[&str]) {
    let started = apply(
        rig,
        request(LightingOrigin::User, Some(mode), Some(targets)),
    );
    assert_eq!(started.status.code, "OUTPUTS_APPLIED", "setup: {started:?}");
    rig.log.clear();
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

fn has(rig: &Rig, event: &str) -> bool {
    rig.log.events().iter().any(|e| e == event)
}

// ---------------------------------------------------------------------------
// The LED control popup — each of these was a bug while it called the mode
// commands directly
// ---------------------------------------------------------------------------

#[test]
fn popup_off_stops_the_hue_stream_as_well_as_the_strip() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &["usb", "hue"]);

    let result = apply(
        &rig,
        request(
            LightingOrigin::Popup,
            Some(kind_only(LightingModeKind::Off)),
            None,
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_APPLIED");
    assert!(has(&rig, "hue:stop:mode_control"), "{:?}", rig.log.events());
    assert!(!rig.hue.streaming());
    assert!(result.snapshot.active_targets.is_empty());
}

#[test]
fn a_popup_choice_is_saved_for_the_next_launch() {
    let rig = Rig::new(RigSetup::default());

    apply(&rig, request(LightingOrigin::Popup, Some(solid(42)), None));

    let saved = rig
        .saved("lightingMode")
        .expect("the popup's choice is saved");
    assert_eq!(saved["kind"], json!("solid"));
    assert_eq!(saved["solid"]["r"], json!(42));
}

// ---------------------------------------------------------------------------
// Coded refusals
// ---------------------------------------------------------------------------

#[test]
fn an_unknown_target_is_a_coded_refusal_and_nothing_is_recorded() {
    let rig = Rig::new(RigSetup::default());
    running(&rig, solid(1), &["usb"]);
    let written_before = rig.written_keys().len();

    let result = apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Ambilight)),
            Some(&["usb", "hdmi"]),
        ),
    );

    assert_eq!(result.status.code, "OUTPUTS_INVALID_REQUEST");
    assert!(
        result
            .status
            .details
            .as_deref()
            .unwrap_or_default()
            .contains("hdmi"),
        "{:?}",
        result.status
    );
    assert!(rig.log.events().is_empty(), "{:?}", rig.log.events());
    assert_eq!(rig.written_keys().len(), written_before);
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    // The intent was not touched either: the next plain choice still runs on USB.
    let next = apply(
        &rig,
        request(
            LightingOrigin::User,
            Some(kind_only(LightingModeKind::Ambilight)),
            None,
        ),
    );
    assert_eq!(next.snapshot.active_targets, vec![OutputTarget::Usb]);
}

// -----------------------------------------------------------------------
// A dead capture or worker, and the choice that starts it again
// -----------------------------------------------------------------------

/// Ambilight running on a pushed capture, with the slot of every capture opened since.
fn running_on_pushed_capture() -> (Rig, Arc<Mutex<Vec<Arc<LatestFrame>>>>) {
    running_on_pushed_capture_to(&["usb"])
}

fn running_on_pushed_capture_to(targets: &[&str]) -> (Rig, Arc<Mutex<Vec<Arc<LatestFrame>>>>) {
    let rig = Rig::new(RigSetup::default());
    let opened = pushes_its_captures(&rig);
    running(&rig, ambilight(), targets);
    assert_eq!(opened.lock().unwrap().len(), 1);
    (rig, opened)
}

/// Every capture opened from here on, for `fail_last`.
pub(super) fn pushes_its_captures(rig: &Rig) -> Arc<Mutex<Vec<Arc<LatestFrame>>>> {
    let opened: Arc<Mutex<Vec<Arc<LatestFrame>>>> = Arc::default();
    let slots = Arc::clone(&opened);
    rig.capture_from(move || {
        let source = PushSource::holding(CapturedFrame::new(2, 2, vec![[10, 20, 30]; 4]));
        slots.lock().unwrap().push(Arc::clone(&source.slot));
        Box::new(source)
    });
    opened
}

fn again(origin: LightingOrigin) -> ApplyOutputsRequest {
    request(origin, Some(kind_only(LightingModeKind::Ambilight)), None)
}

pub(super) fn fail_last(opened: &Mutex<Vec<Arc<LatestFrame>>>) {
    let opened = opened.lock().unwrap();
    opened
        .last()
        .unwrap()
        .fail(AmbilightCaptureError::FrameUnavailable);
}

#[test]
fn choosing_the_running_mode_again_restarts_a_capture_that_died() {
    let (rig, opened) = running_on_pushed_capture();
    apply(&rig, again(LightingOrigin::Popup));
    assert_eq!(
        opened.lock().unwrap().len(),
        1,
        "a live capture was reopened"
    );

    for (restarts, origin) in [(1, LightingOrigin::User), (2, LightingOrigin::Popup)] {
        fail_last(&opened);
        let chosen = apply(&rig, again(origin));
        assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
        assert_eq!(opened.lock().unwrap().len(), 1 + restarts);
        assert!(!rig.state().worker_dead());
    }
}

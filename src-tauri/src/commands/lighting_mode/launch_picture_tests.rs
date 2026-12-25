//! The preview and its pictures work from the tray before the page is there. What the launch keeps,
//! carries or waits for comes up all the same, and the picture leaves nothing on the lights.

use std::time::Duration;

use serde_json::json;
use tauri::async_runtime::{block_on, spawn};
use tauri::Manager;

use super::gone_output_tests::wait_until;
use super::outputs::apply_outputs_with;
use super::picture_press_tests::{
    given_back, play, start, strip_is_dark, wait_in_the_queue, with_preview,
};
use super::scene_level_tests::{
    at_login, boot, colour, levels, night_from_the_tray, saved_ambilight, snapshot, NIGHT, YOURS,
};
use super::snapshot::{LightingPhase, OutputTarget};
use super::test_support::{Rig, Watchdog};
use super::tray_launch_tests::{
    before_the_strip, bridge_answers, saved_kind, send, strip_connects, the_scene_comes_up, LATE,
};
use super::LightingModeKind;
use crate::commands::preview::scene::stop_preview_scene;
use crate::commands::preview::{PreviewSessionState, SceneKind};

fn stop(rig: &Rig) {
    block_on(stop_preview_scene(rig.handle())).unwrap();
}

fn the_picture_is_gone(rig: &Rig) {
    wait_until("the picture is still there", || given_back(rig));
    let session = rig.app.state::<PreviewSessionState>();
    assert!(session.is_on(), "the preview itself stays");
}

/// Kept for the launch, since the strip was late; then a picture on the strip, once it is there.
#[test]
fn a_kept_scene_outlives_a_picture_that_ends_before_the_page_asks() {
    let rig = with_preview(before_the_strip(saved_ambilight(), &["usb"]));
    send(&rig, night_from_the_tray());
    strip_connects(&rig);

    play(&rig, SceneKind::Spiral);
    stop(&rig);
    the_picture_is_gone(&rig);
    assert!(strip_is_dark(&rig), "nothing was lit before it");

    send(&rig, boot());
    the_scene_comes_up(&rig, &[OutputTarget::Usb]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

#[test]
fn a_kept_scene_comes_up_over_a_picture_that_still_plays() {
    let rig = with_preview(before_the_strip(saved_ambilight(), &["usb"]));
    send(&rig, night_from_the_tray());
    strip_connects(&rig);
    play(&rig, SceneKind::Spiral);

    send(&rig, boot());

    the_picture_is_gone(&rig);
    the_scene_comes_up(&rig, &[OutputTarget::Usb]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

/// The scene's Hue start holds the turn. The picture stands behind it, and the page behind both.
#[test]
fn a_carried_scene_is_not_lost_to_a_picture_pressed_while_it_starts() {
    let _watchdog = Watchdog::arm(
        "a_carried_scene_is_not_lost_to_a_picture_pressed_while_it_starts",
        Duration::from_secs(20),
    );
    let rig = with_preview(at_login(saved_ambilight(), &["usb", "hue"]));
    let gate = rig.hue.hold_starts();
    let handle = rig.handle();
    let chosen = spawn(async move { apply_outputs_with(&handle, night_from_the_tray()).await });
    wait_until("the scene never asked Hue", || {
        rig.hue.starts_entered() == 1
    });
    let picture = spawn(start(&rig, SceneKind::Spiral));
    wait_in_the_queue(&rig, 1);
    let before = snapshot(&rig).revision;
    let handle = rig.handle();
    let launch = spawn(async move { apply_outputs_with(&handle, boot()).await });
    wait_until("the launch never arrived", || {
        snapshot(&rig).revision > before
    });
    gate.add_permits(8);
    block_on(chosen).unwrap().unwrap();
    block_on(picture).unwrap().unwrap();
    block_on(launch).unwrap().unwrap();

    the_picture_is_gone(&rig);
    the_scene_comes_up(&rig, &[OutputTarget::Usb, OutputTarget::Hue]);
    assert_eq!(saved_kind(&rig), json!("solid"));
}

/// Only what the user lights shows a picture, before this session has read its outputs too.
#[test]
fn a_picture_before_the_page_lights_the_saved_outputs_alone() {
    let rig = with_preview(at_login(saved_ambilight(), &["hue"]));

    play(&rig, SceneKind::Spiral);

    assert_eq!(rig.running().targets, Some(vec!["hue".to_string()]));
    stop(&rig);
    the_picture_is_gone(&rig);
    wait_until("Hue was not handed back", || !rig.hue.streaming());
    assert!(rig.log.packets().is_empty(), "the strip is off to the user");
}

/// "Lights on launch: off" is no light, and the picture's is none of the launch's.
#[test]
fn a_launch_that_stays_off_ends_a_picture_in_the_dark() {
    let mut saved = saved_ambilight();
    saved["launchLights"] = json!("off");
    let rig = with_preview(at_login(saved, &["usb"]));
    play(&rig, SceneKind::Spiral);

    send(&rig, boot());

    the_picture_is_gone(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!rig.worker_running());
    assert!(strip_is_dark(&rig));
    assert_eq!(saved_kind(&rig), json!("ambilight"));
}

/// The picture's stream dropped, and the launch finds the bridge silent. The picture that lights on is
/// no mode: the launch still waits, and its light comes up over it, a scene at the level it had.
#[test]
fn a_launch_refused_over_a_picture_still_waits_for_the_bridge() {
    let _watchdog = Watchdog::arm(
        "a_launch_refused_over_a_picture_still_waits_for_the_bridge",
        Duration::from_secs(20),
    );
    let night = json!({ "lightingMode": {
        "kind": "solid",
        "solid": colour(YOURS),
        "sceneLevel": { "level": NIGHT, "kind": "solid", "look": colour(YOURS) },
    } });
    for (saved, kind, comes_up_at) in [
        (
            saved_ambilight(),
            LightingModeKind::Ambilight,
            (Some(YOURS), None, YOURS),
        ),
        (
            night,
            LightingModeKind::Solid,
            (Some(NIGHT), Some(NIGHT), YOURS),
        ),
    ] {
        let rig = with_preview(at_login(saved, &["hue"]));
        play(&rig, SceneKind::Spiral);
        rig.hue.stream_ends();
        rig.hue.script_starts(&[LATE]);

        send(&rig, boot());
        assert!(rig.state().outputs.waits_for_the_bridge());
        assert_eq!(snapshot(&rig).mode.kind, LightingModeKind::Off);

        bridge_answers(&rig);
        wait_until("the light of last time never came up", || {
            let snapshot = snapshot(&rig);
            snapshot.active_targets == [OutputTarget::Hue] && snapshot.phase == LightingPhase::Idle
        });
        the_picture_is_gone(&rig);
        assert_eq!(rig.running().kind, kind);
        assert_eq!(levels(&rig), comes_up_at);
    }
}

/// The same for a scene from the tray, which its wait also saves.
#[test]
fn a_kept_scene_refused_over_a_picture_keeps_its_level() {
    let _watchdog = Watchdog::arm(
        "a_kept_scene_refused_over_a_picture_keeps_its_level",
        Duration::from_secs(20),
    );
    let rig = with_preview(at_login(saved_ambilight(), &["hue"]));
    rig.hue.script_starts(&[LATE]);
    send(&rig, night_from_the_tray());
    play(&rig, SceneKind::Spiral);
    rig.hue.stream_ends();
    rig.hue.script_starts(&[LATE]);

    send(&rig, boot());

    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["sceneLevel"]["level"], json!(NIGHT), "{saved}");
    bridge_answers(&rig);
    the_scene_comes_up(&rig, &[OutputTarget::Hue]);
}

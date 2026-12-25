//! What is changed under an app's light without picking one: the steps of an edit as the window sends them,
//! and a dim while a picture has the lights. All of it is that run's, and no app's light ends for it.

use std::time::Duration;

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::app_light_life_tests::{
    ambilight, apps, choose, closes, kind_only, request, retune, save, solid, starts, strip_goes,
    with_the_rule, YOURS,
};
use super::callers_tests::{
    breaks_after_the_first_frame, fail_last, has_a_still_screen, pushes_its_captures,
};
use super::gone_output_tests::wait_until;
use super::outputs::{dim_from_tray, tray_looks, LightingOrigin};
use super::picture_press_tests::{play, previewing, wait_for_rest};
use super::test_support::Rig;
use super::tuning::ScenePlay;
use super::{LightingModeConfig, LightingModeKind, TEST_PORT};
use crate::app_light::saved::AppLight;
use crate::commands::ambilight_capture::{AmbilightCaptureError, CapturedFrame};
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::preview::SceneKind;

fn scene(id: &str) -> AppLight {
    AppLight::Scene(id.to_string())
}

fn rig() -> Rig {
    let rig = previewing();
    with_the_rule(&rig);
    rig
}

/// The user's own light, or none, for an app's to run over.
fn over(off: bool) -> Rig {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["usb"]));
    if off {
        choose(&rig, kind_only(LightingModeKind::Off), None);
    }
    rig
}

fn step(level: impl Into<Option<f32>>) -> Option<ScenePlay> {
    Some(ScenePlay {
        level: level.into(),
        adjusts: true,
    })
}

/// A step that changes the mode, or any while a picture has the lights: the window sends no retune then.
fn apply(rig: &Rig, mode: LightingModeConfig, scene: Option<ScenePlay>) -> String {
    let request = request(Some(mode), None, LightingOrigin::User, scene);
    let answer = block_on(super::outputs::apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(
        answer.snapshot.mode.kind,
        rig.state().snapshot.read().mode.kind,
        "the answer shows what does not run"
    );
    answer.status.code
}

fn ambilight_at(saturation: f32, response: LightingSmoothingPreset) -> LightingModeConfig {
    let mut mode = ambilight(saturation);
    mode.ambilight.as_mut().unwrap().lighting_smoothing_preset = Some(response);
    mode
}

fn told_of_choices(rig: &Rig) -> usize {
    let heard = apps(rig).heard_for_tests();
    heard.iter().filter(|said| *said == "HandChoice").count()
}

fn on_disk(rig: &Rig) -> [Option<Value>; 2] {
    ["lightingMode", "lightingIntensityPreset"].map(|key| rig.saved(key))
}

/// What `under` does to the light of `light` goes with it, and nobody is told of a choice.
fn is_the_runs_alone(light: &AppLight, under: impl Fn(&Rig)) {
    for off in [false, true] {
        let rig = over(off);
        starts(&rig, light).unwrap();
        let (choices, saved) = (told_of_choices(&rig), on_disk(&rig));

        under(&rig);
        // A drag is saved a moment after it.
        std::thread::sleep(Duration::from_millis(500));

        assert!(rig.state().outputs.holds_app_light(), "over off: {off}");
        assert!(rig.state().snapshot.read().for_app);
        assert_eq!(told_of_choices(&rig), choices, "over off: {off}");
        assert_eq!(on_disk(&rig), saved, "over off: {off}");

        closes(&rig);
        let running = rig.running();
        if off {
            assert_eq!(running.kind, LightingModeKind::Off);
        } else {
            let own = running.solid.unwrap();
            assert_eq!((own.r, own.brightness), (40, YOURS));
        }
        assert_eq!(rig.state().snapshot.read().brightness, YOURS);
        assert_eq!(on_disk(&rig), saved);
    }
}

/// The slider of the page with an edit open, as the window sends it.
#[test]
fn a_step_of_an_edit_changes_the_apps_light_and_goes_with_it() {
    is_the_runs_alone(&scene("film"), |rig| {
        let intense = ambilight_at(1.7, LightingSmoothingPreset::Intense);
        retune(rig, intense, step(0.4));

        let shown = rig.state().snapshot.read();
        assert_eq!(shown.mode.level, Some(0.4));
        assert_eq!(shown.mode.ambilight.unwrap().saturation, Some(1.7));
        assert_eq!(rig.state().tuning.accepting_brightness(), Some(0.4));
    });
}

/// Of an app with a plain mode too, whose response is the saved one until then.
#[test]
fn the_response_of_an_edit_stays_with_the_run_when_the_light_is_applied_again() {
    let light = AppLight::Kind(LightingModeKind::Ambilight);
    is_the_runs_alone(&light, |rig| {
        let intense = ambilight_at(1.0, LightingSmoothingPreset::Intense);
        retune(rig, intense, step(None));
        block_on(super::outputs::refresh_running_with(&rig.handle())).unwrap();

        let running = rig.running().ambilight.unwrap();
        assert_eq!(
            running.lighting_smoothing_preset,
            Some(LightingSmoothingPreset::Intense)
        );
    });
}

/// Another mode's tile, another scene opened to be edited, and Cancel, which puts the first look back.
#[test]
fn a_step_that_changes_the_mode_runs_in_the_apps_light_and_can_be_taken_back() {
    is_the_runs_alone(&scene("campfire"), |rig| {
        let before = rig.state().snapshot.read().mode;
        let other = ambilight_at(1.7, LightingSmoothingPreset::Intense);
        assert_eq!(apply(rig, other, step(0.5)), "OUTPUTS_APPLIED");
        let running = rig.running().ambilight.unwrap();
        assert_eq!((running.brightness, running.saturation), (0.5, Some(1.7)));
        assert_eq!(
            running.lighting_smoothing_preset,
            Some(LightingSmoothingPreset::Intense)
        );
        // The response is set on the page as well, and is a setting in the user's own light alone.
        save(rig, json!({ "lightingIntensityPreset": "subtle" }));

        let level = before.level;
        assert_eq!(apply(rig, before, step(level)), "OUTPUTS_APPLIED");
        let running = rig.running().solid.unwrap();
        assert_eq!((running.r, running.brightness), (250, 0.6));
    });
}

/// The mode's own tile is how one whose capture died is started again, in an edit too.
#[test]
fn the_running_mode_pressed_again_in_an_edit_keeps_its_level() {
    let mode = || kind_only(LightingModeKind::Ambilight);
    is_the_runs_alone(&scene("film"), |rig| {
        retune(rig, ambilight(1.4), step(0.4));
        assert_eq!(apply(rig, mode(), step(None)), "OUTPUTS_APPLIED");
        assert_eq!(rig.state().snapshot.read().mode.level, Some(0.4));
    });

    let rig = over(false);
    apply(&rig, ambilight(1.4), step(0.4));
    assert_eq!(apply(&rig, mode(), step(None)), "OUTPUTS_APPLIED");
    assert_eq!(rig.state().snapshot.read().mode.level, Some(0.4));
}

/// Set to a colour and back to Ambilight, whose capture opens anew: as `kill` has it by now.
fn ambilight_opened_anew(rig: &Rig) {
    assert_eq!(apply(rig, solid(9, 0.5), step(0.5)), "OUTPUTS_APPLIED");
    assert_eq!(apply(rig, ambilight(1.4), step(0.4)), "OUTPUTS_APPLIED");
}

/// The window's Restart is the same request, with no edit open.
#[test]
fn a_dead_light_of_an_app_named_again_is_started_again() {
    let names_it_again = |rig: &Rig| {
        assert!(rig.state().worker_dead());
        let again = kind_only(LightingModeKind::Ambilight);
        assert_eq!(apply(rig, again, step(None)), "OUTPUTS_APPLIED");
        assert!(!rig.state().worker_dead(), "nothing was started");
        assert_eq!(rig.state().snapshot.read().mode.level, Some(0.4));
    };
    is_the_runs_alone(&scene("film"), |rig| {
        let opened = pushes_its_captures(rig);
        ambilight_opened_anew(rig);
        fail_last(&opened);
        names_it_again(rig);
        assert_eq!(opened.lock().unwrap().len(), 2);
    });
    is_the_runs_alone(&scene("film"), |rig| {
        breaks_after_the_first_frame(rig);
        ambilight_opened_anew(rig);
        wait_until("the worker did not stop", || rig.state().worker_dead());
        has_a_still_screen(rig);
        names_it_again(rig);
    });
}

/// Try again on the strip in Devices.
#[test]
fn a_try_on_a_light_whose_worker_panicked_under_an_app_is_that_runs() {
    is_the_runs_alone(&scene("film"), |rig| {
        breaks_after_the_first_frame(rig);
        ambilight_opened_anew(rig);
        rig.app.manage(crate::lights::LightsState::default());
        rig.seed(json!({ "lastSuccessfulPort": TEST_PORT }));
        wait_until("the row says it", || {
            let list = json!(crate::lights::list::snapshot(&rig.handle()));
            list["lights"][0]["detail"] == "LIGHTING_WORKER_STOPPED"
        });
        has_a_still_screen(rig);

        let answer = block_on(crate::lights::retry_light(rig.handle(), "strip-1".into()));

        assert_eq!(answer.status.code, "LIGHT_RETRYING");
        wait_until("it is lit again", || !rig.state().worker_dead());
        wait_for_rest(rig);
        assert_eq!(rig.state().snapshot.read().mode.level, Some(0.4));
    });
}

/// The screen still cannot be seen: the light waits for it as before, and the app is not left alone for it.
#[test]
fn a_restart_that_finds_no_screen_yet_leaves_the_apps_light_on() {
    is_the_runs_alone(&scene("film"), |rig| {
        let screen = rig.push_frames(|| CapturedFrame::new(2, 2, vec![[200; 3]; 4]));
        ambilight_opened_anew(rig);
        let stopped = AmbilightCaptureError::InvalidFrame("AMBILIGHT_CAPTURE_STOPPED_BY_USER");
        screen.newest_session().fail(stopped);
        let again = || {
            let mode = kind_only(LightingModeKind::Ambilight);
            assert_eq!(apply(rig, mode, step(None)), "OUTPUTS_APPLIED");
            assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
        };
        screen.refuse(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
        again();
        assert!(rig.state().worker_dead());

        screen.refuse(None);
        again();
        wait_until("it never saw the screen again", || {
            !rig.state().worker_dead()
        });
    });
}

/// The way back asks the bridge once more, and a window that takes the light for another one meanwhile
/// closes the edit.
#[test]
fn a_refused_step_never_shows_the_apps_light_as_another() {
    let rig = rig();
    choose(&rig, solid(40, YOURS), Some(&["hue"]));
    starts(&rig, &scene("campfire")).unwrap();
    rig.hue.stream_ends();
    rig.hue
        .rescript_starts(&[("AUTH_INVALID_CREDENTIALS", None); 4]);
    let before = rig.published().len();

    assert_eq!(apply(&rig, ambilight(1.0), step(0.5)), "OUTPUTS_REFUSED");

    let shown = rig.published().split_off(before);
    let mut lit = shown.iter().filter(|shown| shown["mode"]["kind"] != "off");
    assert!(lit.clone().count() > 0);
    assert!(
        lit.all(|shown| shown["forApp"] == json!(true)),
        "{shown:#?}"
    );
    assert_eq!(rig.running().solid.unwrap().r, 250);
}

/// The app holds the lights off, and a scene is opened to be edited over that.
#[test]
fn an_edit_over_lights_an_app_holds_off_can_be_taken_back() {
    is_the_runs_alone(&AppLight::Kind(LightingModeKind::Off), |rig| {
        assert_eq!(apply(rig, solid(9, 0.5), step(0.5)), "OUTPUTS_APPLIED");
        assert_eq!(rig.running().solid.unwrap().r, 9);
        assert!(rig.state().snapshot.read().for_app);

        let off = kind_only(LightingModeKind::Off);
        assert_eq!(apply(rig, off, step(None)), "OUTPUTS_APPLIED");
        assert_eq!(rig.running().kind, LightingModeKind::Off);
    });
}

#[test]
fn a_mode_pressed_in_an_edit_has_the_users_own_look() {
    is_the_runs_alone(&scene("film"), |rig| {
        let mode = kind_only(LightingModeKind::Solid);
        assert_eq!(apply(rig, mode, step(None)), "OUTPUTS_APPLIED");
        assert_eq!(rig.running().solid.unwrap().r, 40);
    });
}

#[test]
fn a_step_that_cannot_start_leaves_the_apps_light_on() {
    is_the_runs_alone(&scene("campfire"), |rig| {
        rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));
        assert_eq!(
            apply(rig, ambilight(1.0), step(0.5)),
            "OUTPUTS_START_FAILED"
        );
        rig.fail_capture(None);
        let running = rig.running().solid.unwrap();
        assert_eq!((running.r, running.brightness), (250, 0.6));
    });
}

/// The edited scene is saved: the light is that scene now, and is still the app's.
#[test]
fn an_edit_of_the_scene_an_app_plays_can_be_saved() {
    is_the_runs_alone(&scene("film"), |rig| {
        retune(
            rig,
            ambilight_at(1.1, LightingSmoothingPreset::Subtle),
            step(None),
        );
        let opened = rig.capture.asked().len();
        save(
            rig,
            json!({ "trayMenu": super::app_light_life_tests::scenes(1.1) }),
        );
        wait_for_rest(rig);
        wait_until("the light never followed", || {
            rig.running()
                .ambilight
                .is_some_and(|look| look.saturation == Some(1.1))
        });
        assert_eq!(rig.capture.asked().len(), opened);
    });
}

/// An app that waits in the background is quiet for a light that was picked, not for a slider.
#[test]
fn without_an_apps_light_a_step_is_saved_and_is_no_choice() {
    let rig = over(false);
    let choices = told_of_choices(&rig);

    retune(&rig, solid(70, 0.5), step(0.5));
    assert_eq!(apply(&rig, ambilight(1.2), step(0.6)), "OUTPUTS_APPLIED");

    assert_eq!(told_of_choices(&rig), choices);
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["kind"], json!("ambilight"));
    assert_eq!(saved["sceneLevel"]["level"], json!(0.6_f32));
    retune(&rig, ambilight(0.9), Some(ScenePlay::at(None)));
    assert_eq!(told_of_choices(&rig), choices + 1, "a scene that is picked");
}

/// A picture takes no retune, so a dim ends it, and is a dim all the same.
#[test]
fn a_dim_while_a_picture_plays_over_an_apps_light_is_that_runs() {
    let lights = [
        scene("campfire"),
        scene("film"),
        AppLight::Kind(LightingModeKind::Solid),
    ];
    for light in &lights {
        for by_the_tray in [true, false] {
            is_the_runs_alone(light, |rig| {
                play(rig, SceneKind::Spiral);
                let mut look = rig.state().snapshot.read().mode;
                let level = look.level;
                if by_the_tray {
                    block_on(dim_from_tray(&rig.handle(), 0.9)).unwrap();
                } else {
                    look.stamp_brightness(0.9);
                    apply(rig, look.clone(), None);
                }

                assert!(!rig.state().scene_active(), "the picture goes on");
                let shown = rig.state().snapshot.read().mode;
                assert_eq!(shown.kind, look.kind);
                assert_eq!(shown.chosen_brightness(), Some(0.9), "{light:?}");
                assert_eq!(shown.level, level.map(|_| 0.9));
            });
        }
    }
}

/// The lights are off then, and turning them on again brings the user's own brightness.
#[test]
fn a_light_that_goes_with_its_strip_leaves_the_users_brightness_shown() {
    for off in [false, true] {
        let rig = over(off);
        starts(&rig, &scene("film")).unwrap();
        retune(&rig, ambilight(1.0), None);
        assert_eq!(rig.state().snapshot.read().brightness, 0.8);

        strip_goes(&rig);
        wait_until("the light never ended", || {
            !rig.state().outputs.holds_app_light()
        });

        // Told after it is written, so the snapshot itself can be ahead of the windows.
        wait_until("the windows show the run's brightness", || {
            let told = rig.published().last().unwrap()["brightness"].as_f64();
            told.map(|told| told as f32) == Some(YOURS)
        });
        assert_eq!(rig.state().snapshot.read().brightness, YOURS);
        assert_eq!(tray_looks(&rig.handle()).brightness, Some(YOURS));
    }
}

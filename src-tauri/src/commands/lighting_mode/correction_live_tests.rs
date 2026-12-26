//! A colour correction that changes while the lights are on: it reaches every light, restarts
//! nothing, and comes from the retune until a save takes it over.

use std::sync::{Arc, Mutex};

use serde_json::json;
use tauri::async_runtime::{block_on, spawn};
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Listener, Manager};

use super::gone_output_tests::{choose, light_a_test, wait_until};
use super::live::{AmbilightLiveSettings, ColorCorrectionLive};
use super::outputs::restart_hue_with;
use super::test_support::{calibration, Rig, RigSetup, PORT};
use super::tuning::{retune_lighting, Accepting, LightingTuning, RetuneOutcome, TuningCell};
use super::{AmbilightPayload, LightingModeKind, SolidColorPayload};
use crate::commands::ambilight_capture::scripted::ScriptedCapture;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_output::{scale_brightness, ColorCorrectionConfig, EncoderPlan};
use crate::commands::light_frames::twin_colour_linear;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::preview::feed::refresh;
use crate::commands::preview::PreviewSessionState;
use crate::commands::shell_state::{patch_as_window, ShellStatePatchRequest, ShellStateStore};
use crate::events::SHELL_STATE_CHANGED_EVENT;

/// The one colour on the screen, and of the Solid mode.
const SHOWN: [u8; 3] = [200, 120, 40];

/// What a v1 frame has before its pixels; one XOR byte follows them.
const HEADER: usize = 5;

/// The first strip's LEDs, and those of the one beside it.
const LEDS: [usize; 2] = [59, 49];

fn warm() -> ColorCorrectionConfig {
    ColorCorrectionConfig {
        gamma_r: 1.6,
        kelvin: 3200,
        saturation: 1.3,
        ..ColorCorrectionConfig::default()
    }
}

fn cold() -> ColorCorrectionConfig {
    ColorCorrectionConfig {
        gamma_b: 1.8,
        kelvin: 8000,
        ..ColorCorrectionConfig::default()
    }
}

fn corrected(correction: &ColorCorrectionConfig) -> [u8; 3] {
    EncoderPlan::new(correction).correct(SHOWN)
}

fn correction_alone(correction: ColorCorrectionConfig) -> LightingTuning {
    LightingTuning {
        color_correction: Some(correction),
        ..LightingTuning::default()
    }
}

fn solid_payload(brightness: f32) -> SolidColorPayload {
    let [r, g, b] = SHOWN;
    SolidColorPayload {
        r,
        g,
        b,
        brightness,
        kelvin: None,
        painted: None,
    }
}

fn retune(rig: &Rig, tuning: LightingTuning) -> String {
    block_on(retune_lighting(rig.handle(), tuning))
        .expect("retune resolves")
        .status
        .code
}

/// The page's save, which the mode follows once it settles.
fn save(rig: &Rig, correction: &ColorCorrectionConfig) {
    let mut set = serde_json::Map::new();
    set.insert("colorCorrection".into(), json!(correction));
    let patch = ShellStatePatchRequest {
        set,
        remove: Vec::new(),
        writer_id: Some("main".into()),
    };
    let store = rig.app.state::<ShellStateStore>();
    patch_as_window(&rig.handle(), &store, patch).expect("the save lands");
}

/// A still screen of one colour, over one strip or two.
fn rig_with(strips: usize, state: serde_json::Value) -> (Rig, Arc<ScriptedCapture>) {
    let saved = |id: &str, port: &str, leds: usize| {
        let mut layout = calibration();
        layout["counts"]["top"] = json!(leds - 29);
        layout["totalLeds"] = json!(leds);
        json!({
            "id": id, "enabled": true,
            "transport": { "kind": "serial", "portName": port },
            "hardware": {}, "layout": layout
        })
    };
    let all = [
        saved("strip-1", PORT, LEDS[0]),
        saved("strip-2", "COM-B", LEDS[1]),
    ];
    let mut state = state;
    state["ledStrips"] = json!(all[..strips]);
    let rig = Rig::new(RigSetup {
        state,
        ..RigSetup::default()
    });
    if strips == 2 {
        rig.app
            .state::<LocalOutputRegistry>()
            .set_serial_for_tests("COM-B", true, 0);
    }
    let screen = rig.push_frames(|| CapturedFrame::new(2, 2, vec![SHOWN; 4]));
    (rig, screen)
}

/// The LEDs of each frame sent to the strip of `leds` LEDs.
fn sent_to(rig: &Rig, leds: usize) -> Vec<Vec<[u8; 3]>> {
    rig.log
        .packets()
        .into_iter()
        .map(|(_, packet)| packet)
        .filter(|packet| packet.len() == HEADER + 3 * leds + 1)
        .map(|packet| {
            let pixels = &packet[HEADER..packet.len() - 1];
            pixels.as_chunks::<3>().0.to_vec()
        })
        .collect()
}

/// Whether a frame of the still screen went out in `correction`: neighbours share what a byte cannot
/// say, so each LED is within a step of the light they mix.
fn shows(frame: &[[u8; 3]], correction: &ColorCorrectionConfig) -> bool {
    let light = EncoderPlan::new(correction).correct_precise(SHOWN.map(f32::from));
    let close = |byte: u8, light: f32| (f32::from(byte) - light * 255.0).abs() < 1.05;
    frame.iter().all(|pixel| {
        pixel
            .iter()
            .zip(light)
            .all(|(&byte, light)| close(byte, light))
    })
}

fn wait_for(rig: &Rig, strips: usize, correction: &ColorCorrectionConfig) {
    for leds in &LEDS[..strips] {
        wait_until("a strip was not sent the correction", || {
            sent_to(rig, *leds)
                .last()
                .is_some_and(|frame| shows(frame, correction))
        });
    }
}

fn wait_for_hue(rig: &Rig, correction: &ColorCorrectionConfig) {
    let [r, g, b] = EncoderPlan::new(correction)
        .correct_precise(SHOWN.map(f32::from))
        .map(|level| (level * 255.0).round() as u8);
    wait_until("Hue was not sent the correction", || {
        rig.hue
            .newest_target()
            .is_some_and(|target| target.rgb8() == [(r, g, b)])
    });
}

fn mode_applies(rig: &Rig) -> usize {
    let events = rig.log.events();
    events.iter().filter(|e| e.starts_with("mode:")).count()
}

#[test]
fn every_strip_is_corrected_by_the_one_saved_correction() {
    let (rig, _) = rig_with(2, json!({ "colorCorrection": warm() }));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    for leds in LEDS {
        let sent = sent_to(&rig, leds);
        assert!(shows(&sent[0], &warm()), "from the first frame");
        assert!(!shows(&sent[0], &ColorCorrectionConfig::default()));
    }
}

/// The capture is opened once, and nothing is applied until the save, which finds the lights as it
/// wants them.
#[test]
fn a_drag_moves_every_light_and_restarts_nothing() {
    for strips in [1, 2] {
        let (rig, screen) = rig_with(strips, json!({}));
        choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
        wait_for(&rig, strips, &ColorCorrectionConfig::default());
        wait_for_hue(&rig, &ColorCorrectionConfig::default());
        rig.log.clear();

        for correction in [cold(), warm()] {
            assert_eq!(
                retune(&rig, correction_alone(correction.clone())),
                "RETUNE_APPLIED"
            );
            wait_for(&rig, strips, &correction);
            wait_for_hue(&rig, &correction);
        }
        assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
        assert_eq!(
            rig.state().snapshot.read().mode.color_correction,
            Some(warm())
        );

        rig.log.clear();
        save(&rig, &warm());
        wait_until("the save was not followed", || mode_applies(&rig) == 1);
        wait_for(&rig, strips, &warm());
        for leds in &LEDS[..strips] {
            let sent = sent_to(&rig, *leds);
            assert!(sent.iter().all(|frame| shows(frame, &warm())));
        }
        assert_eq!(screen.asked().len(), 1, "on {strips} strips");
        assert_eq!(
            rig.state().lock_owner_recovered().strips.running().count(),
            strips
        );
    }
}

/// A save nobody dragged to, as from another window.
#[test]
fn a_saved_correction_reaches_the_running_worker_in_place() {
    for strips in [1, 2] {
        let (rig, screen) = rig_with(strips, json!({}));
        choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);

        save(&rig, &warm());

        wait_for(&rig, strips, &warm());
        wait_for_hue(&rig, &warm());
        assert_eq!(screen.asked().len(), 1, "on {strips} strips");
    }
}

#[test]
fn a_drag_while_a_transaction_is_held_open_lands_and_restarts_nothing() {
    for strips in [1, 2] {
        let (rig, screen) = rig_with(strips, json!({}));
        choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
        let gate = rig.hue.hold_starts();
        let started = rig.hue.starts_entered();
        let handle = rig.handle();
        let restart = spawn(async move { restart_hue_with(&handle).await });
        wait_until("the restart did not reach Hue", || {
            rig.hue.starts_entered() == started + 1
        });

        assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_DEFERRED");

        gate.add_permits(1);
        let restarted = block_on(restart).unwrap().unwrap();
        assert_eq!(restarted.status.code, "OUTPUTS_APPLIED");
        wait_for(&rig, strips, &warm());
        wait_for_hue(&rig, &warm());
        assert_eq!(screen.asked().len(), 1, "on {strips} strips");
    }
}

/// The page saves 200 ms after the last movement and a start on Hue can take seconds: the start has
/// read the file by then, and its commit still owes the lights the value.
#[test]
fn a_save_during_a_start_leaves_the_commit_its_correction_once() {
    let cell = TuningCell::default();
    let shown = ColorCorrectionLive::new(ColorCorrectionConfig::default());
    let accepting = || {
        let payload = AmbilightPayload::default();
        let live = AmbilightLiveSettings::for_payload(&payload, Arc::clone(&shown));
        Some(Accepting::Ambilight(live))
    };
    block_on(cell.close(Some(LightingModeKind::Ambilight)));
    let read_by_the_start = cell.stored().generation;
    assert!(matches!(
        block_on(cell.retune(correction_alone(warm()))),
        RetuneOutcome::Deferred
    ));
    assert_eq!(cell.stored().unsaved_correction(), Some(warm()));

    cell.correction_saved(cell.corrections_retuned());
    assert_eq!(cell.stored().unsaved_correction(), None);
    block_on(cell.commit(accepting(), read_by_the_start, true, |_, _| {}));
    assert_eq!(shown.snapshot().1, warm());

    // A later start owes it nothing: the file is what counts by now.
    shown.publish(cold());
    block_on(cell.close(Some(LightingModeKind::Ambilight)));
    block_on(cell.commit(accepting(), 0, false, |_, _| {}));
    assert_eq!(shown.snapshot().1, cold());
}

#[test]
fn an_unsaved_correction_outlasts_a_restart_and_a_save_takes_over() {
    let (rig, screen) = rig_with(2, json!({}));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");
    wait_for(&rig, 2, &warm());
    rig.log.clear();

    // Another set of outputs is another worker.
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    assert_eq!(screen.asked().len(), 2);
    wait_for(&rig, 2, &warm());
    for leds in LEDS {
        let sent = sent_to(&rig, leds);
        assert!(
            sent.iter().all(|frame| shows(frame, &warm())),
            "the restart showed the saved one"
        );
    }

    save(&rig, &cold());
    wait_for(&rig, 2, &cold());
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    wait_for(&rig, 2, &cold());
}

/// A pause in a drag saves; the hand moves on while the file is still being written.
#[test]
fn a_retune_during_a_save_outlasts_that_save() {
    let (rig, _) = rig_with(1, json!({}));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");
    // The change is announced once the file is written and before anything else hears of it.
    let handle = rig.handle();
    rig.app.once(SHELL_STATE_CHANGED_EVENT, move |_| {
        let state = handle.state::<super::LightingRuntimeState>();
        let moved_on = state.tuning.retune(correction_alone(cold()));
        assert!(matches!(block_on(moved_on), RetuneOutcome::Applied));
    });

    save(&rig, &warm());

    let unsaved = || rig.state().tuning.stored().unsaved_correction();
    assert_eq!(unsaved(), Some(cold()));
    wait_for(&rig, 1, &cold());
    rig.log.clear();
    // Another set of outputs is another worker, which reads the file but for what is unsaved.
    choose(&rig, LightingModeKind::Ambilight, &["usb", "hue"]);
    wait_for(&rig, 1, &cold());
    let sent = sent_to(&rig, LEDS[0]);
    assert!(sent.iter().all(|frame| shows(frame, &cold())));

    // The drag's own save, and then one from elsewhere.
    for saved in [cold(), warm()] {
        save(&rig, &saved);
        assert_eq!(unsaved(), None);
        wait_for(&rig, 1, &saved);
    }
}

#[test]
fn a_still_colour_is_sent_again_in_the_new_correction() {
    let (rig, _) = rig_with(1, json!({}));
    let solid = |brightness| LightingTuning {
        solid: Some(solid_payload(brightness)),
        ..LightingTuning::default()
    };
    choose(&rig, LightingModeKind::Solid, &["usb", "hue"]);
    assert_eq!(retune(&rig, solid(1.0)), "RETUNE_APPLIED");
    rig.log.clear();

    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");
    // A colour we draw is the same byte on every LED.
    let drawn = |rgb| vec![rgb; LEDS[0]];
    assert_eq!(sent_to(&rig, LEDS[0]), [drawn(corrected(&warm()))]);
    let on_hue = |correction: &ColorCorrectionConfig| {
        let [r, g, b] = corrected(correction);
        vec![(r, g, b)]
    };
    let target = rig.hue.newest_target().expect("Hue is sent it too");
    assert_eq!(target.rgb8(), on_hue(&warm()));

    // The next colour is corrected the same way, on this stream and on the one after it.
    assert_eq!(retune(&rig, solid(0.5)), "RETUNE_APPLIED");
    assert_eq!(
        sent_to(&rig, LEDS[0]),
        [drawn(corrected(&warm())), drawn(corrected(&warm()))]
    );
    rig.hue.stream_drops();
    rig.hue.stream_up();
    let target = rig.hue.newest_target().expect("the new stream is lit");
    assert_eq!((target.rgb8(), target.brightness), (on_hue(&warm()), 0.5));
    assert_eq!(mode_applies(&rig), 0, "{:?}", rig.log.events());
}

/// Neither colour nor correction was ever retuned: the one that runs is sent again.
#[test]
fn a_still_colour_nobody_stored_is_sent_again_as_it_runs() {
    let (rig, _) = rig_with(1, json!({}));
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    let running = rig.running().solid.expect("a colour runs");
    rig.log.clear();

    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");

    let expected = EncoderPlan::new(&warm()).correct([running.r, running.g, running.b]);
    assert_eq!(sent_to(&rig, LEDS[0]), [vec![expected; LEDS[0]]]);
}

#[test]
fn an_effect_takes_a_correction_in_place() {
    let (rig, _) = rig_with(1, json!({}));
    choose(&rig, LightingModeKind::Effect, &["usb"]);
    let settings = || rig.state().lock_owner_recovered().ambilight_live.clone();
    let running = settings().expect("a worker runs");

    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");
    assert_eq!(running.correction().snapshot().1, warm());

    save(&rig, &warm());
    wait_until("the save was not followed", || {
        rig.running().color_correction == Some(warm())
    });
    assert!(settings().is_some_and(|now| Arc::ptr_eq(&now, &running)));
}

#[test]
fn the_preview_draws_the_correction_the_lights_show() {
    for kind in [LightingModeKind::Solid, LightingModeKind::Ambilight] {
        let (rig, _) = rig_with(1, json!({}));
        choose(&rig, kind, &["usb"]);
        if kind == LightingModeKind::Solid {
            let colour = LightingTuning {
                solid: Some(solid_payload(1.0)),
                ..LightingTuning::default()
            };
            assert_eq!(retune(&rig, colour), "RETUNE_APPLIED");
        }
        let frames: Arc<Mutex<Vec<Vec<u8>>>> = Arc::default();
        let sink = Arc::clone(&frames);
        let session = rig.app.state::<PreviewSessionState>();
        session.open_for_test("display-1", "led-twin-overlay-1", "led-control-popup-1");
        session.subscribe_for_test(
            "led-twin-overlay-1",
            Channel::new(move |body| {
                if let InvokeResponseBody::Raw(bytes) = body {
                    sink.lock().unwrap().push(bytes);
                }
                Ok(())
            }),
        );

        assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_APPLIED");
        let brightness = rig.state().snapshot.read().brightness;
        let light = EncoderPlan::new(&warm()).correct_precise(SHOWN.map(f32::from));
        let expected = twin_colour_linear(scale_brightness(light, brightness));
        let drawn = || {
            let frames = frames.lock().unwrap();
            frames.last().is_some_and(|last| last[16..19] == expected)
        };
        wait_until("the preview kept the old correction", drawn);

        // Any later look at what runs draws it too.
        frames.lock().unwrap().clear();
        refresh(&rig.handle());
        wait_until("the refresh drew another correction", drawn);
    }
}

#[test]
fn a_correction_reaches_nothing_where_no_mode_of_the_user_runs() {
    let (rig, _) = rig_with(1, json!({}));
    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_NOT_RUNNING");

    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    // Beside a payload it goes where that goes.
    let for_solid = LightingTuning {
        solid: Some(solid_payload(1.0)),
        ..correction_alone(cold())
    };
    assert_eq!(retune(&rig, for_solid), "RETUNE_NOT_RUNNING");

    // As its start does, before it takes the lights.
    rig.state().tuning.close_blocking();
    light_a_test(&rig);
    assert_eq!(retune(&rig, correction_alone(warm())), "RETUNE_NOT_RUNNING");
}

#[test]
fn a_retuned_correction_is_shown_and_never_saved() {
    let (rig, _) = rig_with(1, json!({}));
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    let both = LightingTuning {
        solid: Some(solid_payload(0.5)),
        ..correction_alone(warm())
    };
    assert_eq!(retune(&rig, both), "RETUNE_APPLIED");
    wait_until("the colour beside it was never saved", || {
        rig.saved("lightingMode")
            .is_some_and(|mode| mode["solid"]["r"] == json!(SHOWN[0]))
    });
    assert_eq!(rig.saved("colorCorrection"), None);
    assert_eq!(
        rig.saved("lightingMode").unwrap().get("colorCorrection"),
        None
    );
}

/// One wrong value is clamped, as the file's reader clamps it, so the save that follows changes
/// nothing.
#[test]
fn a_retuned_correction_is_clamped_as_a_saved_one() {
    let (rig, _) = rig_with(1, json!({}));
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let wild = ColorCorrectionConfig {
        gamma_r: 40.0,
        ..warm()
    };
    assert_eq!(
        retune(&rig, correction_alone(wild.clone())),
        "RETUNE_APPLIED"
    );
    let shown = || rig.state().lock_owner_recovered().correction.snapshot();
    let (generation, clamped) = shown();
    assert!(clamped.gamma_r < 40.0);

    save(&rig, &wild);
    wait_until("the save was not followed", || {
        rig.running().color_correction == Some(clamped.clone())
    });
    assert_eq!(shown(), (generation, clamped));
}

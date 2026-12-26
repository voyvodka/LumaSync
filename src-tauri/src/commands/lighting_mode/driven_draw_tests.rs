//! What a light with a thread of its own is given to show, through the real transaction and the real worker:
//! its own pictures by the number it was told, and no light of the others the worse for it.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use lights::driver::{End, Pace};
use lights::life::{State, Want};
use lights::shape::Shape;
use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn};
use tauri::Manager;

use super::app_light_life_tests::{
    ambilight, boot, closes, kind_only, scenes, solid, starts, with_the_rule,
};
use super::blink::{blink_strip, BlinkRefusal};
use super::driven::{DrivenLight, Still, LIGHT_ROWS_CHANGED};
use super::gone_output_tests::away_changes;
use super::led_test_pattern::{start_led_test_pattern, stop_led_test_pattern};
use super::outputs::{
    apply_outputs_with, drop_local_output, note_settings_saved, refresh_running_with,
    ApplyOutputsRequest, Gone, LightingOrigin,
};
use super::preview_scene::{start_scene_queued, stop_scene_lighting, RedrawProbe};
use super::test_support::{PushSource, Rig, RigSetup};
use super::tuning::{retune_lighting, LightingTuning};
use super::worker::Area;
use super::{LightingModeKind, LightingRuntimeState};
use crate::app_light::saved::AppLight;
use crate::commands::ambilight_capture::CapturedFrame;
use crate::commands::led_calibration::LedSegment;
use crate::commands::on_screen::SceneKind;
use crate::commands::test_pattern::TestPatternKind;
use crate::lights::host::{Drawn, Facts, Hosted};
use crate::test_wait::wait_until;

use LightingModeKind::{Ambilight, Effect, Off, Solid};

const LAMP: &str = "lamp";
const TARGETS: [&[&str]; 4] = [&[], &["usb"], &["hue"], &["usb", "hue"]];

fn facts(zones: u16) -> Facts {
    Facts {
        shape: Shape::Chain { zones },
        to_scale: true,
        pace: Pace {
            gap: Duration::from_millis(16),
            closest: None,
            ..Pace::CAREFUL
        },
        order: [0, 1, 2],
    }
}

/// A light `id` that is on and open, whose thread stands still.
fn puts(rig: &Rig, id: &str, zones: u16) -> Arc<Hosted> {
    let driven = &rig.state().outputs.driven;
    driven.put_for_tests(id, true);
    let light = driven.light(id).unwrap().light;
    opens(&light, zones);
    light
}

fn opens(light: &Hosted, zones: u16) {
    light.says(|report| {
        report.state = State::Lit;
        report.facts = Some(Arc::new(facts(zones)));
    });
}

fn change(rig: &Rig, id: &str, change: impl FnOnce(&mut DrivenLight)) {
    let driven = &rig.state().outputs.driven;
    let mut light = driven.light(id).unwrap();
    change(&mut light);
    driven.put(light);
}

fn with_a_lamp() -> (Rig, Arc<Hosted>) {
    let rig = Rig::new(RigSetup::default());
    let lamp = puts(&rig, LAMP, 5);
    (rig, lamp)
}

fn choose(rig: &Rig, kind: LightingModeKind, targets: Option<&[&str]>) {
    let mode = match kind {
        Solid => solid(40, 0.5),
        Ambilight => ambilight(1.0),
        _ => kind_only(kind),
    };
    let request = ApplyOutputsRequest {
        mode: Some(mode),
        targets: targets.map(|names| names.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
}

/// One that was given from here on, and not one that lay there.
fn next(light: &Hosted) -> Drawn {
    let mut given = None;
    wait_until("the light is given its colours", || {
        given = given.take().or_else(|| light.given());
        given.is_some()
    });
    given.unwrap()
}

fn follows_the_run(rig: &Rig, light: &Hosted) {
    let wish = light.wished().unwrap();
    assert_eq!(wish.want, Want::Lit);
    let run = rig.state().outputs.driven.run().unwrap();
    assert_eq!(wish.source, run.source);
}

fn retune(rig: &Rig, tuning: Value) {
    let tuning: LightingTuning = serde_json::from_value(tuning).unwrap();
    let answer = block_on(retune_lighting(rig.handle(), tuning)).unwrap();
    assert_eq!(answer.status.code, "RETUNE_APPLIED");
}

/// Alone, beside a strip, beside Hue and beside both.
#[test]
fn every_mode_gives_the_lamp_its_own_colours() {
    for targets in TARGETS {
        let (rig, lamp) = with_a_lamp();
        for kind in [Ambilight, Effect, Solid, Ambilight] {
            choose(&rig, kind, Some(targets));
            assert_eq!(rig.running().kind, kind);
            follows_the_run(&rig, &lamp);
            let picture = next(&lamp);
            if kind == Solid {
                assert!(picture.fills);
                assert_eq!((picture.light.len(), picture.level), (1, 0.5));
            } else {
                assert!(!picture.fills && picture.light.len() == 5, "{kind:?}");
            }
        }
        choose(&rig, Off, None);
        lamp.given();
        assert_eq!(lamp.wished().unwrap().want, Want::Left(End::Dark));
    }
}

/// What a drag of the colour, of the brightness and of the correction reaches, without a turn.
#[test]
fn a_retune_of_solid_reaches_the_lamp_and_no_run_that_is_over() {
    let (rig, lamp) = with_a_lamp();
    choose(&rig, Solid, Some(&[]));
    let first = next(&lamp);
    let source = lamp.wished().unwrap().source;

    retune(
        &rig,
        json!({ "solid": { "r": 0, "g": 0, "b": 255, "brightness": 0.25 } }),
    );
    let blue = next(&lamp);
    assert_eq!((blue.light[0], blue.level), ([0.0, 0.0, 1.0], 0.25));
    assert_ne!(first.light, blue.light);

    let correction = json!({
        "gammaR": 2.2, "gammaG": 2.2, "gammaB": 2.2, "kelvin": 3000, "saturation": 1.0,
    });
    retune(&rig, json!({ "colorCorrection": correction }));
    let warm = next(&lamp);
    assert!(warm.light[0][2] < 0.7, "{warm:?}");
    assert_eq!(lamp.wished().unwrap().source, source, "nothing began anew");

    choose(&rig, Ambilight, None);
    next(&lamp);
    let over = Still::new(solid(255, 1.0).solid.unwrap(), &Default::default());
    rig.state().outputs.driven.fill(source, over);
    assert!(lamp.given().is_none_or(|picture| !picture.fills));
}

/// Nobody draws for it, so it is given the colour as it is lit, whichever way it came.
#[test]
fn a_lamp_that_comes_later_is_given_the_solid_colour_at_once() {
    let (rig, lamp) = with_a_lamp();
    choose(&rig, Solid, Some(&["usb"]));
    let colour = next(&lamp).light;
    let sent = rig.log.packets().len();
    let turns_over = || block_on(async { drop(rig.state().take_turn().await) });

    // Off and on again by its own switch.
    change(&rig, LAMP, |light| light.on = false);
    turns_over();
    change(&rig, LAMP, |light| light.on = true);
    turns_over();
    assert_eq!(next(&lamp).light, colour);

    // Another address: a new thread, which has shown nothing yet.
    let moved = Arc::<Hosted>::default();
    change(&rig, LAMP, |light| light.light = Arc::clone(&moved));
    assert_eq!(next(&moved).light, colour);
    follows_the_run(&rig, &moved);

    let shelf = puts(&rig, "shelf", 1);
    turns_over();
    assert_eq!(next(&shelf).light, colour);
    assert_eq!(rig.log.packets().len(), sent, "the strip was sent it again");
}

/// Its switch is no change of the run. What is added or placed anew is.
#[test]
fn a_switch_opens_no_second_capture_and_another_light_does() {
    for targets in TARGETS {
        let (rig, lamp) = with_a_lamp();
        let shelf = puts(&rig, "shelf", 3);
        change(&rig, "shelf", |light| light.on = false);
        choose(&rig, Ambilight, Some(targets));
        next(&lamp);
        assert!(shelf.given().is_none());
        let refresh = || {
            block_on(refresh_running_with(&rig.handle()))
                .unwrap()
                .unwrap()
        };

        change(&rig, "shelf", |light| light.on = true);
        change(&rig, LAMP, |light| light.on = false);
        refresh();
        assert_eq!(next(&shelf).light.len(), 3);
        assert_eq!(lamp.wished().unwrap().want, Want::Left(End::Dark));
        assert_eq!(rig.capture.asked().len(), 1, "{targets:?}");

        change(&rig, "shelf", |light| {
            light.area = Area::along(&[LedSegment::Left], false);
        });
        refresh();
        assert_eq!(rig.capture.asked().len(), 2);
        follows_the_run(&rig, &shelf);
        next(&shelf);

        let desk = puts(&rig, "desk", 2);
        // A choice of what runs already finds it too.
        choose(&rig, Ambilight, None);
        assert_eq!(rig.capture.asked().len(), 3);
        assert_eq!(next(&desk).light.len(), 2);
    }
}

/// The strip is pulled out, and Hue switched off: what is left is the lamp.
#[test]
fn the_lamp_goes_on_when_the_last_strip_goes() {
    for (targets, kind) in [
        (&["usb"][..], Ambilight),
        (&["usb"], Solid),
        (&["usb", "hue"], Effect),
    ] {
        let (rig, lamp) = with_a_lamp();
        choose(&rig, kind, Some(targets));
        next(&lamp);
        rig.set_serial_connected(false);
        block_on(drop_local_output(&rig.handle(), Gone::Unplugged)).unwrap();
        choose(&rig, kind, Some(&[]));
        assert_eq!(rig.running().kind, kind);
        follows_the_run(&rig, &lamp);
        next(&lamp);
    }
}

/// Neither waits for them: not the launch, and not the nine.
#[test]
fn a_launch_with_three_dead_lamps_lights_the_other_nine() {
    for kind in ["ambilight", "solid", "effect"] {
        let mut mode = json!({ "kind": kind });
        if kind == "solid" {
            mode["solid"] = json!({ "r": 255, "g": 0, "b": 0, "brightness": 1.0 });
        }
        let rig = Rig::new(RigSetup {
            state: json!({ "lightingMode": mode, "lastOutputTargets": [] }),
            ..RigSetup::default()
        });
        let lamps: Vec<_> = (0..12)
            .map(|at| puts(&rig, &format!("lamp-{at}"), 4))
            .collect();
        let (dead, alive) = lamps.split_at(3);
        for lamp in dead {
            lamp.says(|report| *report = Default::default());
        }
        boot(&rig);
        assert!(rig.state().snapshot.read().active, "{kind}");
        for lamp in alive {
            next(lamp);
        }
        for lamp in dead {
            follows_the_run(&rig, lamp);
            // It answers at last, over a screen that stands still.
            opens(lamp, 4);
            next(lamp);
        }
        assert!(rig.capture.asked().len() <= 1);
    }
}

#[test]
fn a_test_paints_the_lamp_it_names_and_no_other() {
    let (rig, lamp) = with_a_lamp();
    let shelf = puts(&rig, "shelf", 3);
    for kind in [Ambilight, Solid] {
        choose(&rig, kind, Some(&["usb"]));
        next(&lamp);
        next(&shelf);
        let white = json!({
            "pattern": { "kind": "solid", "r": 255, "g": 255, "b": 255 },
            "brightness": 0.5, "lights": ["shelf"],
        });
        let test = start_led_test_pattern(rig.handle(), serde_json::from_value(white).unwrap());
        assert!(block_on(test).unwrap().active);
        assert_eq!(lamp.wished().unwrap().want, Want::Paused);
        wait_until("the test is on the lamp it names", || {
            next(&shelf)
                .light
                .iter()
                .flatten()
                .all(|light| *light > 0.99)
        });
        assert!(lamp.given().is_none());

        block_on(stop_led_test_pattern(rig.handle())).unwrap();
        for light in [&lamp, &shelf] {
            follows_the_run(&rig, light);
            assert_eq!(next(light).fills, kind == Solid);
        }
    }
}

/// A picture drawn for sixty LEDs would pass over every other one of them.
#[test]
fn a_test_is_drawn_for_as_many_leds_as_the_lamp_it_names_has() {
    let (rig, _) = with_a_lamp();
    let sides = |zones| {
        change(&rig, LAMP, |light| {
            light.area = Area::along(&[LedSegment::Left, LedSegment::Right], true);
        });
        opens(
            &rig.state().outputs.driven.light(LAMP).unwrap().light,
            zones,
        );
    };
    let layout = || {
        let test = json!({
            "pattern": { "kind": "guide" }, "brightness": 1.0, "lights": [LAMP],
        });
        let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
        assert!(block_on(test).unwrap().active);
        rig.running().led_calibration.unwrap()
    };
    assert_eq!(layout().total_leds, 60, "it lies nowhere in particular");
    sides(150);
    let laid_out = layout();
    assert_eq!((laid_out.total_leds, laid_out.counts.left), (150, 75));
    sides(1);
    assert_eq!(layout().total_leds, 60, "a picture has two LEDs at least");
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
}

/// What is not beside the lamp would be black in a picture that is drawn along its side alone.
#[test]
fn a_test_that_names_another_light_too_is_drawn_round_the_screen() {
    let (rig, _) = with_a_lamp();
    puts(&rig, "shelf", 3);
    change(&rig, LAMP, |light| {
        light.area = Area::along(&[LedSegment::Left], false);
    });
    for other in ["shelf", "hue"] {
        let test = json!({
            "pattern": { "kind": "guide" }, "brightness": 1.0, "lights": [LAMP, other],
        });
        let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
        assert!(block_on(test).unwrap().active);
        assert_eq!(rig.running().led_calibration.unwrap().total_leds, 60);
    }
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
}

/// The strip is not there, so what is asked for changes nothing, and what runs is said once more.
#[test]
fn a_refused_request_leaves_the_lamp_the_colour_it_was_dragged_to() {
    let rig = Rig::new(RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    });
    let lamp = puts(&rig, LAMP, 5);
    choose(&rig, Solid, Some(&[]));
    retune(
        &rig,
        json!({ "solid": { "r": 0, "g": 0, "b": 255, "brightness": 0.25 } }),
    );
    let blue = next(&lamp).light;
    let request = ApplyOutputsRequest {
        mode: None,
        targets: Some(vec!["usb".to_string()]),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(rig.running().kind, Solid);
    assert!(lamp.given().is_none_or(|given| given.light == blue));

    for on in [false, true] {
        change(&rig, LAMP, |light| light.on = on);
        block_on(async { drop(rig.state().take_turn().await) });
    }
    assert_eq!(next(&lamp).light, blue);
}

/// Whoever places a light has a test on to see where it is.
#[test]
fn a_light_that_is_added_or_moved_under_a_test_or_a_scene_is_drawn_at_once() {
    for is_scene in [false, true] {
        for over in [Off, Solid] {
            let (rig, lamp) = with_a_lamp();
            choose(&rig, over, Some(&["usb"]));
            let run = if is_scene {
                block_on(start_scene_queued(rig.handle(), SceneKind::Colour)).unwrap();
                None
            } else {
                let test = json!({ "pattern": { "kind": "guide" }, "brightness": 1.0 });
                let test = serde_json::from_value(test).unwrap();
                let test = block_on(start_led_test_pattern(rig.handle(), test)).unwrap();
                assert!(test.active);
                test.run_id
            };
            next(&lamp);
            let first = lamp.wished().unwrap().source;

            let desk = puts(&rig, "desk", 2);
            note_settings_saved(&rig.handle(), [LIGHT_ROWS_CHANGED]);
            assert_eq!(next(&desk).light.len(), 2);
            follows_the_run(&rig, &lamp);
            assert!(lamp.wished().unwrap().source > first);
            rig.wait_for_rest();
            let (still_runs, is_same) = {
                let state = rig.state();
                let owner = state.lock_owner_recovered();
                let preview = &owner.preview;
                let runs = preview.has_the_lights();
                (runs, run.is_none_or(|run| run == preview.test_run))
            };
            assert!(still_runs && is_same);

            if is_scene {
                stop_scene_lighting(&rig.handle()).unwrap();
            } else {
                block_on(stop_led_test_pattern(rig.handle())).unwrap();
            }
            assert_eq!(rig.running().kind, over);
        }
    }
}

#[test]
fn a_scene_and_the_light_of_an_app_are_drawn_for_the_lamp_too() {
    let (rig, lamp) = with_a_lamp();
    with_the_rule(&rig);
    rig.seed(json!({ "trayMenu": scenes(1.0) }));
    choose(&rig, Solid, Some(&[]));
    next(&lamp);

    block_on(start_scene_queued(rig.handle(), SceneKind::Colour)).unwrap();
    follows_the_run(&rig, &lamp);
    assert!(!next(&lamp).fills);
    stop_scene_lighting(&rig.handle()).unwrap();
    assert!(next(&lamp).fills);

    for (id, fills) in [("campfire", true), ("party", false)] {
        starts(&rig, &AppLight::Scene(id.to_string())).unwrap();
        follows_the_run(&rig, &lamp);
        assert_eq!(next(&lamp).fills, fills, "{id}");
        closes(&rig);
        follows_the_run(&rig, &lamp);
        assert!(next(&lamp).fills);
    }
}

// ---------------------------------------------------------------------------
// Blink
// ---------------------------------------------------------------------------

fn blinks(rig: &Rig) -> Result<(), BlinkRefusal> {
    block_on(blink_strip(&rig.handle(), LAMP))
}

/// Everything else goes on: the strip is sent nothing, and the capture is the same.
#[test]
fn a_blink_is_beside_the_run_and_the_lamp_is_back_in_it() {
    for (kind, targets) in [(Solid, &["usb"][..]), (Ambilight, &["hue"]), (Effect, &[])] {
        let (rig, lamp) = with_a_lamp();
        choose(&rig, kind, Some(targets));
        next(&lamp);
        let (sent, asked) = (rig.log.packets().len(), rig.capture.asked().len());
        let source = lamp.wished().unwrap().source;
        let app = rig.handle();
        let blink = spawn(async move { blink_strip(&app, LAMP).await });
        for level in [1.0, 0.0, 1.0] {
            wait_until("the beat is on the lamp", || {
                let given = lamp.given();
                given.is_some_and(|given| given.fills && given.light == [[level; 3]])
            });
        }
        assert_ne!(lamp.wished().unwrap().source, source);
        assert_eq!(blinks(&rig), Err(BlinkRefusal::Busy), "it blinks already");
        block_on(blink).unwrap().unwrap();

        follows_the_run(&rig, &lamp);
        assert_eq!(lamp.wished().unwrap().source, source);
        wait_until("the run is on the lamp", || next(&lamp).light != [[1.0; 3]]);
        assert_eq!(rig.capture.asked().len(), asked);
        if kind == Solid {
            assert_eq!(rig.log.packets().len(), sent);
        }
    }
}

/// A screen that stands still brings the worker nothing, and it had given the lamp all there is.
#[test]
fn a_blink_over_a_still_picture_leaves_the_lamp_in_the_picture() {
    let (rig, lamp) = with_a_lamp();
    let ticks: Arc<AtomicUsize> = Arc::default();
    let counter = Arc::clone(&ticks);
    rig.capture_from(move || {
        let mut source = PushSource::holding(CapturedFrame::new(2, 2, vec![[200, 20, 20]; 4]));
        source.ticks = Arc::clone(&counter);
        Box::new(source)
    });
    choose(&rig, Ambilight, Some(&[]));
    next(&lamp);
    let mut quiet_from = ticks.load(Ordering::SeqCst);
    wait_until("the worker has no more for it", || {
        let now = ticks.load(Ordering::SeqCst);
        if lamp.given().is_some() {
            quiet_from = now;
        }
        now >= quiet_from + 2
    });

    let blink = rig.state().outputs.driven.blink(LAMP).unwrap();
    assert!(next(&lamp).fills);
    drop(blink);
    let picture = next(&lamp);
    assert!(!picture.fills && picture.light[0][0] > picture.light[0][1]);
}

/// A blink on a strip paints into the test that runs, and tells by what it painted that it is still its own.
#[test]
fn a_test_that_is_drawn_anew_goes_on_with_what_is_painted_by_then() {
    let (rig, _) = with_a_lamp();
    let test = json!({ "pattern": { "kind": "guide" }, "brightness": 1.0 });
    let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
    assert!(block_on(test).unwrap().active);
    let painted = TestPatternKind::Solid {
        r: 255,
        g: 255,
        b: 255,
    };
    let kind_of = |app: &tauri::AppHandle<_>| {
        let state = app.state::<LightingRuntimeState>();
        let owner = state.lock_owner_recovered();
        let live = owner.preview.pattern_live.clone();
        live.unwrap()
    };
    let (app, paints) = (rig.handle(), painted.clone());
    rig.app.manage(RedrawProbe(Box::new(move || {
        kind_of(&app).lock().unwrap().kind = paints.clone();
    })));
    let desk = puts(&rig, "desk", 2);
    note_settings_saved(&rig.handle(), [LIGHT_ROWS_CHANGED]);
    next(&desk);
    assert_eq!(kind_of(&rig.handle()).lock().unwrap().kind, painted);
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
}

/// What the lamp showed before is read as it blinks. Put back after an Off it had not heard, it would be
/// lit again.
#[test]
fn a_blink_over_an_off_ends_as_dark_as_it_was() {
    for heard in [false, true] {
        let (rig, lamp) = with_a_lamp();
        choose(&rig, Solid, Some(&[]));
        choose(&rig, Off, None);
        if heard {
            lamp.says(|report| report.at_rest = true);
        }
        opens(&lamp, 5);
        blinks(&rig).unwrap();
        let end = if heard { End::PutBack } else { End::Dark };
        assert_eq!(lamp.wished().unwrap().want, Want::Left(end), "{heard}");
    }
}

#[test]
fn an_off_during_a_blink_is_the_last_word() {
    let (rig, lamp) = with_a_lamp();
    choose(&rig, Solid, Some(&[]));
    next(&lamp);
    let app = rig.handle();
    let blink = spawn(async move { blink_strip(&app, LAMP).await });
    wait_until("it blinks", || lamp.given().is_some());
    choose(&rig, Off, None);
    assert_eq!(lamp.wished().unwrap().want, Want::Left(End::Dark));
    block_on(blink).unwrap().unwrap();
    assert_eq!(lamp.wished().unwrap().want, Want::Left(End::Dark));
    assert!(lamp.given().is_none());
}

#[test]
fn a_blink_says_why_it_was_none() {
    let (rig, lamp) = with_a_lamp();
    with_the_rule(&rig);
    choose(&rig, Solid, Some(&[]));

    // It is looked for, and does not answer.
    lamp.says(|report| report.state = State::Opening);
    let opening = Some("Opening".to_string());
    assert_eq!(blinks(&rig), Err(BlinkRefusal::NotReached(opening)));
    follows_the_run(&rig, &lamp);

    let test = json!({ "pattern": { "kind": "guide" }, "brightness": 1.0 });
    let test = start_led_test_pattern(rig.handle(), serde_json::from_value(test).unwrap());
    assert!(block_on(test).unwrap().active);
    assert_eq!(blinks(&rig), Err(BlinkRefusal::Busy));
    block_on(stop_led_test_pattern(rig.handle())).unwrap();

    away_changes(&rig, true);
    rig.wait_for_rest();
    let away = Some("away".to_string());
    assert_eq!(blinks(&rig), Err(BlinkRefusal::NotReached(away)));
    assert_eq!(lamp.wished().unwrap().want, Want::Paused);
}

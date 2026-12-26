//! What a program outside the app asks of the lights: the same as a press comes to, given way to everybody else.

use serde_json::{json, Value};
use tauri::async_runtime::{block_on, spawn};
use tauri::{Listener, Manager};

use super::app_light_life_tests::{
    ambilight, apps, choose, kind_only, request, solid, starts, with_the_rule,
};
use super::callers_tests::{fail_last, pushes_its_captures};
use super::gone_output_tests::{away_changes, light_a_test, wait_until};
use super::outputs::{
    apply_outputs_with, dim_from_tray, note_tray_press, play_from_tray, set_from_outside,
    tray_request, ApplyOutputsResult, LightingOrigin, OutsideRequest, TrayPlay,
};
use super::picture_press_tests::{play, previewing};
use super::scene_level_tests::{levels, snapshot};
use super::snapshot::OutputTarget;
use super::test_support::{Rig, RigSetup};
use super::tuning::{retune_lighting, LightingTuning, ScenePlay};
use super::{EffectPayload, LightingModeConfig, LightingModeKind};
use crate::app_light::rule::Hold;
use crate::app_light::saved::AppLight;
use crate::app_light::watch::AppLights;
use crate::commands::hue_intensity::LightingSmoothingPreset;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::on_screen::SceneKind;
use crate::commands::shell_state::SHELL_STATE_CHANGED_EVENT;

const YOURS: f32 = 0.35;
const NIGHT: f32 = 0.12;
const ASKED: f32 = 0.5;
const STRIP: &[&str] = &["usb"];

#[derive(Clone, Copy, Debug)]
enum From {
    Off,
    Ambilight,
    /// Solid at a level of its own.
    Night,
    NightOff,
}

const FROM: [From; 4] = [From::Off, From::Ambilight, From::Night, From::NightOff];

#[derive(Clone, Copy, Debug)]
enum Show {
    Nothing,
    Off,
    /// The kind alone.
    Kind(LightingModeKind),
    Colour,
    Effect,
    /// Ambilight with a response of its own, at the user's brightness.
    Film,
    /// The same with no response of its own: the default one.
    PlainFilm,
    /// A colour at a level of its own.
    Campfire,
}

const SHOWS: [Show; 10] = [
    Show::Nothing,
    Show::Off,
    Show::Kind(LightingModeKind::Ambilight),
    Show::Kind(LightingModeKind::Solid),
    Show::Kind(LightingModeKind::Effect),
    Show::Colour,
    Show::Effect,
    Show::Film,
    Show::PlainFilm,
    Show::Campfire,
];

fn effect() -> LightingModeConfig {
    LightingModeConfig {
        kind: LightingModeKind::Effect,
        effect: Some(EffectPayload {
            brightness: 0.9,
            ..super::config::DEFAULT_EFFECT
        }),
        ..LightingModeConfig::default()
    }
}

impl Show {
    fn mode(self) -> Option<LightingModeConfig> {
        Some(match self {
            Self::Nothing => return None,
            Self::Off => kind_only(LightingModeKind::Off),
            Self::Kind(kind) => kind_only(kind),
            Self::Colour => solid(200, 0.9),
            Self::Effect => effect(),
            Self::Film => {
                let mut film = ambilight(1.4);
                let look = film.ambilight.as_mut().unwrap();
                look.lighting_smoothing_preset = Some(LightingSmoothingPreset::Subtle);
                film
            }
            Self::PlainFilm => {
                let mut film = ambilight(1.6);
                let look = film.ambilight.as_mut().unwrap();
                look.lighting_smoothing_preset = None;
                film
            }
            Self::Campfire => solid(250, 0.6),
        })
    }

    fn scene(self) -> Option<ScenePlay> {
        match self {
            Self::Film | Self::PlainFilm => Some(ScenePlay::at(None)),
            Self::Campfire => Some(ScenePlay::at(Some(0.6))),
            _ => None,
        }
    }
}

fn rig_from(from: From) -> Rig {
    let rig = Rig::new(RigSetup::default());
    rig.seed(json!({ "lightingIntensityPreset": "intense" }));
    choose(&rig, solid(40, YOURS), Some(STRIP));
    choose(&rig, kind_only(LightingModeKind::Ambilight), None);
    if matches!(from, From::Night | From::NightOff) {
        let play = Some(ScenePlay::at(Some(NIGHT)));
        let night = request(Some(solid(255, NIGHT)), None, LightingOrigin::User, play);
        block_on(apply_outputs_with(&rig.handle(), night)).unwrap();
    }
    if matches!(from, From::Off | From::NightOff) {
        choose(&rig, kind_only(LightingModeKind::Off), None);
    }
    rig.wait_for_rest();
    rig
}

fn ask(rig: &Rig, request: OutsideRequest) -> ApplyOutputsResult {
    block_on(set_from_outside(&rig.handle(), request)).unwrap()
}

fn asking(show: Show, brightness: Option<f32>) -> OutsideRequest {
    OutsideRequest {
        mode: show.mode(),
        scene: show.scene(),
        brightness,
        lights: None,
    }
}

/// The same by hand: what a window and the tray send for it, one press after the other.
fn by_hand(rig: &Rig, show: Show, brightness: Option<f32>) {
    let app = rig.handle();
    let runs = rig.running().kind;
    let (run, _, yours) = levels(rig);
    match show {
        Show::Nothing => {}
        Show::Kind(kind) if runs == kind => {}
        Show::Off | Show::Kind(_) => {
            let kind = show.mode().unwrap().kind;
            block_on(apply_outputs_with(&app, tray_request(kind))).unwrap();
        }
        Show::Colour | Show::Effect => {
            let mut mode = show.mode().unwrap();
            if runs == mode.kind {
                mode.stamp_brightness(run.unwrap());
                let tuning = LightingTuning {
                    solid: mode.solid,
                    effect: mode.effect,
                    ..LightingTuning::default()
                };
                block_on(retune_lighting(app.clone(), tuning)).unwrap();
            } else {
                mode.stamp_brightness(yours);
                choose(rig, mode, None);
            }
        }
        Show::Film | Show::PlainFilm | Show::Campfire => {
            let mode = show.mode().unwrap();
            let smoothing = mode
                .ambilight
                .as_ref()
                .map(|look| look.lighting_smoothing_preset.unwrap_or_default());
            let play = TrayPlay {
                mode,
                level: show.scene().unwrap().level,
                smoothing,
            };
            block_on(play_from_tray(&app, note_tray_press(&app), play)).unwrap();
        }
    }
    if let Some(brightness) = brightness {
        block_on(dim_from_tray(&app, brightness)).unwrap();
    }
}

/// What runs and what is saved of it.
fn stands(rig: &Rig) -> Value {
    rig.wait_for_rest();
    let running = snapshot(rig).mode;
    let look = |kind: &str| rig.saved("lightingMode").unwrap()[kind].clone();
    json!({
        "runs": [
            json!(running.kind), json!(running.solid), json!(running.ambilight), json!(running.effect),
            json!(running.targets),
        ],
        "levels": format!("{:?}", levels(rig)),
        "saved": [
            look("kind"), look("solid"), look("ambilight"), look("effect"), look("sceneLevel"),
            json!(rig.saved("lastLitKind")), json!(rig.saved("lightingIntensityPreset")),
            json!(rig.saved("lastOutputTargets")),
        ],
    })
}

#[test]
fn what_is_asked_from_outside_comes_to_what_the_same_presses_do() {
    let mut differ = Vec::new();
    for from in FROM {
        for show in SHOWS {
            for brightness in [None, Some(ASKED)] {
                let hand = {
                    let rig = rig_from(from);
                    by_hand(&rig, show, brightness);
                    stands(&rig)
                };
                let rig = rig_from(from);
                let answer = ask(&rig, asking(show, brightness));
                assert_eq!(
                    answer.status.code, "OUTPUTS_APPLIED",
                    "{from:?} {show:?} {brightness:?}: {answer:?}"
                );
                assert_eq!(answer.snapshot.mode.kind, rig.running().kind);
                let outside = stands(&rig);
                if outside != hand {
                    differ.push(format!(
                        "{from:?} {show:?} {brightness:?}\n  outside {outside}\n  by hand {hand}"
                    ));
                }
            }
        }
    }
    assert!(differ.is_empty(), "{}", differ.join("\n"));
}

/// As the mode's own button does. The scene it is keeps its level, which the brightness moves.
#[test]
fn a_mode_whose_capture_died_is_started_again() {
    for (brightness, runs_at) in [(None, NIGHT), (Some(ASKED), ASKED)] {
        let rig = Rig::new(RigSetup::default());
        let opened = pushes_its_captures(&rig);
        choose(&rig, solid(40, YOURS), Some(STRIP));
        let night = Some(ScenePlay::at(Some(NIGHT)));
        let film = request(Some(ambilight(1.4)), None, LightingOrigin::User, night);
        block_on(apply_outputs_with(&rig.handle(), film)).unwrap();
        fail_last(&opened);
        assert!(rig.state().worker_dead());

        let again = Show::Kind(LightingModeKind::Ambilight);
        assert_eq!(
            ask(&rig, asking(again, brightness)).status.code,
            "OUTPUTS_APPLIED"
        );

        assert!(!rig.state().worker_dead());
        assert_eq!(levels(&rig), (Some(runs_at), Some(runs_at), YOURS));
    }
}

/// Two presses would light a dark room at the old brightness first.
#[test]
fn a_light_that_is_turned_on_at_a_brightness_never_shows_the_old_one() {
    for show in [
        Show::Kind(LightingModeKind::Solid),
        Show::Colour,
        Show::Campfire,
    ] {
        let rig = rig_from(From::Off);
        rig.log.clear();
        ask(&rig, asking(show, Some(ASKED)));
        rig.wait_for_rest();
        // The third byte of a frame is its brightness.
        let mut shown: Vec<_> = rig
            .log
            .packets()
            .iter()
            .map(|(_, packet)| packet[2])
            .collect();
        shown.dedup();
        assert_eq!(shown, [(ASKED * 255.0) as u8], "{show:?}");
    }
}

/// Why somebody else has the lights, and what of a request they take.
#[derive(Clone, Copy, Debug)]
pub(super) enum Held {
    Locked,
    LockedOverOff,
    /// The user keeps the lights on behind a lock.
    LockedAndKept,
    App,
    Test,
    Picture,
    SceneEdit,
}

pub(super) fn held(by: Held) -> (Rig, &'static str) {
    let rig = previewing();
    with_the_rule(&rig);
    choose(&rig, solid(40, YOURS), Some(STRIP));
    if matches!(by, Held::LockedOverOff) {
        choose(&rig, kind_only(LightingModeKind::Off), None);
    }
    let code = match by {
        Held::Locked | Held::LockedOverOff | Held::LockedAndKept => {
            if matches!(by, Held::LockedAndKept) {
                rig.seed(json!({ "awayLights": "keep" }));
            }
            away_changes(&rig, true);
            "away"
        }
        Held::App => {
            starts(&rig, &AppLight::Kind(LightingModeKind::Ambilight))
                .expect("the app has its light");
            "app"
        }
        Held::Test => {
            light_a_test(&rig);
            "hand"
        }
        Held::Picture => {
            play(&rig, SceneKind::Colour);
            "hand"
        }
        Held::SceneEdit => {
            apps(&rig).hold(Hold::SceneEdit);
            "hand"
        }
    };
    rig.wait_for_rest();
    (rig, code)
}

#[test]
fn lights_that_somebody_else_has_are_left_to_them() {
    use Held::*;
    let colour = asking(Show::Colour, None);
    let dim = asking(Show::Nothing, Some(ASKED));
    let film = asking(Show::Film, Some(ASKED));
    let off = asking(Show::Off, None);
    let switch = OutsideRequest {
        lights: Some([("hue".to_string(), true)].into_iter().collect()),
        ..OutsideRequest::default()
    };
    let nothing = OutsideRequest::default();
    for by in [
        Locked,
        LockedOverOff,
        LockedAndKept,
        App,
        Test,
        Picture,
        SceneEdit,
    ] {
        for (asked, what) in [
            (&colour, "colour"),
            (&dim, "dim"),
            (&film, "film"),
            (&off, "off"),
            (&switch, "switch"),
            (&nothing, "nothing"),
        ] {
            let kept = matches!(by, LockedAndKept);
            let goes =
                (kept && what != "film") || (matches!(by, App) && matches!(what, "dim" | "switch"));
            if goes {
                continue;
            }
            let (rig, code) = held(by);
            rig.log.clear();
            let before = (stands(&rig), rig.running(), rig.written_keys().len());
            let answer = ask(&rig, asked.clone());
            assert_eq!(answer.status.code, "OUTPUTS_HELD", "{by:?} {what}");
            assert_eq!(
                answer.status.details.as_deref(),
                Some(code),
                "{by:?} {what}"
            );
            assert_eq!(
                (stands(&rig), rig.running(), rig.written_keys().len()),
                before,
                "{by:?} {what}"
            );
            if matches!(by, Locked) {
                away_changes(&rig, false);
                wait_until("the user's own light is back", || {
                    rig.running().kind == LightingModeKind::Solid
                });
            }
        }
    }
}

#[test]
fn an_apps_light_is_dimmed_for_its_run_alone() {
    let (rig, _) = held(Held::App);
    let saved = rig.saved("lightingMode");
    let answer = ask(&rig, asking(Show::Nothing, Some(ASKED)));
    assert_eq!(answer.status.code, "OUTPUTS_APPLIED");
    rig.wait_for_rest();
    assert_eq!(levels(&rig).0, Some(ASKED));
    assert!(rig.state().outputs.holds_app_light());
    assert_eq!(rig.saved("lightingMode"), saved);
}

/// An app that comes to the front later is to have its light: only a choice by hand keeps it out.
#[test]
fn nothing_asked_from_outside_counts_as_chosen_by_hand() {
    for (from, show) in [
        (LightingModeKind::Off, Show::Colour),
        (LightingModeKind::Off, Show::Film),
        (LightingModeKind::Ambilight, Show::Film),
        (LightingModeKind::Solid, Show::Campfire),
    ] {
        let rig = previewing();
        with_the_rule(&rig);
        choose(&rig, kind_only(from), Some(STRIP));
        let heard = apps(&rig).heard_for_tests();
        let answer = ask(&rig, asking(show, None));
        assert_eq!(answer.status.code, "OUTPUTS_APPLIED");
        assert_eq!(apps(&rig).heard_for_tests(), heard, "{from:?} {show:?}");
        starts(&rig, &AppLight::Kind(LightingModeKind::Effect)).expect("it starts over that");
    }
}

/// Hue is starting for a choice of the user's.
fn starting() -> (Rig, std::sync::Arc<tokio::sync::Semaphore>) {
    let rig = Rig::new(RigSetup::default());
    choose(
        &rig,
        kind_only(LightingModeKind::Off),
        Some(&["usb", "hue"]),
    );
    let gate = rig.hue.hold_starts();
    let app = rig.handle();
    spawn(async move { apply_outputs_with(&app, tray_request(LightingModeKind::Ambilight)).await });
    wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
    (rig, gate)
}

#[test]
fn a_start_that_is_under_way_is_waited_for_and_left_alone() {
    let (rig, gate) = starting();
    let answer = ask(&rig, asking(Show::Colour, None));
    assert_eq!(answer.status.code, "OUTPUTS_HELD");
    assert_eq!(answer.status.details.as_deref(), Some("starting"));

    let app = rig.handle();
    let asked = spawn(async move { set_from_outside(&app, asking(Show::Colour, None)).await });
    gate.add_permits(10);
    let answer = block_on(asked).unwrap().unwrap();
    assert_eq!(answer.status.code, "OUTPUTS_APPLIED");
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
}

#[test]
fn an_off_ends_a_start_that_is_under_way() {
    let (rig, gate) = starting();
    let app = rig.handle();
    let asked = spawn(async move { set_from_outside(&app, asking(Show::Off, None)).await });
    wait_until("it is taken in", || {
        rig.state().outputs.intent().kind == LightingModeKind::Off
    });
    gate.add_permits(10);
    assert_eq!(
        block_on(asked).unwrap().unwrap().status.code,
        "OUTPUTS_APPLIED"
    );
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum After {
    Off,
    Dim,
    /// Other settings of an effect and of Ambilight, with no other brightness.
    Effect,
    Ambilight,
    Switch,
}

/// It was asked first, and is still waiting when the user presses something.
#[test]
fn what_the_user_does_after_it_stays() {
    for after in [
        After::Off,
        After::Dim,
        After::Effect,
        After::Ambilight,
        After::Switch,
    ] {
        for show in [Show::Film, Show::Colour, Show::Nothing] {
            let (rig, gate) = starting();
            let app = rig.handle();
            let mut asked =
                Box::pin(async move { set_from_outside(&app, asking(show, Some(ASKED))).await });
            block_on(async {
                tokio::select! {
                    biased;
                    _ = &mut asked => panic!("it did not wait"),
                    () = std::future::ready(()) => {}
                }
            });
            let asked = spawn(asked);
            let app = rig.handle();
            let pressed = spawn(async move {
                match after {
                    After::Off => {
                        let off = tray_request(LightingModeKind::Off);
                        apply_outputs_with(&app, off).await.unwrap();
                    }
                    After::Dim => {
                        dim_from_tray(&app, 0.2).await.unwrap();
                    }
                    After::Effect | After::Ambilight => {
                        let mut look = match after {
                            After::Effect => effect(),
                            _ => ambilight(1.9),
                        };
                        look.stamp_brightness(1.0);
                        let tuning = LightingTuning {
                            ambilight: look.ambilight,
                            effect: look.effect,
                            ..LightingTuning::default()
                        };
                        retune_lighting(app.clone(), tuning).await.unwrap();
                    }
                    After::Switch => {
                        let mut off = request(None, None, LightingOrigin::User, None);
                        off.lights = Some([("hue".to_string(), false)].into_iter().collect());
                        apply_outputs_with(&app, off).await.unwrap();
                    }
                }
            });
            let intent = || rig.state().outputs.intent();
            wait_until("the user pressed it", || match after {
                After::Off => intent().kind == LightingModeKind::Off,
                After::Dim => rig.state().tuning.stored().brightness == Some(0.2),
                After::Effect => rig.state().tuning.stored().effect.is_some(),
                After::Ambilight => rig.state().tuning.stored().ambilight.is_some(),
                After::Switch => !intent().targets.contains(&OutputTarget::Hue),
            });
            gate.add_permits(10);
            block_on(pressed).unwrap();
            let answer = block_on(asked).unwrap().unwrap();
            let case = format!("{after:?} {show:?}");
            assert_eq!(answer.status.code, "OUTPUTS_SUPERSEDED", "{case}");
            rig.wait_for_rest();
            let runs = match after {
                After::Off => LightingModeKind::Off,
                _ => LightingModeKind::Ambilight,
            };
            assert_eq!(rig.running().kind, runs, "{case}");
            assert_eq!(rig.saved("lightingIntensityPreset"), None, "{case}");
        }
    }
}

#[test]
fn a_light_is_switched_in_the_same_turn_as_the_mode_or_beside_what_runs() {
    for (from, show) in [
        (From::Off, Show::Colour),
        (From::Off, Show::Nothing),
        (From::Ambilight, Show::Nothing),
        (From::Ambilight, Show::Film),
    ] {
        let rig = rig_from(from);
        rig.save_strip_as("desk");
        let kind = show.mode().map_or(rig.running().kind, |mode| mode.kind);
        let lights = Some([("hue".to_string(), true)].into_iter().collect());
        let answer = ask(
            &rig,
            OutsideRequest {
                lights,
                ..asking(show, None)
            },
        );
        assert_eq!(answer.status.code, "OUTPUTS_APPLIED", "{from:?} {show:?}");
        assert_eq!(rig.running().kind, kind, "{from:?} {show:?}");
        assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb", "hue"])));
        assert_eq!(rig.hue.streaming(), kind != LightingModeKind::Off);
    }
}

/// The scene of an edit was opened while a light was switched on. The switch is done, and the look is left alone.
#[test]
fn whoever_comes_during_the_switch_keeps_the_look() {
    for show in [Show::Nothing, Show::Film] {
        let rig = previewing();
        with_the_rule(&rig);
        rig.save_strip_as("desk");
        choose(&rig, solid(40, YOURS), Some(STRIP));
        choose(&rig, kind_only(LightingModeKind::Ambilight), None);
        rig.wait_for_rest();
        let before = snapshot(&rig).mode.ambilight;
        let gate = rig.hue.hold_starts();
        let app = rig.handle();
        let request = OutsideRequest {
            lights: Some([("hue".to_string(), true)].into_iter().collect()),
            ..asking(show, Some(ASKED))
        };
        let asked = spawn(async move { set_from_outside(&app, request).await });
        wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
        apps(&rig).hold(Hold::SceneEdit);
        gate.add_permits(10);

        let answer = block_on(asked).unwrap().unwrap();

        assert_eq!(answer.status.code, "OUTPUTS_APPLIED", "{show:?}");
        rig.wait_for_rest();
        assert!(rig.hue.streaming());
        assert_eq!(levels(&rig), (Some(YOURS), None, YOURS), "{show:?}");
        assert_eq!(snapshot(&rig).mode.ambilight, before, "{show:?}");
    }
}

/// The same between the look at who has the lights and the start.
#[test]
fn whoever_comes_before_the_start_keeps_the_lights() {
    let rig = rig_from(From::Off);
    with_the_rule(&rig);
    let app = rig.handle();
    // The response of the scene is saved on the way.
    rig.app.listen(SHELL_STATE_CHANGED_EVENT, move |_| {
        app.state::<AppLights>().hold(Hold::SceneEdit);
    });
    let answer = ask(&rig, asking(Show::Film, None));
    assert_eq!(answer.status.code, "OUTPUTS_HELD");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn a_refused_mode_leaves_what_runs_at_its_brightness() {
    let rig = rig_from(From::Ambilight);
    let before = stands(&rig);
    rig.app.state::<LocalOutputRegistry>().poison_for_tests();
    let answer = ask(&rig, asking(Show::Colour, Some(ASKED)));
    assert_eq!(answer.status.code, "OUTPUTS_REFUSED", "{answer:?}");
    assert_eq!(levels(&rig), (Some(YOURS), None, YOURS));
    assert_eq!(stands(&rig), before);
    assert_eq!(rig.state().tuning.stored().brightness, Some(YOURS));
}

/// One that was moved while the bridge was asked is the user's.
#[test]
fn a_mode_that_is_refused_leaves_the_users_brightness() {
    for moved in [false, true] {
        let rig = rig_from(From::Off);
        choose(&rig, kind_only(LightingModeKind::Off), Some(&["hue"]));
        let gate = rig.hue.hold_starts();
        rig.hue.script_starts(&["HUE_BRIDGE_UNREACHABLE"; 4]);
        let app = rig.handle();
        let asked =
            spawn(async move { set_from_outside(&app, asking(Show::Colour, Some(ASKED))).await });
        wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
        if moved {
            block_on(dim_from_tray(&rig.handle(), 0.7)).unwrap();
        }
        gate.add_permits(10);
        let answer = block_on(asked).unwrap().unwrap();
        assert_eq!(answer.status.code, "OUTPUTS_REFUSED", "{answer:?}");
        let yours = if moved { 0.7 } else { YOURS };
        assert_eq!(levels(&rig).2, yours, "moved: {moved}");
    }
}

#[test]
fn an_off_before_the_mode_ran_saves_the_users_brightness() {
    let rig = rig_from(From::Off);
    choose(&rig, kind_only(LightingModeKind::Off), Some(&["hue"]));
    let gate = rig.hue.hold_starts();
    let app = rig.handle();
    let asked =
        spawn(async move { set_from_outside(&app, asking(Show::Colour, Some(ASKED))).await });
    wait_until("the bridge is asked", || rig.hue.starts_entered() == 1);
    let app = rig.handle();
    let off =
        spawn(async move { apply_outputs_with(&app, tray_request(LightingModeKind::Off)).await });
    wait_until("the user pressed Off", || {
        rig.state().outputs.intent().kind == LightingModeKind::Off
    });
    gate.add_permits(10);
    block_on(off).unwrap().unwrap();
    assert_eq!(
        block_on(asked).unwrap().unwrap().status.code,
        "OUTPUTS_SUPERSEDED"
    );
    rig.wait_for_rest();
    assert_eq!(levels(&rig).2, YOURS);
    let saved = rig.saved("lightingMode").unwrap();
    assert_eq!(saved["solid"]["brightness"], json!(YOURS), "{saved}");
}

/// The tray saves a scene's response before it plays it, and drops the scene for a newer choice.
#[test]
fn a_scene_picked_in_the_tray_is_not_dropped_for_what_is_asked_from_outside() {
    let rig = rig_from(From::Off);
    let press = note_tray_press(&rig.handle());
    ask(&rig, asking(Show::Colour, None));
    let play = TrayPlay {
        mode: Show::Campfire.mode().unwrap(),
        level: Some(0.6),
        smoothing: None,
    };
    let played = block_on(play_from_tray(&rig.handle(), press, play)).unwrap();
    assert!(played.is_some(), "it was dropped");
    assert_eq!(levels(&rig), (Some(0.6), Some(0.6), YOURS));
}

#[test]
fn a_light_that_is_not_there_changes_nothing() {
    let rig = rig_from(From::Ambilight);
    let before = stands(&rig);
    let answer = ask(
        &rig,
        OutsideRequest {
            lights: Some([("strip-gone".to_string(), true)].into_iter().collect()),
            ..asking(Show::Colour, Some(ASKED))
        },
    );
    assert_eq!(answer.status.code, "OUTPUTS_INVALID_REQUEST");
    assert_eq!(stands(&rig), before);
}

#[test]
fn a_brightness_that_is_no_number_is_none_and_one_past_the_end_is_the_end() {
    for (asked, comes_to) in [(f32::NAN, YOURS), (7.0, 1.0), (-1.0, 0.0)] {
        let rig = rig_from(From::Ambilight);
        ask(&rig, asking(Show::Nothing, Some(asked)));
        assert_eq!(levels(&rig).0, Some(comes_to));
    }
}

/// With the light off there is nothing to dim, and the user could not either.
#[test]
fn a_brightness_alone_leaves_dark_lights_as_they_were() {
    let rig = rig_from(From::Off);
    let before = stands(&rig);
    ask(&rig, asking(Show::Nothing, Some(ASKED)));
    assert_eq!(stands(&rig), before);
}

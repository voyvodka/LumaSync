//! Presses that cross: a picture on the screen, its stop, a mode, a test, LED Setup and the lit screen
//! going, with a bridge that takes its time. The last press has the lights, and the picture's window
//! never waits for them.

use std::future::Future;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::json;
use tauri::async_runtime::{block_on, spawn, JoinHandle};
use tauri::Manager;

use super::gone_output_tests::{choose, wait_until};
use super::hue_driver::HueDriver;
use super::led_test_pattern::{
    start_led_test_pattern, LedTestPatternResult, StartLedTestPatternPayload,
};
use super::outputs::{
    apply_outputs_with, borrow_hue_for_picture, latest_choice, release_hue_with,
    rerun_tray_lighting, restart_hue_with, return_hue_from_pictures, run_tray_lighting,
    ApplyOutputsRequest, ApplyOutputsResult, LightingOrigin,
};
use super::preview_scene::SceneStartProbe;
use super::snapshot::OutputTarget;
use super::test_support::{Rig, RigSetup};
use super::{LightingModeConfig, LightingModeKind, LightingRuntimeState};
use crate::commands::displays::{
    CaptureDisplayState, CaptureDisplayStatus, DisplayInfoPayload, DisplaySnapshot, TestDisplays,
};
use crate::commands::hue::state_store::HueRuntimeTriggerSource;
use crate::commands::local_outputs::LocalOutputRegistry;
use crate::commands::on_screen::delay::{set_on_screen_delay, SetOnScreenDelayPayload};
use crate::commands::on_screen::looks::set_on_screen_look;
use crate::commands::on_screen::scene::{start_scene, stop_scene};
use crate::commands::on_screen::session::{OnScreenResult, OnScreenSession, Shown};
use crate::commands::on_screen::{follow_displays, OnScreenState, SceneKind};
use crate::commands::test_pattern::TestPatternKind;
use crate::commands::wled_sink::{WledProtocol, WledSinkConfig};

const TV: &str = "DISPLAY1:0:0";
const DESK: &str = "DISPLAY2:1920:0";

fn display(id: &str, x: i32) -> DisplayInfoPayload {
    DisplayInfoPayload {
        id: id.into(),
        label: id.into(),
        built_in: false,
        width: 1920,
        height: 1080,
        x,
        y: 0,
        scale_factor: 1.0,
        is_primary: x == 0,
    }
}

fn outputs_request(targets: &[&str]) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: None,
        targets: Some(targets.iter().map(|name| name.to_string()).collect()),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

/// Something is set on the first of two screens, and nothing is lit.
pub(crate) fn previewing() -> Rig {
    previewing_on(RigSetup::default())
}

fn previewing_on(setup: RigSetup) -> Rig {
    with_preview(Rig::new(setup))
}

pub(crate) fn with_preview(rig: Rig) -> Rig {
    rig.handle()
        .manage(TestDisplays::new(vec![display(TV, 0), display(DESK, 1920)]));
    preview(&rig).open_for_test(TV, "on-screen-area-1");
    rig
}

/// The user lights the strip and Hue, and turned them off: a picture has to open Hue's stream.
fn previewing_with_hue_to_open() -> Rig {
    let rig = previewing();
    choose(&rig, LightingModeKind::Solid, &["usb", "hue"]);
    choose(&rig, LightingModeKind::Off, &["usb", "hue"]);
    assert!(!rig.hue.streaming(), "setup");
    rig.log.clear();
    rig
}

fn preview(rig: &Rig) -> tauri::State<'_, OnScreenState> {
    rig.app.state::<OnScreenState>()
}

pub(crate) fn start(
    rig: &Rig,
    kind: SceneKind,
) -> impl Future<Output = Result<OnScreenResult, String>> + Send + 'static {
    let state = preview(rig);
    // The session before went with its picture.
    if !state.is_on() {
        state.open_for_test(TV, "on-screen-area-1");
    }
    start_scene(rig.handle(), kind)
}

pub(crate) fn play(rig: &Rig, kind: SceneKind) {
    let played = block_on(start(rig, kind)).unwrap();
    assert_eq!(played.status.code, "ON_SCREEN_UPDATED", "{played:?}");
}

fn mode_request(kind: LightingModeKind) -> ApplyOutputsRequest {
    ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind,
            ..LightingModeConfig::default()
        }),
        targets: None,
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    }
}

fn answer_to(rig: &Rig, kind: LightingModeKind) -> ApplyOutputsResult {
    block_on(apply_outputs_with(&rig.handle(), mode_request(kind))).unwrap()
}

/// A choice on its way, whose ticket is taken once this returns.
fn press_mode(rig: &Rig, kind: LightingModeKind) -> JoinHandle<Result<ApplyOutputsResult, String>> {
    let request = mode_request(kind);
    let app = rig.handle();
    let pressed = spawn(async move { apply_outputs_with(&app, request).await });
    let state = rig.state();
    wait_until("the choice arrived", || state.outputs.intent().kind == kind);
    pressed
}

fn press_test(rig: &Rig) -> JoinHandle<Result<LedTestPatternResult, String>> {
    let pressed = spawn(start_led_test_pattern(
        rig.handle(),
        StartLedTestPatternPayload {
            pattern: TestPatternKind::Guide,
            brightness: 0.5,
            speed: None,
            targets: Some(vec!["usb".to_string()]),
            lights: None,
            led_calibration: None,
            tape: None,
        },
    ));
    // Behind the picture, which has the turn while it asks the bridge.
    rig.wait_in_the_queue(1);
    pressed
}

fn playing(rig: &Rig) -> Option<SceneKind> {
    preview(rig).scene_for_test()
}

fn picture_is_up(rig: &Rig) -> bool {
    preview(rig).scene_window_for_test().is_some()
}

fn lit_by_a_picture(rig: &Rig) -> bool {
    rig.state().scene_active()
}

fn lights_hue(rig: &Rig) -> bool {
    let targets = rig.running().targets.unwrap_or_default();
    targets.iter().any(|target| target == "hue")
}

/// The first screen is unplugged and the light comes from the other one.
pub(super) fn screen_goes(rig: &Rig) {
    let seen = DisplaySnapshot {
        revision: 2,
        displays: vec![display(DESK, 1920)],
        capture: CaptureDisplayStatus {
            state: CaptureDisplayState::Chosen,
            display_id: Some(DESK.into()),
            name: None,
            width: None,
            height: None,
        },
        save_failed: false,
    };
    follow_displays(&rig.handle(), &seen);
}

/// No picture in the lights or on the screen, and none that holds the stream.
pub(crate) fn given_back(rig: &Rig) -> bool {
    !lit_by_a_picture(rig)
        && !picture_is_up(rig)
        && playing(rig).is_none()
        && !rig.state().outputs.hue_is_lent()
}

/// No picture in the lights, none on the screen, and Hue back where it was.
fn assert_all_given_back(rig: &Rig) {
    wait_until("the picture has the lights", || !lit_by_a_picture(rig));
    wait_until("the stream was not handed back", || !rig.hue.streaming());
    wait_until("the picture is still up", || {
        !picture_is_up(rig) && playing(rig).is_none()
    });
}

// ---------------------------------------------------------------------------
// The tray's lines
// ---------------------------------------------------------------------------

/// The snapshot shows the interrupted mode, so for the tray its line is the one that runs.
#[test]
fn the_trays_line_of_the_interrupted_mode_ends_a_picture() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    play(&rig, SceneKind::Colour);

    rerun_tray_lighting(&rig.handle(), LightingModeKind::Ambilight);

    assert_all_given_back(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
}

/// With Hue alone nothing is lit yet, and the picture is over the screen already.
#[test]
fn the_trays_off_ends_a_picture_that_still_waits_for_the_bridge() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Solid, &["hue"]);
    choose(&rig, LightingModeKind::Off, &["hue"]);
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let started = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });

    run_tray_lighting(&rig.handle(), LightingModeKind::Off);

    wait_until("Hue is still wanted", || rig.hue.start_unwanted());
    gate.add_permits(1);
    let started = block_on(started).unwrap().unwrap();
    assert_eq!(started.status.code, "ON_SCREEN_NOT_OPEN");
    assert_all_given_back(&rig);
}

// ---------------------------------------------------------------------------
// The picture's window goes ahead of the lights
// ---------------------------------------------------------------------------

/// `end` takes the picture off the screen at once, and one pressed while Hue still stops goes on.
fn ends_at_once_and_leaves_the_next_one(end: impl Fn(&Rig)) {
    let rig = previewing_with_hue_to_open();
    play(&rig, SceneKind::Colour);
    assert!(rig.hue.streaming(), "setup: Hue is borrowed");
    let gate = rig.hue.hold_stops();
    let stops = rig.hue.stops_entered();

    end(&rig);

    wait_until("Hue was not asked to stop", || {
        rig.hue.stops_entered() > stops && rig.hue.streaming()
    });
    assert!(!picture_is_up(&rig), "it waits for the bridge");
    assert_eq!(playing(&rig), None);

    let next = spawn(start(&rig, SceneKind::Delay));
    wait_until("the next one has no window", || picture_is_up(&rig));
    rig.wait_in_the_queue(1);
    gate.add_permits(8);

    let next = block_on(next).unwrap().unwrap();
    assert_eq!(next.status.code, "ON_SCREEN_UPDATED", "{next:?}");
    rig.wait_for_rest();
    assert!(picture_is_up(&rig) && lit_by_a_picture(&rig));
    assert_eq!(playing(&rig), Some(SceneKind::Delay));
    // The stream it found up when it was pressed went with the one before.
    assert!(lights_hue(&rig), "it plays on a stream it does not use");
    block_on(stop_scene(rig.handle())).unwrap();
    assert_all_given_back(&rig);
}

#[test]
fn led_setup_takes_the_picture_off_the_screen_at_once() {
    ends_at_once_and_leaves_the_next_one(|rig| {
        let hold = |held| {
            crate::app_light::hold_app_lights(
                rig.handle(),
                held,
                crate::app_light::HoldReason::LedSetup,
            );
        };
        hold(true);
        hold(false);
    });
}

#[test]
fn a_picture_leaves_with_its_screen_at_once() {
    ends_at_once_and_leaves_the_next_one(screen_goes);
}

/// The choice waits for the bridge, and the picture was over the screen for as long.
#[test]
fn a_choice_takes_the_picture_off_the_screen_at_once() {
    type Press = fn(&Rig) -> JoinHandle<Result<ApplyOutputsResult, String>>;
    let presses: [Press; 3] = [
        |rig| press_mode(rig, LightingModeKind::Effect),
        |rig| {
            let app = rig.handle();
            let both = outputs_request(&["usb", "hue"]);
            spawn(async move { apply_outputs_with(&app, both).await })
        },
        |rig| {
            let app = rig.handle();
            spawn(async move { restart_hue_with(&app).await })
        },
    ];
    for press in presses {
        let rig = previewing();
        choose(&rig, LightingModeKind::Solid, &["usb", "hue"]);
        play(&rig, SceneKind::Colour);
        // The stream is lost, and the choice has to open another.
        rig.hue.stream_ends();
        let gate = rig.hue.hold_starts();
        let entered = rig.hue.starts_entered();

        let chosen = press(&rig);

        wait_until("Hue was not asked", || rig.hue.starts_entered() > entered);
        assert!(!picture_is_up(&rig) && playing(&rig).is_none());
        gate.add_permits(4);
        let chosen = block_on(chosen).unwrap().unwrap();
        assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
        wait_until("a picture has the lights", || given_back(&rig));
        assert_ne!(rig.running().kind, LightingModeKind::Off);
    }
}

/// A mode that runs on Hue goes on with the stream that is being opened for the picture it ends.
#[test]
fn a_mode_pressed_while_a_picture_opens_hue_takes_the_stream_over() {
    let rig = previewing_with_hue_to_open();
    let gate = rig.hue.hold_starts();
    let entered = rig.hue.starts_entered();
    let picture = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > entered
    });

    let mode = press_mode(&rig, LightingModeKind::Effect);

    wait_until("the picture waits for the bridge", || !picture_is_up(&rig));
    assert!(!rig.hue.start_unwanted(), "the mode needs it");
    gate.add_permits(1);
    block_on(picture).unwrap().unwrap();
    let mode = block_on(mode).unwrap().unwrap();
    assert_eq!(mode.status.code, "OUTPUTS_APPLIED", "{mode:?}");
    wait_until("the picture holds the stream", || given_back(&rig));
    assert_eq!(rig.hue.starts_entered(), entered + 1, "one stream for both");
    assert!(rig.hue.streaming() && lights_hue(&rig));
    assert_eq!(rig.running().kind, LightingModeKind::Effect);
    choose(&rig, LightingModeKind::Off, &["usb", "hue"]);
    assert!(!rig.hue.streaming());
}

/// What the choice asked for did not run, and the picture it ended is gone all the same.
#[test]
fn a_mode_that_is_refused_over_a_picture_leaves_the_interrupted_one() {
    let setup = || RigSetup {
        serial_connected: false,
        ..RigSetup::default()
    };
    for picture in [false, true] {
        let rig = previewing_on(setup());
        if picture {
            play(&rig, SceneKind::Colour);
        }
        // The strip is not there.
        for pressed in [LightingModeKind::Ambilight, LightingModeKind::Solid] {
            let refused = answer_to(&rig, pressed);
            assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
        }

        assert_all_given_back(&rig);
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        let state = rig.state();
        assert_eq!(state.outputs.intent().kind, LightingModeKind::Off);
        assert_eq!(state.snapshot.read().mode.kind, LightingModeKind::Off);
    }
}

/// Refused by the runtime itself, before what ran was touched: the picture's lights ran on with nobody
/// to end them, and every window read them as Ambilight.
#[test]
fn a_mode_the_gate_refuses_does_not_leave_the_pictures_lights_on() {
    for interrupted in [LightingModeKind::Off, LightingModeKind::Solid] {
        let rig = previewing();
        choose(&rig, interrupted, &["usb"]);
        play(&rig, SceneKind::Colour);
        // Unplugged, and nobody has said so yet.
        rig.set_serial_connected(false);

        let refused = answer_to(&rig, LightingModeKind::Effect);

        assert_eq!(refused.status.code, "OUTPUTS_REFUSED");
        assert_all_given_back(&rig);
        wait_until("its lights run on", || !rig.worker_running());
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        let state = rig.state();
        wait_until("the mode that did not come back is still wanted", || {
            state.outputs.intent().kind == LightingModeKind::Off
        });
        let shown = rig.published();
        let ambilight = |shown: &serde_json::Value| shown["mode"]["kind"] == "ambilight";
        assert!(!shown.iter().any(ambilight), "{shown:?}");
    }
}

/// The same press while it is only on its way: the tray and the main window ask the session.
#[test]
fn a_picture_is_said_from_its_press_to_its_end() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    let session = preview(&rig);
    let starting = || {
        let session = preview(&rig).session();
        matches!(session, OnScreenSession::Open { starting: true, .. })
    };
    assert!(!starting());
    let building = block_on(session.hold_scene_build_for_test());
    let picture = spawn(start(&rig, SceneKind::Colour));
    wait_until("nothing says that a picture comes", starting);

    rerun_tray_lighting(&rig.handle(), LightingModeKind::Solid);

    wait_until("the tray's item ended nothing", || !starting());
    drop(building);
    let picture = block_on(picture).unwrap().unwrap();
    assert_eq!(picture.status.code, "ON_SCREEN_NOT_OPEN");
    assert_all_given_back(&rig);
    assert!(!starting());
    // One that cannot light anything is over too.
    rig.set_serial_connected(false);
    let picture = block_on(start(&rig, SceneKind::Colour)).unwrap();
    assert_eq!(picture.status.code, "ON_SCREEN_NO_OUTPUT");
    assert!(!starting());
}

// ---------------------------------------------------------------------------
// The last press has the lights
// ---------------------------------------------------------------------------

#[test]
fn a_test_pressed_while_a_picture_waits_for_hue_is_not_ended_by_it() {
    let rig = previewing_with_hue_to_open();
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let picture = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });

    let test = press_test(&rig);
    gate.add_permits(1);

    let test = block_on(test).unwrap().unwrap();
    assert_eq!(test.status.code, "LED_TEST_PATTERN_STARTED");
    block_on(picture).unwrap().unwrap();
    assert!(rig.state().test_pattern_active(), "the picture ended it");
    assert!(rig.state().snapshot.read().ended_test_run < test.run_id.unwrap());
    assert_all_given_back(&rig);
}

#[test]
fn a_mode_pressed_while_the_picture_comes_up_keeps_the_lights() {
    for pressed in [LightingModeKind::Off, LightingModeKind::Effect] {
        let rig = previewing();
        choose(&rig, LightingModeKind::Solid, &["usb"]);
        let session = preview(&rig);
        let building = block_on(session.hold_scene_build_for_test());
        let picture = spawn(start(&rig, SceneKind::Colour));
        wait_until("it was not pressed", || session.has_scene());

        let chosen = block_on(press_mode(&rig, pressed)).unwrap().unwrap();
        assert_eq!(chosen.status.code, "OUTPUTS_APPLIED");
        drop(building);

        let picture = block_on(picture).unwrap().unwrap();
        assert_eq!(picture.status.code, "ON_SCREEN_NOT_OPEN");
        assert_eq!(rig.running().kind, pressed);
        assert_all_given_back(&rig);
    }
}

/// The mode ends the picture that plays, not the one pressed after it.
#[test]
fn a_picture_pressed_after_a_mode_that_still_waits_plays_over_it() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Solid, &["usb"]);
    play(&rig, SceneKind::Colour);
    let state = rig.state();
    let turn = state.hold_transition_for_tests();
    let mode = press_mode(&rig, LightingModeKind::Effect);
    rig.wait_in_the_queue(1);
    // The choice takes the session along, and a picture is pressed in the next one.
    wait_until("its session is over", || !preview(&rig).is_on());
    let picture = spawn(start(&rig, SceneKind::Delay));
    rig.wait_in_the_queue(2);

    drop(turn);

    block_on(mode).unwrap().unwrap();
    let picture = block_on(picture).unwrap().unwrap();
    assert_eq!(picture.status.code, "ON_SCREEN_UPDATED", "{picture:?}");
    assert_eq!(playing(&rig), Some(SceneKind::Delay));
    assert!(picture_is_up(&rig) && lit_by_a_picture(&rig));
    block_on(stop_scene(rig.handle())).unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Effect);
}

// ---------------------------------------------------------------------------
// A bridge that is still being asked
// ---------------------------------------------------------------------------

#[test]
fn a_stop_gives_the_strip_back_before_the_bridge_has_answered() {
    let rig = previewing_with_hue_to_open();
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let picture = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });
    assert!(lit_by_a_picture(&rig), "setup: the strip shows the picture");

    let stop = spawn(stop_scene(rig.handle()));

    wait_until("the strip waits for the bridge", || !rig.worker_running());
    assert!(rig.hue.start_unwanted(), "the start goes on for nobody");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!picture_is_up(&rig));

    gate.add_permits(1);
    block_on(stop).unwrap().unwrap();
    block_on(picture).unwrap().unwrap();
    assert_all_given_back(&rig);
}

/// Such a start holds the lights it read, or switched on, for the stop that follows.
#[test]
fn a_hue_start_cut_short_by_a_stop_is_still_handed_back() {
    let rig = previewing_with_hue_to_open();
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let picture = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });
    let stop = spawn(stop_scene(rig.handle()));
    wait_until("the start goes on for nobody", || rig.hue.start_unwanted());

    gate.add_permits(1);

    block_on(stop).unwrap().unwrap();
    block_on(picture).unwrap().unwrap();
    wait_until("Hue keeps what the start held", || {
        !rig.hue.runtime_active()
    });
}

/// A choice that comes as the start answers is seen or it is not. Seen by one question and not by the
/// other, the start that goes on trying was left to nobody, and Hue came up later under an app that says
/// Off.
#[test]
fn a_hue_start_that_goes_on_trying_is_stopped_whenever_a_choice_comes() {
    let rig = previewing_with_hue_to_open();
    rig.hue.script_starts(&["TRANSIENT_RETRY_SCHEDULED"]);
    let app = rig.handle();
    let (asked, hue) = (app.clone(), Arc::clone(&rig.hue));
    let chosen = Arc::new(Mutex::new(None));
    let switched = Arc::clone(&chosen);
    // The first question after the start has answered: the strip alone is chosen while it is asked.
    let wanted = move || {
        if hue.runtime_active() && switched.lock().unwrap().is_none() {
            let app = asked.clone();
            let choice =
                spawn(async move { apply_outputs_with(&app, outputs_request(&["usb"])).await });
            switched.lock().unwrap().replace(choice);
            let runtime = asked.state::<LightingRuntimeState>();
            wait_until("the choice arrived", || {
                runtime.outputs.intent().targets == [OutputTarget::Usb].into()
            });
        }
        true
    };

    block_on(borrow_hue_for_picture(&app, 1, latest_choice(&app), wanted));

    let choice = chosen.lock().unwrap().take().expect("it was asked");
    block_on(choice).unwrap().unwrap();
    block_on(return_hue_from_pictures(&app, 1));
    assert!(!rig.hue.runtime_active(), "it goes on trying for nobody");
}

/// The lights follow the screen already, whatever is on it.
#[test]
fn the_next_picture_shows_before_the_bridge_has_answered() {
    let rig = previewing_with_hue_to_open();
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let first = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });
    wait_until("the first one does not show", || {
        playing(&rig) == Some(SceneKind::Colour)
    });

    let second = spawn(start(&rig, SceneKind::Delay));

    wait_until("the second one waits for the bridge", || {
        playing(&rig) == Some(SceneKind::Delay)
    });
    assert!(
        !rig.hue.start_unwanted(),
        "it is the stream the second one needs"
    );
    gate.add_permits(1);
    block_on(first).unwrap().unwrap();
    let second = block_on(second).unwrap().unwrap();
    assert_eq!(second.status.code, "ON_SCREEN_UPDATED", "{second:?}");
    assert_eq!(playing(&rig), Some(SceneKind::Delay));
    assert_eq!(rig.hue.starts_entered(), opened + 1, "one stream for both");
    block_on(stop_scene(rig.handle())).unwrap();
    assert_all_given_back(&rig);
}

/// The stop had the strip dark already; the picture after it is a new one.
#[test]
fn a_picture_pressed_after_a_stop_that_met_a_slow_bridge_plays() {
    let rig = previewing_with_hue_to_open();
    let gate = rig.hue.hold_starts();
    let opened = rig.hue.starts_entered();
    let first = spawn(start(&rig, SceneKind::Colour));
    wait_until("the start reached Hue", || {
        rig.hue.starts_entered() > opened
    });
    let stop = spawn(stop_scene(rig.handle()));
    wait_until("the strip waits for the bridge", || !rig.worker_running());
    let second = spawn(start(&rig, SceneKind::Delay));
    wait_until("the second one has no window", || picture_is_up(&rig));

    gate.add_permits(4);

    block_on(first).unwrap().unwrap();
    block_on(stop).unwrap().unwrap();
    let second = block_on(second).unwrap().unwrap();
    assert_eq!(second.status.code, "ON_SCREEN_UPDATED", "{second:?}");
    rig.wait_for_rest();
    assert_eq!(playing(&rig), Some(SceneKind::Delay));
    assert!(picture_is_up(&rig) && lit_by_a_picture(&rig));
    assert!(rig.hue.streaming(), "the stop took the second one's stream");
    block_on(stop_scene(rig.handle())).unwrap();
    assert_all_given_back(&rig);
}

/// The stop finds the next picture lit on the stream it is to hand back, and that one is no mode.
#[test]
fn a_picture_that_starts_ahead_of_the_last_ones_end_owes_its_stream() {
    let rig = previewing_with_hue_to_open();
    play(&rig, SceneKind::Colour);
    assert!(rig.hue.streaming(), "setup: the first one opened it");
    let state = rig.state();
    let turn = state.hold_transition_for_tests();
    let stop = spawn(stop_scene(rig.handle()));
    rig.wait_in_the_queue(1);
    let second = spawn(start(&rig, SceneKind::Delay));
    rig.wait_in_the_queue(2);

    drop(turn);

    block_on(stop).unwrap().unwrap();
    let second = block_on(second).unwrap().unwrap();
    assert_eq!(second.status.code, "ON_SCREEN_UPDATED", "{second:?}");
    rig.wait_for_rest();
    assert!(lit_by_a_picture(&rig) && lights_hue(&rig));
    block_on(stop_scene(rig.handle())).unwrap();
    assert_all_given_back(&rig);
}

// ---------------------------------------------------------------------------
// An output that is switched while a picture plays
// ---------------------------------------------------------------------------

pub(super) fn choose_outputs(rig: &Rig, targets: &[&str]) {
    let request = outputs_request(targets);
    let chosen = block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    assert_eq!(chosen.status.code, "OUTPUTS_APPLIED", "{chosen:?}");
}

pub(crate) fn strip_is_dark(rig: &Rig) -> bool {
    rig.log
        .packets()
        .last()
        .is_some_and(|(_, packet)| packet.iter().skip(5).take(3).all(|byte| *byte == 0))
}

/// The app says Off, so the strip is not to stay on the picture's last frame.
#[test]
fn an_output_switched_under_a_picture_over_off_leaves_the_strip_dark() {
    let switches: [fn(&Rig); 3] = [
        |rig| choose_outputs(rig, &["usb"]),
        |rig| choose_outputs(rig, &["hue"]),
        |rig| {
            let trigger = HueRuntimeTriggerSource::DeviceSurface;
            block_on(release_hue_with(&rig.handle(), trigger)).unwrap();
        },
    ];
    for switch in switches {
        let rig = previewing_with_hue_to_open();
        play(&rig, SceneKind::Colour);
        wait_until("the strip is lit", || {
            !rig.log.packets().is_empty() && !strip_is_dark(&rig)
        });

        switch(&rig);

        assert_all_given_back(&rig);
        assert_eq!(rig.running().kind, LightingModeKind::Off);
        assert!(strip_is_dark(&rig), "it holds the picture's last frame");
    }
}

/// The strip is turned off in the very turn that moves the picture to Hue as well, after that start has
/// asked whether it is still wanted: the picture goes on to Hue alone, and what it lit before stayed lit.
#[test]
fn a_strip_the_picture_moves_away_from_goes_dark() {
    let rig = previewing_with_hue_to_open();
    let (app, state) = (rig.handle(), rig.app.handle().clone());
    let switched = Arc::new(Mutex::new(None));
    let chosen = Arc::clone(&switched);
    rig.app.manage(SceneStartProbe(Box::new(move |plays| {
        if !plays || chosen.lock().unwrap().is_some() {
            return;
        }
        let app = app.clone();
        let hue = outputs_request(&["hue"]);
        let choice = spawn(async move { apply_outputs_with(&app, hue).await });
        chosen.lock().unwrap().replace(choice);
        let runtime = state.state::<LightingRuntimeState>();
        wait_until("the choice arrived", || {
            runtime.outputs.intent().targets == [OutputTarget::Hue].into()
        });
    })));

    block_on(start(&rig, SceneKind::Colour)).unwrap();

    let choice = switched.lock().unwrap().take().expect("Hue joined");
    block_on(choice).unwrap().unwrap();
    assert_all_given_back(&rig);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(strip_is_dark(&rig), "it holds the picture's last frame");
}

/// Its next start had stopped what lit the strip before it failed.
#[test]
fn a_picture_that_cannot_go_on_leaves_the_strip_dark() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Off, &["usb"]);
    play(&rig, SceneKind::Colour);
    wait_until("the strip is lit", || {
        !rig.log.packets().is_empty() && !strip_is_dark(&rig)
    });
    rig.fail_capture(Some("AMBILIGHT_CAPTURE_PERMISSION_DENIED"));

    // It measures on a worker of its own, so the first one's goes.
    let next = block_on(start(&rig, SceneKind::Delay)).unwrap();

    assert_eq!(next.status.code, "ON_SCREEN_CAPTURE_DENIED");
    assert_all_given_back(&rig);
    assert!(strip_is_dark(&rig), "it holds the picture's last frame");
}

#[test]
fn an_output_switched_under_a_picture_over_off_switches_a_wled_device_off() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Off, &["usb", "hue"]);
    rig.set_serial_connected(false);
    rig.app
        .state::<LocalOutputRegistry>()
        .wled_bound(WledSinkConfig {
            ip: "127.0.0.1".parse().expect("loopback"),
            port: 9,
            led_count: 1,
            protocol: WledProtocol::Drgb,
        });
    play(&rig, SceneKind::Colour);
    rig.log.clear();

    choose_outputs(&rig, &["usb"]);

    let events = rig.log.events();
    assert!(events.contains(&"wled:off:127.0.0.1".into()), "{events:?}");
    assert_all_given_back(&rig);
}

// ---------------------------------------------------------------------------
// Where a lamp looks
// ---------------------------------------------------------------------------

/// The mode under it is Ambilight too, and goes on with what was let go and not with what was only dragged.
#[test]
fn a_look_moves_the_light_as_it_is_dragged_and_stays_once_it_is_kept() {
    let room = json!({ "roomMap": {
        "dimensions": { "widthMeters": 4, "depthMeters": 5, "heightMeters": 2.5 },
        "hueChannels": [{
            "channelIndex": 0, "channelId": 0, "entertainmentAreaId": "area-1", "x": 0.5, "y": 1, "z": 0.3
        }],
        "zones": []
    }});
    let rig = previewing_on(RigSetup {
        state: room,
        ..RigSetup::default()
    });
    choose(&rig, LightingModeKind::Ambilight, &["hue"]);
    let looks = || {
        let state = rig.state();
        let owner = state.runtime.lock().unwrap();
        let (_, room) = owner
            .room_geometry_live
            .as_ref()
            .expect("a worker runs")
            .snapshot();
        room.expect("placed").hue_placements()[0].look_at
    };
    let saved = || rig.saved("roomMap").unwrap()["hueChannels"][0]["lookAt"].clone();
    let drag = |dy: f32, keep| {
        let look = json!({ "channelIds": [0], "lookAt": { "dx": 0.0, "dy": dy }, "keep": keep });
        let asked = set_on_screen_look(rig.handle(), serde_json::from_value(look).unwrap());
        assert_eq!(block_on(asked).code, "ON_SCREEN_UPDATED");
        wait_until("the light followed", || {
            looks().map(|look| look.dy) == Some(dy)
        });
    };
    let set = Shown::Area {
        area_id: "area-1".into(),
        channel_id: 0,
        lamps: Vec::new(),
        lights: Vec::new(),
        picture: false,
    };

    for (kept, dragged) in [(None, -0.5), (Some(-0.25), 0.75)] {
        preview(&rig).open_shown_for_test(TV, "on-screen-area-1", set.clone());
        play(&rig, SceneKind::Screen);
        if let Some(dy) = kept {
            drag(dy, true);
        }
        drag(dragged, false);

        block_on(stop_scene(rig.handle())).unwrap();

        assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
        assert_eq!(looks().map(|look| look.dy), kept);
        assert_eq!(saved()["dy"].as_f64().map(|dy| dy as f32), kept);
    }
}

/// The slider of the main window, which is hidden behind the flash: the mode under it, the page and the file have
/// what was let go.
#[test]
fn a_delay_holds_the_lights_back_as_it_is_dragged_and_stays_once_it_is_kept() {
    let rig = previewing();
    choose(&rig, LightingModeKind::Ambilight, &["usb"]);
    let held = || {
        let state = rig.state();
        let owner = state.runtime.lock().unwrap();
        let live = owner.ambilight_live.as_ref().expect("a worker runs");
        live.read_output_delay().as_millis()
    };
    let shown = || {
        rig.state()
            .snapshot
            .read()
            .mode
            .ambilight
            .unwrap()
            .output_delay_ms
    };
    let drag = |delay_ms, keep| {
        let payload = SetOnScreenDelayPayload { delay_ms, keep };
        block_on(set_on_screen_delay(rig.handle(), payload)).code
    };
    preview(&rig).close_for_test();
    assert_eq!(drag(90, true), "ON_SCREEN_NOT_OPEN");

    for (kept, dragged) in [(120, 40), (0, 200)] {
        play(&rig, SceneKind::Delay);
        assert_eq!(drag(kept, true), "ON_SCREEN_UPDATED");
        wait_until("the lights follow", || held() == u128::from(kept));
        assert_eq!(drag(dragged, false), "ON_SCREEN_UPDATED");
        wait_until("the lights follow", || held() == u128::from(dragged));

        block_on(stop_scene(rig.handle())).unwrap();

        assert_eq!(held(), u128::from(kept));
        assert_eq!(shown(), Some(kept));
        let saved = rig.saved("lightingMode").unwrap();
        assert_eq!(saved["ambilight"]["outputDelayMs"], json!(kept));
        play(&rig, SceneKind::Delay);
        assert_eq!(held(), u128::from(kept), "it is tried with what is set");
        block_on(stop_scene(rig.handle())).unwrap();
    }
}

/// A start holds the lights for as long as a bridge or a capture takes. The overlay goes before it is through, with the
/// last drag saved.
#[test]
fn a_look_is_saved_and_the_overlay_gone_while_the_lights_are_busy() {
    let room = json!({ "roomMap": { "zones": [], "hueChannels": [{
        "channelIndex": 0, "channelId": 0, "entertainmentAreaId": "area-1", "x": 0.5, "y": 1, "z": 0.3
    }] } });
    let rig = previewing_on(RigSetup {
        state: room,
        ..RigSetup::default()
    });
    let area = Shown::Area {
        area_id: "area-1".into(),
        channel_id: 0,
        lamps: Vec::new(),
        lights: Vec::new(),
        picture: false,
    };
    preview(&rig).open_shown_for_test(TV, "on-screen-area-1", area);
    play(&rig, SceneKind::Screen);
    let state = rig.state();
    let busy = state.runtime.lock().unwrap();

    let look = json!({ "channelIds": [0], "lookAt": { "dx": 0.0, "dy": -0.25 }, "keep": true });
    let kept = set_on_screen_look(rig.handle(), serde_json::from_value(look).unwrap());
    let told = block_on(async { tokio::time::timeout(Duration::from_secs(5), kept).await });
    assert_eq!(
        told.expect("it waited for the lights").code,
        "ON_SCREEN_UPDATED"
    );
    assert_eq!(
        rig.saved("roomMap").unwrap()["hueChannels"][0]["lookAt"]["dy"],
        json!(-0.25)
    );
    let closed = spawn(stop_scene(rig.handle()));
    wait_until("the overlay is gone", || !preview(&rig).is_on());

    drop(busy);
    block_on(closed).unwrap().unwrap();
    assert!(!lit_by_a_picture(&rig));
}

/// The mode under what is set on the screen can have lights in colours of their own.
#[test]
fn painted_lights_come_back_after_a_picture() {
    let rig = previewing();
    let painted = json!({ "kind": "solid", "solid": { "r": 0, "g": 9, "b": 0, "brightness": 1.0,
        "painted": { "desk": [{ "from": 0, "to": 10000, "r": 255, "g": 0, "b": 0 }] } } });
    let request = ApplyOutputsRequest {
        mode: Some(serde_json::from_value(painted).unwrap()),
        ..mode_request(LightingModeKind::Solid)
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
    let own = || json!(rig.running().solid.and_then(|solid| solid.painted));
    let before = own();
    assert_eq!(before["desk"][0]["r"], json!(255));
    play(&rig, SceneKind::Screen);
    block_on(stop_scene(rig.handle())).unwrap();
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    assert_eq!(own(), before);
}

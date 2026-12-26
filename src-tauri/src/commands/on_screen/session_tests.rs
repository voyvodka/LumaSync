use serde_json::json;
use tauri::ipc::Channel;
use tauri::test::{mock_app, MockRuntime};
use tauri::{App, WebviewWindowBuilder};

use super::*;
use crate::commands::displays::{CaptureDisplayState, CaptureDisplayStatus};

const AREA: &str = "on-screen-area-1";

fn app() -> App<MockRuntime> {
    let app = mock_app();
    app.manage(OnScreenState::default());
    app
}

fn window(app: &App<MockRuntime>, label: &str) {
    WebviewWindowBuilder::new(app, label, Default::default())
        .build()
        .expect("the mock window builds");
}

fn seen(displays: &[(&str, u32)], light: Option<&str>) -> DisplaySnapshot {
    let displays = displays.iter().map(|&(id, width)| DisplayInfoPayload {
        width,
        ..test_display(id)
    });
    DisplaySnapshot {
        revision: 1,
        displays: displays.collect(),
        capture: CaptureDisplayStatus {
            state: CaptureDisplayState::Chosen,
            display_id: light.map(str::to_string),
            name: None,
            width: None,
            height: None,
        },
        save_failed: false,
    }
}

#[test]
fn the_colours_flow_from_the_overlays_ask_to_the_end_of_its_session() {
    let app = app();
    let state = app.state::<OnScreenState>();
    let ask = || state.subscribe(AREA, Channel::new(|_| Ok(())));
    assert!(!ask(), "nothing is open");
    state.open_for_test("display-1", AREA);
    assert!(
        !state.lamp_gate().is_open(),
        "an overlay that has not asked"
    );
    assert!(ask());
    assert!(state.lamp_gate().is_open() && state.feed.has_subscriber());

    end_session(app.handle(), EndedBy::Done);
    assert!(!state.lamp_gate().is_open() && !state.feed.has_subscriber());
}

/// The overlay takes every click and has no title bar: a survivor could not be dismissed.
#[test]
fn ending_keeps_the_sessions_overlay_for_the_next_one_and_clears_every_other() {
    let app = app();
    let state = app.state::<OnScreenState>();
    for label in [
        AREA,
        "on-screen-area-0",
        "on-screen-picture-0",
        "calibration-overlay-0",
    ] {
        window(&app, label);
    }
    state.open_for_test("display-1", AREA);

    let ended = end_session(app.handle(), EndedBy::Done);

    assert_eq!(ended.status.code, ON_SCREEN_CLOSED);
    let there = |label: &str| app.get_webview_window(label).is_some();
    assert!(there(AREA) && there("calibration-overlay-0"));
    // The mock's registry lets them go later, so what is swept is counted.
    let kept = AREA.to_string();
    assert_eq!(destroy_strays(app.handle(), [Some(&kept), None]).0, 2);
    assert_eq!(state.lock().idle.as_deref(), Some(AREA));
}

/// The first reason counts: a second end finds nothing to have ended.
#[test]
fn a_session_says_why_it_ended() {
    let app = app();
    let state = app.state::<OnScreenState>();
    state.open_for_test("display-1", AREA);
    end_session(app.handle(), EndedBy::LedSetup);
    let again = end_session(app.handle(), EndedBy::Done);
    assert_eq!(again.status.code, ON_SCREEN_NOT_OPEN);
    let closed = json!(state.session());
    assert_eq!(closed, json!({ "state": "closed", "endedBy": "ledSetup" }));
}

#[test]
fn an_end_arriving_mid_open_is_left_to_the_open() {
    let app = app();
    let state = app.state::<OnScreenState>();
    state.lock().opening = true;
    end_session(app.handle(), EndedBy::ModeChosen);
    let number = state.next_number();
    let open = OpenSession::new(
        number,
        test_display("display-1"),
        AREA.into(),
        Shown::Delay,
        false,
    );
    assert_eq!(state.commit(open).1, Some(EndedBy::ModeChosen));
}

/// What ends late, a scene whose lights were slow to go, ends its own session and none opened since.
#[test]
fn the_end_of_one_session_leaves_the_next_one_open() {
    let app = app();
    let state = app.state::<OnScreenState>();
    state.open_for_test("display-1", AREA);
    let first = state.number();
    end_session(app.handle(), EndedBy::Done);
    state.open_for_test("display-1", "on-screen-area-2");
    end_session_of(app.handle(), first, EndedBy::ModeChosen);
    assert!(state.is_on());
    end_session_of(app.handle(), state.number(), EndedBy::ModeChosen);
    assert!(!state.is_on());
}

#[test]
fn a_session_goes_with_its_screen_and_ends_when_the_light_leaves_it() {
    let app = app();
    let state = app.state::<OnScreenState>();
    window(&app, AREA);
    state.open_for_test("display-1", AREA);

    follow_displays(
        app.handle(),
        &seen(&[("display-1", 1280)], Some("display-1")),
    );
    assert_eq!(state.scene_target().expect("open").display.width, 1280);

    let both = [("display-1", 1280), ("display-2", 1920)];
    follow_displays(app.handle(), &seen(&both, Some("display-2")));
    let closed = OnScreenSession::Closed {
        ended_by: Some(EndedBy::DisplayGone),
    };
    assert_eq!(state.session(), closed);

    state.open_for_test("display-1", AREA);
    follow_displays(app.handle(), &seen(&[], None));
    assert!(!state.is_on());
}

/// Every touch gives it the whole time again, and a page that never came is over the screen for a short one.
#[test]
fn a_session_nobody_touches_has_so_long_and_no_longer() {
    let app = app();
    let state = app.state::<OnScreenState>();
    state.open_for_test("display-1", AREA);
    let number = state.number().unwrap();
    let long_ago = Instant::now().checked_sub(UNTOUCHED).expect("a clock");
    let left = |state: &OnScreenState| state.left(number).expect("open");

    assert_eq!(left(&state).1, EndedBy::Failed, "its page has not asked");
    assert!(left(&state).0 <= PAGE_SILENT);
    state.with_open(|open| open.opened = long_ago);
    assert!(left(&state).0.is_zero());

    state.with_open(|open| {
        open.page_asked = true;
        open.touched = long_ago;
    });
    assert_eq!(left(&state), (Duration::ZERO, EndedBy::Untouched));
    assert!(state.touch());
    assert!(left(&state).0 > UNTOUCHED / 2);

    end_session(app.handle(), EndedBy::Done);
    assert!(state.left(number).is_none(), "nothing to watch any more");
}

/// Live looks lie over the room for as long as the session is open, and not into the next one.
#[test]
fn a_look_lasts_as_long_as_its_session() {
    let app = app();
    let state = app.state::<OnScreenState>();
    let up = Some(HueLookAt {
        dx: 0.0,
        dy: -0.5,
        reach: None,
    });
    assert!(!state.set_looks(&[3], up), "nothing is open");
    state.open_for_test("display-1", AREA);
    assert!(state.set_looks(&[3, 4], up));
    assert!(state.set_looks(&[4], None));
    assert_eq!(state.looks(), BTreeMap::from([(3, up), (4, None)]));
    state.drop_looks(&[4]);
    assert_eq!(state.looks(), BTreeMap::from([(3, up)]));
    end_session(app.handle(), EndedBy::Done);
    assert!(state.looks().is_empty());
}

#[test]
fn a_scene_whose_place_went_is_not_recorded_as_playing() {
    let state = OnScreenState::default();
    assert!(matches!(
        state.set_scene(1, SceneKind::Colour),
        SceneSet::Closed
    ));
    state.open_for_test("display-1", AREA);
    let press = state.press_start().unwrap();
    assert!(matches!(
        state.set_scene(press, SceneKind::Colour),
        SceneSet::Superseded
    ));
    assert!(state.adopt_scene_window(None));
    assert!(matches!(
        state.set_scene(press, SceneKind::Screen),
        SceneSet::Playing(_)
    ));
    assert!(state.has_scene() && !state.has_scene_window());
}

#[test]
fn the_last_press_wins_over_a_start_on_its_way() {
    let state = OnScreenState::default();
    assert_eq!(state.press_start(), None, "nothing is open");
    state.open_for_test("display-1", AREA);
    let first = state.press_start().unwrap();
    assert!(state.is_last_press(first));
    let second = state.press_start().unwrap();
    assert!(!state.is_last_press(first) && state.is_last_press(second));
    // The first one's failure takes nothing of the second's.
    assert!(state.abandon_scene(first).is_none());
    assert!(!state.scene_ended_since(second));
    state.end_scene();
    assert!(state.scene_ended_since(second));
}

/// The lights went to something else in the first scene's turn; one pressed since plays in its place.
#[test]
fn what_ends_late_leaves_the_scene_pressed_since() {
    let state = OnScreenState::default();
    state.open_for_test("display-1", AREA);
    let first = state.press_start().unwrap();
    state.adopt_scene_window(Some("on-screen-picture-1"));
    state.set_scene(first, SceneKind::Colour);
    let second = state.press_start().unwrap();
    assert!(state.supersede_scene(first).is_none());
    assert!(state.has_scene_window() && state.has_scene());
    let ended = state.supersede_scene(second).expect("its own");
    assert_eq!(ended.window.as_deref(), Some("on-screen-picture-1"));
    assert_eq!(ended.session, state.number());
}

fn area() -> Shown {
    Shown::Area {
        area_id: "one".into(),
        channel_id: 3,
        lamps: Vec::new(),
        lights: Vec::new(),
        picture: false,
    }
}

/// A lamp that does not light cannot be set, and the delay is measured at a strip as well. The strip shows the
/// scene while the bridge is still asked, and its health says all that time that nothing streams.
#[test]
fn a_bridge_that_is_gone_for_good_ends_what_needs_it() {
    let app = app();
    let state = app.state::<OnScreenState>();
    for (shown, ends) in [(Shown::Delay, false), (area(), true)] {
        state.open_shown_for_test("display-1", AREA, shown);
        state.play_scene_for_test(SceneKind::Screen);
        hue_is_gone(app.handle());
        assert!(state.is_on(), "the stream has not come up yet");
        state.hue_came_up();
        hue_is_gone(app.handle());
        assert_eq!(state.is_on(), !ends);
        end_session(app.handle(), EndedBy::Done);
    }
}

/// One waits for the lights and takes the newest along, however many moves come meanwhile; none goes before a scene has
/// them.
#[test]
fn a_drag_sends_one_at_a_time_to_the_lights() {
    let state = OnScreenState::default();
    state.open_shown_for_test("display-1", AREA, area());
    assert!(!state.ask_to_follow(), "nothing plays");
    state.play_scene_for_test(SceneKind::Screen);
    assert!(state.ask_to_follow());
    assert!(!state.ask_to_follow());
    state.follows_now();
    assert!(state.ask_to_follow());
}

/// An overlay that failed after its window was built is unseen, over the whole screen, and takes every click. The
/// picture window that is kept for the next scene stays.
#[test]
fn an_overlay_that_failed_leaves_no_window_behind() {
    let app = app();
    let picture = "on-screen-picture-1";
    window(&app, AREA);
    window(&app, picture);
    app.state::<OnScreenState>().set_idle_scene(picture.into());
    assert_eq!(sweep_failed_overlay(app.handle()), 1);
    assert!(app.get_webview_window(picture).is_some());
}

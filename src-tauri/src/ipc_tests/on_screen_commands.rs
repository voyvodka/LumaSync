//! LED test patterns and what is set on the screen, over IPC.
//!
//! #270 shipped because `apply_mode_change`'s return code and
//! `start_led_test_pattern`'s reading of it were each tested in isolation and
//! the seam between them was not: the retune added in #264 returned a code the
//! caller mapped to a runtime error, so every change to a running test reported
//! a failed start over a test that was lighting. These drive the whole command.
//!
//! A limit of the harness, found the hard way rather than assumed: `f64::NAN`
//! serialises to JSON `null`, so the non-finite arm of the brightness guard is
//! unreachable over IPC and only out-of-range values test it.

use serde_json::json;
use tauri::test::MockRuntime;
use tauri::{App, Manager, WebviewWindowBuilder};

use crate::commands::on_screen::session::{OnScreenLamp, Shown};
use crate::commands::on_screen::{end_session, EndedBy, OnScreenState, SceneKind};

use super::{assert_camel_case_keys, invoke, main_webview, mock_app, status_code};

fn app() -> App<MockRuntime> {
    mock_app(tauri::generate_handler![
        crate::commands::lighting_mode::led_test_pattern::start_led_test_pattern,
        crate::commands::lighting_mode::led_test_pattern::stop_led_test_pattern,
        crate::commands::on_screen::session::open_on_screen,
        crate::commands::on_screen::session::close_on_screen,
        crate::commands::on_screen::session::get_on_screen,
        crate::commands::on_screen::session::touch_on_screen,
        crate::commands::on_screen::delay::set_on_screen_delay,
        crate::commands::on_screen::looks::set_on_screen_look,
        crate::commands::on_screen::scene::set_on_screen_picture,
        crate::commands::on_screen::colours::subscribe_on_screen_colors
    ])
}

fn start(brightness: f64) -> serde_json::Value {
    json!({
        "payload": {
            "pattern": { "kind": "guide" },
            "brightness": brightness,
            "speed": "med",
            "targets": ["usb"]
        }
    })
}

/// Every arm of this command must ride a coded status, never a rejection —
/// `previewApi` degrades a throw to a synthesised runtime error, which would
/// hide whichever real code the backend meant to send.
#[test]
fn an_invalid_brightness_is_a_coded_refusal_not_a_rejection() {
    let app = app();
    let webview = main_webview(&app);

    for brightness in [-0.1, 1.5] {
        let response = invoke(&webview, "start_led_test_pattern", start(brightness))
            .expect("start_led_test_pattern must resolve, never reject");

        assert_eq!(status_code(&response), "LED_TEST_PATTERN_INVALID_PARAMS");
        assert_eq!(response["active"], json!(false));
    }
}

/// Slots 0..=2 are the three wire bytes of a pixel; anything past them names
/// a byte that does not exist.
#[test]
fn a_channel_probe_past_the_third_slot_is_a_coded_refusal() {
    let app = app();
    let webview = main_webview(&app);

    let response = invoke(
        &webview,
        "start_led_test_pattern",
        json!({
            "payload": {
                "pattern": { "kind": "channelProbe", "slot": 3 },
                "brightness": 0.5,
                "targets": ["usb"]
            }
        }),
    )
    .expect("start_led_test_pattern must resolve, never reject");

    assert_eq!(status_code(&response), "LED_TEST_PATTERN_INVALID_PARAMS");
    assert_eq!(response["active"], json!(false));
}

/// Stop is reached from the popup's close button and from a mode-strip
/// takeover, neither of which knows whether a pattern is actually running.
#[test]
fn stopping_a_test_that_never_started_still_resolves() {
    let app = app();
    let webview = main_webview(&app);

    let response = invoke(&webview, "stop_led_test_pattern", json!({}))
        .expect("stop_led_test_pattern must resolve, never reject");

    assert_eq!(status_code(&response), "LED_TEST_PATTERN_STOPPED");
    assert_camel_case_keys(&response);
}

fn overlay(app: &App<MockRuntime>) -> tauri::WebviewWindow<MockRuntime> {
    WebviewWindowBuilder::new(app, "on-screen-area-0", Default::default())
        .build()
        .expect("mock webview should build")
}

fn lamp() -> Shown {
    let light = json!({
        "channelId": 3, "lightKey": "a:0", "lightIds": ["a"],
        "positionX": 0.0, "positionY": 1.0, "positionZ": null, "fixture": "pendant"
    });
    Shown::Area {
        area_id: "area-1".into(),
        channel_id: 3,
        lamps: vec![OnScreenLamp {
            name: "Lamp".into(),
            channel_ids: vec![3],
        }],
        lights: vec![serde_json::from_value(light).unwrap()],
        picture: false,
    }
}

/// Closed from the overlay, Escape and the tray, none of which knows whether the
/// session is still open. An overlay with no session behind it is a stray, so its
/// close clears it rather than answering that nothing was open.
#[test]
fn closing_with_no_session_never_rejects() {
    let app = app();
    let webview = overlay(&app);

    let closed = invoke(&webview, "close_on_screen", json!({})).expect("close must resolve");
    assert_eq!(status_code(&closed), "ON_SCREEN_CLOSED");
    assert_eq!(
        closed["session"],
        json!({ "state": "closed", "endedBy": null })
    );

    let main = main_webview(&app);
    let read = invoke(&main, "get_on_screen", json!({})).expect("read must resolve");
    assert_eq!(read, json!({ "state": "closed", "endedBy": null }));
}

/// Told as the TS union has it, and closed with the reason why.
#[test]
fn the_session_is_read_as_it_is_and_says_why_it_ended() {
    let app = app();
    let main = main_webview(&app);
    let state = app.state::<OnScreenState>();
    state.open_shown_for_test("display-1", "on-screen-area-1", lamp());

    let read = invoke(&main, "get_on_screen", json!({})).expect("read must resolve");
    assert_camel_case_keys(&read);
    let whole = json!({ "x": 0.0, "y": 0.0, "width": 1.0, "height": 1.0 });
    let expected = |picture: bool| {
        json!({
            "state": "open",
            "displayId": "display-1",
            "starting": false,
            "content": whole,
            "show": "area",
            "areaId": "area-1",
            "channelId": 3,
            "lamps": [{ "name": "Lamp", "channelIds": [3] }],
            "lights": [{
                "channelId": 3, "lightKey": "a:0", "lightIds": ["a"],
                "positionX": 0.0, "positionY": 1.0, "positionZ": null, "fixture": "pendant"
            }],
            "picture": picture,
        })
    };
    assert_eq!(read, expected(false));
    state.play_scene_for_test(SceneKind::Colour);
    let read = invoke(&main, "get_on_screen", json!({})).expect("read must resolve");
    assert_eq!(read, expected(true));

    end_session(app.handle(), EndedBy::ModeChosen);
    let read = invoke(&main, "get_on_screen", json!({})).expect("read must resolve");
    assert_eq!(read, json!({ "state": "closed", "endedBy": "modeChosen" }));

    state.open_for_test("display-1", "on-screen-area-1");
    let read = invoke(&main, "get_on_screen", json!({})).expect("read must resolve");
    assert_eq!(read["show"], json!("delay"));
}

/// Only the open session's own overlay may take the colours: one left from an
/// earlier session is told nothing is open.
#[test]
fn only_the_sessions_overlay_subscribes() {
    let app = app();
    let webview = overlay(&app);
    let channel = json!({ "onFrame": "__CHANNEL__:7" });
    let ask = || {
        let answer = invoke(&webview, "subscribe_on_screen_colors", channel.clone());
        answer.expect("subscribe must resolve")["code"].clone()
    };
    assert_eq!(ask(), "ON_SCREEN_NOT_OPEN");
    let state = app.state::<OnScreenState>();
    state.open_for_test("display-1", "on-screen-area-9");
    assert_eq!(ask(), "ON_SCREEN_NOT_OPEN");
    state.open_for_test("display-1", "on-screen-area-0");
    assert_eq!(ask(), "ON_SCREEN_SUBSCRIBED");
}

/// The overlay's controls are reached from one that may outlive its session;
/// each answers a code, never a rejection.
#[test]
fn the_overlays_controls_with_no_session_never_reject() {
    let app = app();
    let webview = overlay(&app);

    let look = json!({ "payload": { "channelIds": [3], "lookAt": { "dx": 0.1, "dy": 0.0 }, "keep": true } });
    let told = invoke(&webview, "set_on_screen_look", look).expect("a look must resolve");
    assert_eq!(told["code"], "ON_SCREEN_NOT_OPEN");

    let delay = json!({ "payload": { "delayMs": 120, "keep": true } });
    let told = invoke(&webview, "set_on_screen_delay", delay).expect("a delay must resolve");
    assert_eq!(told["code"], "ON_SCREEN_NOT_OPEN");

    let picture = invoke(
        &webview,
        "set_on_screen_picture",
        json!({ "scene": "spiral" }),
    );
    let picture = picture.expect("the picture must resolve");
    assert_eq!(status_code(&picture), "ON_SCREEN_NOT_OPEN");

    invoke(&webview, "touch_on_screen", json!({})).expect("a touch must resolve");
}

/// A press while it is open goes on with the other lamp and builds nothing.
#[test]
fn another_lamp_takes_the_open_session_over() {
    let app = app();
    let main = main_webview(&app);
    let state = app.state::<OnScreenState>();
    state.open_shown_for_test("display-1", "on-screen-area-1", lamp());
    let payload = json!({ "payload": {
        "show": "area", "areaId": "area-1", "channelId": 7, "lamps": [], "lights": []
    }});
    let opened = invoke(&main, "open_on_screen", payload).expect("open must resolve");
    if cfg!(target_os = "linux") {
        assert_eq!(status_code(&opened), "ON_SCREEN_UNSUPPORTED");
        return;
    }
    assert_eq!(status_code(&opened), "ON_SCREEN_UPDATED");
    assert_eq!(opened["session"]["channelId"], json!(7));
}

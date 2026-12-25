//! A test that names the lights it borrows.

use serde_json::{json, Value};
use tauri::async_runtime::block_on;
use tauri::Manager;

use super::run_tests::{choose, says, strip, two_strips, wait_until, Ports, SECOND};
use super::tests::wled_at;
use crate::commands::lighting_mode::outputs::{output_connected, ConnectedBy};
use crate::commands::lighting_mode::{
    start_led_test_pattern, stop_led_test_pattern, LightingModeKind, Rig, TEST_PORT,
};
use crate::commands::local_outputs::{LocalOutputRegistry, UsbOutputPlan};

const GREEN: [u8; 3] = [0, 255, 0];

/// A green test with what `more` adds to it. `code details`.
fn test(rig: &Rig, more: Value) -> String {
    let mut payload = json!({
        "pattern": { "kind": "solid", "r": GREEN[0], "g": GREEN[1], "b": GREEN[2] },
        "brightness": 1.0,
    });
    for (key, value) in more.as_object().unwrap() {
        payload[key] = value.clone();
    }
    let payload = serde_json::from_value(payload).unwrap();
    let answer = block_on(start_led_test_pattern(rig.handle(), payload)).unwrap();
    let details = answer.status.details.unwrap_or_default();
    format!("{} {details}", answer.status.code)
        .trim_end()
        .to_string()
}

fn stop(rig: &Rig) {
    block_on(stop_led_test_pattern(rig.handle())).unwrap();
}

fn green(ports: &Ports, port: &str) -> bool {
    let shown = ports.shown(port);
    !shown.is_empty() && shown.chunks(3).all(|led| led == GREEN)
}

#[test]
fn the_named_strip_is_lit_and_the_other_is_held_dark_and_comes_back() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    assert!(ports.lit(TEST_PORT) && ports.lit(SECOND));

    assert_eq!(
        test(&rig, json!({ "lights": ["shelf"] })),
        "LED_TEST_PATTERN_STARTED"
    );
    assert!(green(&ports, SECOND));
    assert!(!ports.lit(TEST_PORT), "the other strip stayed lit");
    // Held, not let go of: a reopen would reset its board.
    assert!(rig.state().holds_port(TEST_PORT));
    assert_eq!(says(&rig), ["desk: ready", "shelf: lit"]);

    stop(&rig);
    wait_until("both came back", || {
        ports.lit(TEST_PORT) && !green(&ports, SECOND)
    });
    assert_eq!(says(&rig), ["desk: lit", "shelf: lit"]);
}

#[test]
fn several_named_strips_are_lit_together_and_each_with_its_own_layout() {
    let (rig, ports) = two_strips();
    let mut short = strip("shelf", SECOND);
    short["layout"] = layout(20);
    rig.seed(json!({ "ledStrips": [strip("desk", TEST_PORT), short] }));

    assert_eq!(
        test(&rig, json!({ "lights": ["shelf", "desk"] })),
        "LED_TEST_PATTERN_STARTED"
    );
    assert!(green(&ports, TEST_PORT) && green(&ports, SECOND));
    assert_eq!(ports.shown(SECOND).len(), 20 * 3);
    assert_eq!(ports.shown(TEST_PORT).len(), 59 * 3);
}

fn layout(leds: u16) -> Value {
    json!({
        "counts": { "top": leds, "right": 0, "bottom": 0, "left": 0 },
        "bottomMissing": 0,
        "cornerOwnership": "horizontal",
        "visualPreset": "subtle",
        "startAnchor": "top-start",
        "direction": "cw",
        "totalLeds": leds,
    })
}

/// It took the first strip's, which has another length and can have another protocol.
#[test]
fn a_named_strip_never_borrows_another_strips_setup() {
    let (rig, ports) = two_strips();
    let mut bare = strip("shelf", SECOND);
    bare["layout"] = Value::Null;
    let mut desk = strip("desk", TEST_PORT);
    desk["hardware"] = json!({ "firmwareProfile": "adalight", "colorOrder": "bgr" });
    rig.seed(json!({ "ledStrips": [desk, bare] }));

    let refused = "LED_TEST_PATTERN_NO_CALIBRATION";
    assert_eq!(test(&rig, json!({ "lights": ["shelf"] })), refused);
    // As the editor sends it for a strip that was not saved yet.
    let drawn = json!({ "lights": ["shelf"], "ledCalibration": layout(12) });
    assert_eq!(test(&rig, drawn), "LED_TEST_PATTERN_STARTED");
    assert!(green(&ports, SECOND));
    assert_eq!(ports.shown(SECOND).len(), 12 * 3);
    assert!(ports.shown(TEST_PORT).is_empty());
}

/// A test that names it alone runs on the screen, as with nothing connected.
#[test]
fn a_strip_that_is_switched_off_is_not_lit_by_a_test_that_names_it() {
    let (rig, ports) = two_strips();
    let mut off = strip("shelf", SECOND);
    off["enabled"] = json!(false);
    rig.seed(json!({ "ledStrips": [strip("desk", TEST_PORT), off] }));
    test(&rig, json!({ "lights": ["desk", "shelf"] }));
    assert!(green(&ports, TEST_PORT));
    stop(&rig);
    assert_eq!(
        test(&rig, json!({ "lights": ["shelf"] })),
        "LED_TEST_PATTERN_PREVIEW_ONLY"
    );
    assert!(!ports.lit(TEST_PORT) && ports.taken(SECOND).is_empty());
}

#[test]
fn an_unplugged_strip_is_tested_on_the_screen_alone_and_lights_no_other() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    rig.app
        .state::<LocalOutputRegistry>()
        .serial_disconnected(SECOND);

    assert_eq!(
        test(&rig, json!({ "lights": ["shelf"] })),
        "LED_TEST_PATTERN_PREVIEW_ONLY"
    );
    assert!(!ports.lit(TEST_PORT), "the strip nobody named is lit");
    stop(&rig);
    wait_until("the mode came back", || ports.lit(TEST_PORT));
}

#[test]
fn the_strips_are_dark_under_a_test_of_a_wled_device() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    let mut panel = strip("panel", "");
    panel["transport"] = json!({ "kind": "wled", "sink": { "ip": "127.0.0.1" } });
    rig.seed(json!({
        "ledStrips": [strip("desk", TEST_PORT), strip("shelf", SECOND), panel],
    }));
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.wled_bound(wled_at("127.0.0.1", 59));

    assert_eq!(
        test(&rig, json!({ "lights": ["panel"] })),
        "LED_TEST_PATTERN_STARTED"
    );
    assert!(!ports.lit(TEST_PORT) && !ports.lit(SECOND));
    assert_eq!(says(&rig), ["desk: ready", "shelf: ready", "panel: lit"]);
}

#[test]
fn a_test_that_names_nothing_or_a_stranger_is_refused_and_leaves_the_mode() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    for (lights, details) in [(json!([]), ""), (json!(["shelf", "attic"]), " attic")] {
        assert_eq!(
            test(&rig, json!({ "lights": lights })),
            format!("LED_TEST_PATTERN_INVALID_PARAMS{details}")
        );
    }
    assert!(ports.lit(TEST_PORT) && !rig.state().test_pattern_active());
}

/// Whoever reads the running strips compares them with the ones a mode would have.
#[test]
fn a_strip_that_connects_does_not_end_a_test_of_another() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    test(&rig, json!({ "lights": ["shelf"] }));
    let desk = UsbOutputPlan::Serial(TEST_PORT.to_string());
    output_connected(&rig.handle(), &desk, ConnectedBy::User);
    std::thread::sleep(std::time::Duration::from_millis(300));
    assert!(rig.state().test_pattern_active());
    assert!(green(&ports, SECOND) && !ports.lit(TEST_PORT));
}

/// Hue's channels are sampled from the frame the saved layout sizes, as in a test of the `hue` output.
#[test]
fn a_test_of_hue_alone_is_sized_by_the_saved_layout() {
    let (rig, ports) = two_strips();
    let of_the_output = test(&rig, json!({ "targets": ["hue"] }));
    stop(&rig);
    assert_eq!(test(&rig, json!({ "lights": ["hue"] })), of_the_output);
    assert_eq!(of_the_output, "LED_TEST_PATTERN_PREVIEW_ONLY");
    assert!(!ports.lit(TEST_PORT) && !ports.lit(SECOND));
}

/// It was dropped, and the saved one tested, when Hue was named first.
#[test]
fn an_unsaved_layout_is_the_first_strips_wherever_hue_is_named() {
    for lights in [json!(["hue", "desk"]), json!(["desk", "hue"])] {
        let (rig, ports) = two_strips();
        let drawn = json!({ "lights": lights, "ledCalibration": layout(12) });
        assert_eq!(test(&rig, drawn), "LED_TEST_PATTERN_STARTED");
        assert_eq!(ports.shown(TEST_PORT).len(), 12 * 3, "{lights}");
    }
}

/// The probe asks which colour the first slot is, whatever order is saved.
#[test]
fn a_channel_probe_reorders_no_named_strip() {
    let (rig, ports) = two_strips();
    let strips = [("desk", TEST_PORT), ("shelf", SECOND)].map(|(id, port)| {
        let mut strip = strip(id, port);
        strip["hardware"] = json!({ "colorOrder": "brg" });
        strip
    });
    rig.seed(json!({ "ledStrips": strips }));
    let probe = json!({
        "pattern": { "kind": "channelProbe", "slot": 0 },
        "lights": ["desk", "shelf"],
    });
    assert_eq!(test(&rig, probe), "LED_TEST_PATTERN_STARTED");
    for port in [TEST_PORT, SECOND] {
        assert_eq!(ports.shown(port)[..3], [255, 0, 0], "{port}");
    }
}

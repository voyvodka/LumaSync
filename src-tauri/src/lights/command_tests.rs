//! The commands of one light, over the real store and the real transaction with fake ports.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::{json, Map, Value};
use serialport::{SerialPortInfo, SerialPortType, UsbPortInfo};
use tauri::async_runtime::block_on;
use tauri::{Listener, Manager};

use super::change::{update_in, Refusal};
use super::commands::{blink_light, forget_light, retry_light, retry_with, update_light};
use super::list::{note_hue_health, snapshot, LightsState};
use super::run_tests::{choose, rig_with, says, strip, two_strips, SECOND};
use super::tests::{answer, listed, wled_at};
use super::wire::LightCommandResult;
use crate::commands::device_connection::{Listening, SerialPortAccess, SerialPortIo, SettledPort};
use crate::commands::device_handshake::SerialRoundTrip;
use crate::commands::displays::{DisplayInfoPayload, TestDisplays};
use crate::commands::hue::health::{
    HueBridgeHealth, HueBridgeVerdict, HueHealthSnapshot, HueStreamHealth,
};
use crate::commands::hue::state_store::{
    acquire_hue_runtime, HueRuntimeOwner, HueRuntimeState, HueRuntimeStateStore,
};
use crate::commands::lighting_mode::outputs::{
    apply_outputs_with, ApplyOutputsRequest, LightingOrigin, SETTINGS_REFRESH_DEBOUNCE,
};
use crate::commands::lighting_mode::snapshot::{BootHueRetryState, LightingPhase};
use crate::commands::lighting_mode::{
    calibration_for_tests, start_led_test_pattern, LightingModeConfig, LightingModeKind,
    LightingRuntimeState, Rig, TEST_PORT,
};
use crate::commands::local_outputs::{LocalOutputRegistry, NotStarted, UsbOutputPlan};
use crate::commands::local_reconnect::LocalReconnect;
use crate::commands::preview::scene::{
    start_preview_scene, stop_preview_scene, StartPreviewScenePayload,
};
use crate::commands::preview::{PreviewSessionState, SceneKind};
use crate::commands::shell_state::{patch_shell_state, ShellStateStore};
use crate::commands::status::CommandStatus;
use crate::commands::wled_discovery::WledDeviceInfo;
use crate::test_wait::{wait_until, Gate, FAR_OFF};

/// `code details` of an answer.
fn said(result: &LightCommandResult) -> String {
    let details = result.status.details.as_deref().unwrap_or_default();
    format!("{} {details}", result.status.code)
        .trim_end()
        .to_string()
}

fn update(rig: &Rig, id: &str, change: Value) -> String {
    said(&block_on(update_light(
        rig.handle(),
        id.to_string(),
        change,
    )))
}

fn blink(rig: &Rig, id: &str) -> String {
    said(&block_on(blink_light(rig.handle(), id.to_string())))
}

fn retry(rig: &Rig, id: &str) -> String {
    let ask =
        |_: &str| -> Result<WledDeviceInfo, CommandStatus> { panic!("nobody asks the network") };
    retry_with(&rig.handle(), id, ask).code
}

fn forget(rig: &Rig, id: &str) -> String {
    said(&block_on(forget_light(rig.handle(), id.to_string())))
}

fn applies(rig: &Rig) -> usize {
    let events = rig.log.events();
    events.iter().filter(|e| e.starts_with("mode:")).count()
}

fn after_the_debounce() {
    std::thread::sleep(SETTINGS_REFRESH_DEBOUNCE * 2);
}

// ---------------------------------------------------------------------------
// A change to the row
// ---------------------------------------------------------------------------

fn changed(state: &Value, id: &str, change: Value) -> Result<Value, Refusal> {
    let mut state: Map<String, Value> = state.as_object().cloned().unwrap();
    update_in(&mut state, id, &change, &[])?;
    Ok(Value::Object(state))
}

fn one_strip() -> Value {
    json!({
        "ledStrips": [
            { "id": "other", "enabled": false, "transport": null, "future": [1] },
            {
                "id": "desk",
                "name": "Desk",
                "enabled": true,
                "transport": { "kind": "serial", "portName": "COM3", "later": true },
                "hardware": { "chipType": "sk6812-rgbw", "colorOrder": "grb", "dimmer": 3 },
                "layout": calibration_for_tests(),
                "tape": { "leds": 200, "laps": 2, "reel": 7 },
                "future": { "kept": true },
            },
        ],
        "roomMap": { "strips": [] },
    })
}

#[test]
fn a_change_touches_what_it_names_and_keeps_what_this_build_does_not_know() {
    let before = one_strip();
    let mut layout = calibration_for_tests();
    layout["startLocalIndex"] = json!(4);
    layout["drawnWith"] = json!("a newer editor");
    let after = changed(
        &before,
        "desk",
        json!({
            "layout": layout,
            "brand": "adalight",
            "hardware": { "colorOrder": null, "serialBaud": 500_000, "whiteTone": "warm" },
            "tape": { "leds": 180, "laps": null, "ledsPerMeter": 60 },
        }),
    );
    let mut expected = before.clone();
    expected["ledStrips"][1]["layout"] = layout;
    expected["ledStrips"][1]["hardware"] = json!({
        "chipType": "sk6812-rgbw",
        "dimmer": 3,
        "firmwareProfile": "adalight",
        "serialBaud": 500_000,
        "whiteTone": "warm",
    });
    expected["ledStrips"][1]["tape"] = json!({ "leds": 180, "ledsPerMeter": 60, "reel": 7 });
    assert_eq!(after, Ok(expected));

    let back = changed(&before, "desk", json!({ "brand": "lumasync" })).unwrap();
    assert_eq!(
        back["ledStrips"][1]["hardware"]["firmwareProfile"],
        "lumasync-v1"
    );
    let cleared = changed(&before, "desk", json!({ "layout": null, "name": null })).unwrap();
    assert!(cleared["ledStrips"][1].get("layout").is_none());
    assert!(cleared["ledStrips"][1].get("name").is_none());
    assert_eq!(changed(&before, "desk", json!({})), Ok(before));
}

#[test]
fn a_name_is_trimmed_and_cut_and_a_blank_one_is_none() {
    let named = |name: &str| {
        let after = changed(&one_strip(), "desk", json!({ "name": name })).unwrap();
        after["ledStrips"][1].get("name").cloned()
    };
    assert_eq!(named("  Shelf "), Some(json!("Shelf")));
    assert_eq!(named("ışık"), Some(json!("ışık")));
    assert_eq!(named(&"ş".repeat(41)), Some(json!("ş".repeat(40))));
    assert_eq!(named("   "), None);
}

#[test]
fn a_field_a_light_cannot_have_is_named_and_nothing_is_changed() {
    let mut state = one_strip();
    state["lastHueBridge"] = json!({ "ip": "192.168.1.40" });
    state["hueAppKey"] = json!("k");
    let mut bad_layout = calibration_for_tests();
    bad_layout["totalLeds"] = json!(3);
    for (id, change, field) in [
        ("desk", json!([]), "change"),
        ("desk", json!({ "name": 3 }), "name"),
        ("desk", json!({ "layout": bad_layout }), "layout"),
        ("desk", json!({ "layout": {} }), "layout"),
        ("desk", json!({ "brand": "wled" }), "brand"),
        ("desk", json!({ "brand": null }), "brand"),
        // A strip without a cable has no framing.
        ("other", json!({ "brand": "adalight" }), "brand"),
        ("desk", json!({ "hardware": null }), "hardware"),
        (
            "desk",
            json!({ "hardware": { "chipType": "apa102" } }),
            "hardware.chipType",
        ),
        (
            "desk",
            json!({ "hardware": { "serialBaud": 9600 } }),
            "hardware.serialBaud",
        ),
        (
            "desk",
            json!({ "hardware": { "firmwareProfile": "adalight" } }),
            "hardware.firmwareProfile",
        ),
        ("desk", json!({ "tape": 180 }), "tape"),
        ("desk", json!({ "tape": { "leds": 0 } }), "tape.leds"),
        (
            "desk",
            json!({ "tape": { "leds": 60, "laps": 3 } }),
            "tape.laps",
        ),
        ("desk", json!({ "tape": { "reel": 7 } }), "tape.reel"),
        ("desk", json!({ "on": false }), "on"),
        ("desk", json!({ "place": "top" }), "place"),
        ("desk", json!({ "afterOff": "restore" }), "afterOff"),
        ("hue", json!({ "name": "Living room" }), "name"),
        ("hue", json!({ "afterOff": "dim" }), "afterOff"),
        (
            "desk",
            json!({ "name": "New", "hardware": { "colorOrder": "xyz" } }),
            "hardware.colorOrder",
        ),
    ] {
        let mut after = state.as_object().cloned().unwrap();
        let refused = update_in(&mut after, id, &change, &[]);
        assert_eq!(
            refused,
            Err(Refusal::Invalid(field.to_string())),
            "{change}"
        );
        assert_eq!(Value::Object(after), state, "{change}");
    }
    assert_eq!(changed(&state, "attic", json!({})), Err(Refusal::NotFound));
    let strips_only = one_strip();
    assert_eq!(
        changed(&strips_only, "hue", json!({ "afterOff": "restore" })),
        Err(Refusal::NotFound)
    );
}

#[test]
fn what_an_off_does_to_hue_is_saved_under_the_key_an_older_build_reads() {
    let state = json!({ "lastHueBridge": { "ip": "192.168.1.40" }, "lastHueAreaId": "a" });
    let restore = changed(&state, "hue", json!({ "afterOff": "restore" })).unwrap();
    assert_eq!(restore["hueOffBehavior"], "restore");
    let default = changed(&restore, "hue", json!({ "afterOff": null })).unwrap();
    assert_eq!(default, state);
}

/// The window's own migration writes the same list from these keys.
#[test]
fn a_change_to_a_file_from_before_the_strips_leaves_its_old_keys() {
    let state = json!({ "lastSuccessfulPort": "COM3", "ledCalibration": calibration_for_tests() });
    let after = changed(&state, "strip-1", json!({ "name": "Desk" })).unwrap();
    assert_eq!(after["ledStrips"][0]["name"], "Desk");
    assert_eq!(after["ledStrips"][0]["transport"]["portName"], "COM3");
    assert_eq!(after["lastSuccessfulPort"], state["lastSuccessfulPort"]);
    assert_eq!(after["ledCalibration"], state["ledCalibration"]);
}

#[test]
fn a_saved_change_reaches_the_running_lights_once_and_only_when_they_read_it() {
    let (rig, _ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    rig.log.clear();

    assert_eq!(
        update(&rig, "desk", json!({ "name": "Desk" })),
        "LIGHT_UPDATED"
    );
    let same = json!({ "layout": calibration_for_tests() });
    assert_eq!(update(&rig, "desk", same), "LIGHT_UPDATED");
    after_the_debounce();
    assert_eq!(applies(&rig), 0, "{:?}", rig.log.events());

    let order = json!({ "hardware": { "colorOrder": "bgr" } });
    assert_eq!(update(&rig, "desk", order.clone()), "LIGHT_UPDATED");
    wait_until("the colour order never reached the strip", || {
        applies(&rig) == 1
    });
    // The strip beside the mode's own is driven too.
    assert_eq!(update(&rig, "shelf", order), "LIGHT_UPDATED");
    wait_until("nor the other's", || applies(&rig) == 2);
    after_the_debounce();
    assert_eq!(applies(&rig), 2, "{:?}", rig.log.events());
}

#[test]
fn an_answer_brings_the_list_as_it_is_by_then() {
    let (rig, _ports) = two_strips();
    let result = block_on(update_light(
        rig.handle(),
        "shelf".to_string(),
        json!({ "name": "Shelf" }),
    ));
    let row = &result.snapshot.lights[1];
    assert_eq!(
        (row.id.as_str(), row.name.as_deref()),
        ("shelf", Some("Shelf"))
    );
    assert_eq!(result.snapshot, snapshot(&rig.handle()));
    assert_eq!(update(&rig, "attic", json!({})), "LIGHT_NOT_FOUND");
    assert_eq!(
        update(&rig, "desk", json!({ "on": true })),
        "LIGHT_INVALID on"
    );
}

#[test]
fn a_change_that_cannot_be_written_is_said_and_neither_forgets_nor_switches() {
    let dir = std::env::temp_dir().join(format!("lumasync-lights-{}", std::process::id()));
    let path = dir.join("shell-state.json");
    let app = tauri::test::mock_app();
    app.manage(ShellStateStore::new(path.clone()));
    app.manage(LocalOutputRegistry::default());
    app.manage(LightingRuntimeState::default());
    app.manage(LightsState::default());
    let rows = json!([strip("desk", TEST_PORT)]);
    app.state::<ShellStateStore>()
        .patch(
            json!({ "ledStrips": rows }).as_object().cloned().unwrap(),
            Vec::new(),
            None,
            |_, _| {},
        )
        .unwrap();
    // No file is renamed over a folder.
    std::fs::remove_file(&path).unwrap();
    std::fs::create_dir(&path).unwrap();

    let handle = app.handle().clone();
    let name = json!({ "name": "Desk" });
    let updated = block_on(update_light(handle.clone(), "desk".to_string(), name));
    let forgotten = block_on(forget_light(handle.clone(), "desk".to_string()));
    let off = ApplyOutputsRequest {
        mode: None,
        targets: None,
        lights: Some([("desk".to_string(), false)].into()),
        origin: LightingOrigin::User,
        scene: None,
    };
    let switched = block_on(apply_outputs_with(&handle, off)).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();

    assert_eq!(updated.status.code, "LIGHT_NOT_SAVED");
    assert_eq!(forgotten.status.code, "LIGHT_NOT_SAVED");
    assert_eq!(switched.status.code, "OUTPUTS_REFUSED");
    let why = switched.status.details.unwrap();
    assert!(why.starts_with("SHELL_STATE_WRITE_FAILED"), "{why}");
    let left = snapshot(&handle).lights;
    assert_eq!((left.len(), left[0].name.as_deref()), (1, None));
    assert!(left[0].on, "it says off, and the next start would light it");
}

// ---------------------------------------------------------------------------
// Blink
// ---------------------------------------------------------------------------

#[test]
fn a_blink_is_three_beats_on_the_named_strip_and_the_mode_comes_back() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);
    let before = ports.taken(SECOND).len();
    let others = ports.taken(TEST_PORT).len();

    assert_eq!(blink(&rig, "shelf"), "LIGHT_BLINKED");

    let mut beats: Vec<bool> = Vec::new();
    for frame in &ports.taken(SECOND)[before..] {
        let white = frame.iter().all(|byte| *byte == 255);
        let black = frame.iter().all(|byte| *byte == 0);
        if (white || black) && beats.last() != Some(&white) {
            beats.push(white);
        }
    }
    while beats.first() == Some(&false) {
        beats.remove(0);
    }
    assert_eq!(beats[..5], [true, false, true, false, true]);
    assert!(
        ports.taken(TEST_PORT)[others..]
            .iter()
            .all(|frame| frame.iter().any(|byte| *byte != 255)),
        "the other strip blinked too"
    );
    assert!(!rig.state().test_pattern_active());
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    wait_until("both are lit again", || {
        ports.lit(TEST_PORT) && ports.lit(SECOND)
    });
}

#[test]
fn a_strip_nobody_has_counted_blinks_and_is_dark_after_it() {
    let mut bare = strip("shelf", SECOND);
    bare["layout"] = Value::Null;
    let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT), bare]));
    assert_eq!(blink(&rig, "shelf"), "LIGHT_BLINKED");
    let frames = ports.taken(SECOND);
    assert_eq!(frames[0], vec![255; 60 * 3]);
    assert!(!ports.lit(SECOND) && ports.taken(TEST_PORT).is_empty());
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

/// Whether its own switch is off or that of all the strips.
#[test]
fn a_strip_that_is_off_does_not_blink() {
    let mut off = strip("shelf", SECOND);
    off["enabled"] = json!(false);
    let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT), off]));
    choose(&rig, LightingModeKind::Solid);
    assert_eq!(blink(&rig, "shelf"), "LIGHT_NOT_REACHED");
    choose(&rig, LightingModeKind::Off);
    rig.seed(json!({ "lastOutputTargets": ["hue"] }));
    assert_eq!(blink(&rig, "desk"), "LIGHT_NOT_REACHED");
    assert!(ports.taken(SECOND).is_empty());
}

#[test]
fn a_blink_that_cannot_be_seen_says_why_and_leaves_the_mode() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);

    assert_eq!(blink(&rig, "attic"), "LIGHT_NOT_FOUND");
    assert_eq!(blink(&rig, "hue"), "LIGHT_UNSUPPORTED");

    ports.dead.lock().unwrap().insert(SECOND.to_string());
    let refused = blink(&rig, "shelf");
    let code = "LIGHT_NOT_REACHED AMBILIGHT_MODE_START_FAILED";
    assert!(refused.starts_with(code), "{refused}");
    assert_eq!(rig.running().kind, LightingModeKind::Ambilight);
    wait_until("the mode came back", || ports.lit(TEST_PORT));

    rig.app
        .state::<LocalOutputRegistry>()
        .serial_disconnected(SECOND);
    rig.log.clear();
    assert_eq!(blink(&rig, "shelf"), "LIGHT_NOT_REACHED");
    assert_eq!(applies(&rig), 0, "the mode was stopped for nothing");

    rig.state().mark_scene_for_tests(SceneKind::ColorFields);
    assert_eq!(blink(&rig, "desk"), "LIGHT_BUSY");
}

fn a_display(id: &str) -> DisplayInfoPayload {
    DisplayInfoPayload {
        id: id.into(),
        label: String::new(),
        built_in: false,
        width: 1920,
        height: 1080,
        x: 0,
        y: 0,
        scale_factor: 1.0,
        is_primary: true,
    }
}

/// Asked in its turn alone it waited for the bridge with the picture, and one that came first said that
/// it blinked when the picture had cut it short.
#[test]
fn a_strip_a_picture_has_or_takes_is_not_said_to_have_blinked() {
    let (rig, _ports) = two_strips();
    let preview = rig.app.state::<PreviewSessionState>();
    preview.open_for_test("tv", "led-twin-overlay-1", "led-control-popup-1");
    let building = block_on(preview.hold_scene_build_for_test());
    let kind = SceneKind::Spiral;
    rig.app.manage(TestDisplays::new(vec![a_display("tv")]));
    let picture = tauri::async_runtime::spawn(start_preview_scene(
        rig.handle(),
        StartPreviewScenePayload { kind },
    ));
    wait_until("it was not pressed", || preview.has_scene());
    let state = rig.state();
    let turn = state.hold_transition_for_tests();
    assert_eq!(blink(&rig, "desk"), "LIGHT_BUSY", "it waits for the turn");
    drop(turn);
    drop(building);
    let played = block_on(picture).unwrap().unwrap();
    assert_eq!(played.status.code, "PREVIEW_SCENE_STARTED");
    block_on(stop_preview_scene(rig.handle())).unwrap();

    let blinking = rig.handle();
    let blink =
        std::thread::spawn(move || said(&block_on(blink_light(blinking, "desk".to_string()))));
    wait_until("it began", || state.test_pattern_active());
    let played = block_on(start_preview_scene(
        rig.handle(),
        StartPreviewScenePayload { kind },
    ));
    assert_eq!(played.unwrap().status.code, "PREVIEW_SCENE_STARTED");
    assert_eq!(blink.join().unwrap(), "LIGHT_BUSY");
    assert!(state.scene_active());
}

/// Its packets go out all the same, and nobody would see them.
#[test]
fn a_wled_device_that_does_not_answer_is_not_blinked() {
    let (rig, _ports) = rig_with(json!([
        strip("desk", TEST_PORT),
        wled_strip("panel", "127.0.0.1"),
    ]));
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.wled_bound(wled_at("127.0.0.1", 59));
    let (ip, generation) = registry.wled_probe_target().unwrap();
    registry.wled_reachability(ip, generation, false);
    choose(&rig, LightingModeKind::Ambilight);
    rig.log.clear();

    assert_eq!(blink(&rig, "panel"), "LIGHT_NOT_REACHED");
    assert_eq!(applies(&rig), 0, "the mode was stopped for nothing");

    registry.wled_reachability(ip, generation, true);
    assert_eq!(blink(&rig, "panel"), "LIGHT_BLINKED");
}

/// The user's word wins over a blink that is still going.
#[test]
fn a_choice_during_a_blink_ends_it_and_stays() {
    let (rig, ports) = two_strips();
    let blinking = rig.handle();
    let blink =
        std::thread::spawn(move || said(&block_on(blink_light(blinking, "desk".to_string()))));
    wait_until("it began", || rig.state().test_pattern_active());
    choose(&rig, LightingModeKind::Solid);
    assert_eq!(blink.join().unwrap(), "LIGHT_BLINKED");
    assert_eq!(rig.running().kind, LightingModeKind::Solid);
    assert!(ports.lit(TEST_PORT) && !rig.state().test_pattern_active());
}

/// It keeps the number of the run it starts over, so its own colours are all that tells it apart.
#[test]
fn a_blink_neither_paints_nor_stops_a_test_that_started_over_it() {
    let (rig, ports) = two_strips();
    let blinking = rig.handle();
    let blink = std::thread::spawn(move || {
        block_on(blink_light(blinking, "desk".to_string()))
            .status
            .code
    });
    wait_until("it began", || rig.state().test_pattern_active());
    let red = json!({
        "pattern": { "kind": "solid", "r": 255, "g": 0, "b": 0 },
        "brightness": 1.0,
        "lights": ["desk"],
    });
    let red = serde_json::from_value(red).unwrap();
    block_on(start_led_test_pattern(rig.handle(), red)).unwrap();
    blink.join().unwrap();
    assert!(rig.state().test_pattern_active());
    assert_eq!(ports.shown(TEST_PORT)[..3], [255, 0, 0]);
}

// ---------------------------------------------------------------------------
// Try again
// ---------------------------------------------------------------------------

/// Ports that open, or not, and answer nothing.
#[derive(Default)]
struct Machine {
    refuses: Mutex<BTreeMap<String, serialport::ErrorKind>>,
    opened: Mutex<Vec<String>>,
    /// Held by a test, no open gets past its settle.
    settle: Mutex<()>,
}

struct Silent;

impl SerialRoundTrip for Silent {
    fn write_all(&mut self, _bytes: &[u8]) -> std::io::Result<()> {
        Ok(())
    }

    fn read_with_timeout(&mut self, _buf: &mut [u8], _timeout: Duration) -> std::io::Result<usize> {
        Ok(0)
    }
}

impl SerialPortIo for Machine {
    fn available_ports(&self) -> serialport::Result<Vec<SerialPortInfo>> {
        let usb = UsbPortInfo {
            vid: 0x1A86,
            pid: 0x7523,
            serial_number: None,
            manufacturer: None,
            product: None,
            location: None,
        };
        Ok([TEST_PORT, SECOND]
            .map(|port| SerialPortInfo {
                port_name: port.to_string(),
                port_type: SerialPortType::UsbPort(usb.clone()),
            })
            .into())
    }

    fn open_and_settle(&self, port: &str) -> serialport::Result<SettledPort> {
        self.opened.lock().unwrap().push(port.to_string());
        drop(self.settle.lock());
        match self.refuses.lock().unwrap().get(port) {
            Some(kind) => Err(serialport::Error::new(*kind, "refused")),
            None => Ok(Box::new(Silent)),
        }
    }

    fn listening(&self) -> Listening {
        Listening::TO_NOBODY
    }
}

fn on_a_machine(rig: &Rig) -> Arc<Machine> {
    let machine = Arc::new(Machine::default());
    let io = Arc::clone(&machine) as Arc<dyn SerialPortIo>;
    rig.app.manage(SerialPortAccess::from_io(io));
    rig.app.manage(LocalReconnect::default());
    machine
}

#[test]
fn a_strip_that_did_not_connect_is_opened_again_and_joins_the_mode() {
    let (rig, ports) = two_strips();
    let machine = on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.serial_disconnected(SECOND);
    choose(&rig, LightingModeKind::Ambilight);
    let refused = serialport::ErrorKind::Io(std::io::ErrorKind::PermissionDenied);
    machine
        .refuses
        .lock()
        .unwrap()
        .insert(SECOND.to_string(), refused);

    assert_eq!(retry(&rig, "shelf"), "LIGHT_RETRYING");
    wait_until("the refusal is told", || {
        says(&rig)[1].starts_with("shelf: blocked")
    });

    machine.refuses.lock().unwrap().clear();
    assert_eq!(retry(&rig, "shelf"), "LIGHT_RETRYING");
    wait_until("it joined", || says(&rig) == ["desk: lit", "shelf: lit"]);
    assert!(ports.lit(SECOND));
    assert_eq!(*machine.opened.lock().unwrap(), [SECOND, SECOND]);
}

#[test]
fn a_strip_the_mode_did_not_get_is_asked_again() {
    let (rig, ports) = two_strips();
    ports.dead.lock().unwrap().insert(SECOND.to_string());
    choose(&rig, LightingModeKind::Ambilight);
    assert!(says(&rig)[1].starts_with("shelf: blocked fault"));

    ports.dead.lock().unwrap().clear();
    assert_eq!(retry(&rig, "shelf"), "LIGHT_RETRYING");
    wait_until("it joined", || says(&rig) == ["desk: lit", "shelf: lit"]);
}

#[test]
fn a_strip_that_failed_before_an_off_is_ready_after_a_press() {
    let (rig, _ports) = two_strips();
    let failed = NotStarted {
        output: UsbOutputPlan::Serial(TEST_PORT.to_string()),
        code: "LED_OUTPUT_WRITE_FAILED".to_string(),
    };
    rig.app
        .state::<LocalOutputRegistry>()
        .turn_ended(vec![failed]);
    assert!(says(&rig)[0].starts_with("desk: blocked fault"));
    assert_eq!(retry(&rig, "desk"), "LIGHT_RETRYING");
    assert_eq!(says(&rig)[0], "desk: ready");
    assert_eq!(rig.running().kind, LightingModeKind::Off);
}

#[test]
fn there_is_nothing_to_try_on_a_light_that_is_off_or_has_no_device() {
    let mut off = strip("desk", TEST_PORT);
    off["enabled"] = json!(false);
    let mut bare = strip("wall", "");
    bare["transport"] = Value::Null;
    let (rig, _ports) = rig_with(json!([off, strip("shelf", SECOND), bare]));
    let machine = on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.serial_disconnected(TEST_PORT);
    // Paired, and not among the outputs.
    for id in ["desk", "wall", "hue"] {
        assert_eq!(retry(&rig, id), "LIGHT_SWITCHED_OFF", "{id}");
    }
    let stranger = block_on(retry_light(rig.handle(), "attic".to_string()));
    assert_eq!(said(&stranger), "LIGHT_NOT_FOUND");
    rig.wait_for_rest();
    assert!(machine.opened.lock().unwrap().is_empty());
}

fn wled_strip(id: &str, ip: &str) -> Value {
    let mut strip = strip(id, "");
    let sink = json!({ "ip": ip, "port": 4048, "ledCount": 59, "protocol": "ddp" });
    strip["transport"] = json!({ "kind": "wled", "sink": sink });
    strip
}

type Answers = Arc<Mutex<Vec<bool>>>;

/// Asks a device that answers as `answers` has it, the last of them first.
fn asks(answers: &Answers) -> impl Fn(&str) -> Result<WledDeviceInfo, CommandStatus> + Send {
    let answers = Arc::clone(answers);
    move |ip: &str| {
        if !answers.lock().unwrap().pop().expect("asked too often") {
            let refused = "WLED_BRIDGE_UNREACHABLE";
            return Err(CommandStatus::new(refused, "nobody there", None));
        }
        Ok(WledDeviceInfo {
            ip: ip.to_string(),
            mac: None,
            led_count: 59,
            name: Some("Panel".to_string()),
        })
    }
}

fn retry_wled_strip(rig: &Rig, id: &str, answers: &Answers) -> String {
    retry_with(&rig.handle(), id, asks(answers)).code
}

#[test]
fn a_wled_device_is_asked_once_a_press() {
    let (rig, _ports) = rig_with(json!([
        wled_strip("panel", "192.168.1.60"),
        wled_strip("other", "192.168.1.61"),
    ]));
    on_a_machine(&rig);
    let answers: Answers = Arc::new(Mutex::new(vec![true, false]));
    assert_eq!(
        retry_wled_strip(&rig, "other", &answers),
        "LIGHT_SWITCHED_OFF"
    );
    assert_eq!(retry_wled_strip(&rig, "panel", &answers), "LIGHT_RETRYING");
    wait_until("it is given up", || {
        says(&rig)[0] == "panel: blocked noAnswer WLED_BRIDGE_UNREACHABLE"
    });
    assert_eq!(retry_wled_strip(&rig, "panel", &answers), "LIGHT_RETRYING");
    wait_until("it is bound", || {
        says(&rig) == ["panel: ready", "other: off"]
    });

    // Silent under the binding: an answer ends that ahead of the next look at it.
    let registry = rig.app.state::<LocalOutputRegistry>();
    let (ip, generation) = registry.wled_probe_target().unwrap();
    registry.wled_reachability(ip, generation, false);
    assert_eq!(says(&rig)[0], "panel: silent");
    answers.lock().unwrap().push(true);
    assert_eq!(retry_wled_strip(&rig, "panel", &answers), "LIGHT_RETRYING");
    wait_until("it answers again", || says(&rig)[0] == "panel: ready");
}

/// The first of the two was the only one a press could ask for, on or not.
#[test]
fn the_wled_device_that_is_on_is_asked_after_one_that_is_off() {
    let mut off = wled_strip("other", "192.168.1.61");
    off["enabled"] = json!(false);
    let (rig, _ports) = rig_with(json!([off, wled_strip("panel", "192.168.1.60")]));
    on_a_machine(&rig);
    let answers: Answers = Arc::new(Mutex::new(vec![true]));
    assert_eq!(
        retry_wled_strip(&rig, "other", &answers),
        "LIGHT_SWITCHED_OFF"
    );
    assert_eq!(retry_wled_strip(&rig, "panel", &answers), "LIGHT_RETRYING");
    wait_until("it is bound", || {
        says(&rig) == ["other: off", "panel: ready"]
    });
}

#[test]
fn hue_left_out_of_the_mode_is_started_again() {
    let (rig, _ports) = two_strips();
    rig.seed(json!({ "lastOutputTargets": ["usb", "hue"] }));
    rig.hue.script_starts(&["TRANSIENT_RETRY_EXHAUSTED"]);
    choose(&rig, LightingModeKind::Ambilight);
    assert!(!rig.hue.streaming());

    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    wait_until("the stream came up", || rig.hue.streaming());
    let state = |rig: &Rig| json!(snapshot(&rig.handle()).lights[2].state);
    wait_until("the row says so", || state(&rig) == "lit");

    // Reconnect on the Hue page: the user knows better than the stream does.
    let started = rig.hue.starts_entered();
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    wait_until("a stream that is up starts afresh", || {
        rig.hue.starts_entered() == started + 1
    });
    wait_until("and lights again", || state(&rig) == "lit");

    choose(&rig, LightingModeKind::Off);
    let started = rig.hue.starts_entered();
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    rig.wait_for_rest();
    assert_eq!(rig.hue.starts_entered(), started, "no mode asked for it");
}

/// `state reason` of the Hue row.
fn hue_says(rig: &Rig) -> String {
    let snapshot = snapshot(&rig.handle());
    let row = json!(snapshot.lights.last().unwrap());
    let why = row["reason"].as_str().unwrap_or_default();
    format!("{} {why}", row["state"].as_str().unwrap())
        .trim_end()
        .to_string()
}

/// Hue alone, chosen while another app has the area.
fn hue_that_another_app_has() -> Rig {
    let (rig, _ports) = rig_with(json!([]));
    rig.seed(json!({ "lastOutputTargets": ["hue"] }));
    in_use_once(&rig);
    choose_hue(&rig);
    assert_eq!(hue_says(&rig), "taken otherApp");
    rig
}

fn in_use_once(rig: &Rig) {
    rig.hue.script_start_with_details(
        "CONFIG_NOT_READY_GATE_BLOCKED",
        "not ready; readiness: HUE_STREAM_NOT_READY, HUE_STREAM_NOT_READY_ACTIVE_STREAMER",
    );
}

fn choose_hue(rig: &Rig) {
    let request = ApplyOutputsRequest {
        mode: Some(LightingModeConfig {
            kind: LightingModeKind::Ambilight,
            ..LightingModeConfig::default()
        }),
        targets: Some(vec!["hue".to_string()]),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), request)).unwrap();
}

/// A write of the main window's, as the Hue page sends it.
fn window_saves(rig: &Rig, keys: Value) {
    let request = serde_json::from_value(json!({ "set": keys, "writerId": "main" })).unwrap();
    block_on(patch_shell_state(rig.handle(), request)).unwrap();
}

#[test]
fn what_kept_hue_out_is_forgotten_by_a_press_and_told_again_by_the_next_start() {
    let rig = hue_that_another_app_has();
    assert_eq!(rig.running().kind, LightingModeKind::Off);

    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    assert_eq!(hue_says(&rig), "ready");

    in_use_once(&rig);
    choose_hue(&rig);
    assert_eq!(hue_says(&rig), "taken otherApp");
}

/// Every worker of the runtime is held until this is opened, so nothing goes on that a press left for later.
fn hold_what_is_left_for_later() -> Gate {
    let gate = Gate::default();
    let workers = std::thread::available_parallelism().map_or(1, usize::from);
    for _ in 0..workers {
        let held = gate.clone();
        tauri::async_runtime::spawn(async move { held.pass() });
    }
    wait_until("a worker is free", || gate.came() == workers);
    gate
}

/// The try used to take its place among the presses only once a worker came to it: a choice made meanwhile was
/// then the older one, and got back the Hue it had just left out.
#[test]
fn a_choice_after_a_try_at_hue_is_the_newer_one() {
    let (rig, _ports) = rig_with(json!([strip("desk", TEST_PORT)]));
    rig.seed(json!({ "lastOutputTargets": ["usb", "hue"] }));
    choose(&rig, LightingModeKind::Ambilight);
    assert!(rig.hue.streaming());

    let gate = hold_what_is_left_for_later();
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    let without_hue = ApplyOutputsRequest {
        mode: None,
        targets: Some(vec!["usb".to_string()]),
        lights: None,
        origin: LightingOrigin::User,
        scene: None,
    };
    block_on(apply_outputs_with(&rig.handle(), without_hue)).unwrap();
    gate.open();
    rig.wait_for_rest();

    assert_eq!(rig.running().targets, Some(vec!["usb".to_string()]));
    assert!(!rig.hue.streaming());
    assert_eq!(rig.saved("lastOutputTargets"), Some(json!(["usb"])));
}

/// Pairing again writes the same bridge and the same place of the key.
#[test]
fn what_kept_hue_out_is_forgotten_by_a_pairing_and_by_a_choice_of_the_area() {
    for keys in [
        json!({ "lastHueBridge": { "ip": "192.168.1.50", "id": "abc" }, "hueAppKey": "app-key" }),
        json!({ "lastHueAreaId": "area-2" }),
    ] {
        let rig = hue_that_another_app_has();
        window_saves(&rig, json!({ "hueOffBehavior": "restore" }));
        assert_eq!(hue_says(&rig), "taken otherApp");
        window_saves(&rig, keys);
        assert_eq!(hue_says(&rig), "ready");
    }
}

fn hue_health(probing: bool, verdict: HueBridgeVerdict, streams: bool) -> HueHealthSnapshot {
    HueHealthSnapshot {
        revision: 1,
        configured: true,
        bridge: HueBridgeHealth {
            verdict: Some(verdict),
            probing,
            gave_up: false,
        },
        area: None,
        stream: HueStreamHealth {
            active: streams,
            status: HueRuntimeOwner::default().last_status,
        },
    }
}

/// The verdict that was there when the start was refused can be older than the refusal.
#[test]
fn a_refused_key_is_good_again_once_the_bridge_is_asked_and_takes_it() {
    let (rig, _ports) = rig_with(json!([]));
    rig.hue.script_starts(&["AUTH_INVALID_CREDENTIALS"]);
    choose_hue(&rig);
    let bridge = |probing: bool, verdict: HueBridgeVerdict| {
        note_hue_health(&rig.handle(), &hue_health(probing, verdict, false));
        hue_says(&rig)
    };
    let refused = "blocked needsPairing";
    assert_eq!(bridge(false, HueBridgeVerdict::Reachable), refused);
    assert_eq!(bridge(true, HueBridgeVerdict::Reachable), refused);
    assert_eq!(bridge(false, HueBridgeVerdict::CredentialRejected), refused);
    assert_eq!(bridge(true, HueBridgeVerdict::CredentialRejected), refused);
    assert_eq!(bridge(false, HueBridgeVerdict::Reachable), "ready");

    // What another app has is not given back by an answer.
    in_use_once(&rig);
    choose_hue(&rig);
    bridge(true, HueBridgeVerdict::Reachable);
    assert_eq!(bridge(false, HueBridgeVerdict::Reachable), "taken otherApp");
}

#[test]
fn an_area_chosen_after_a_start_without_one_is_no_fault() {
    let (rig, _ports) = rig_with(json!([]));
    rig.seed(json!({ "lastHueAreaId": null }));
    choose_hue(&rig);
    assert_eq!(hue_says(&rig), "blocked noLights");
    window_saves(&rig, json!({ "lastHueAreaId": "area-1" }));
    assert_eq!(hue_says(&rig), "ready");
}

#[test]
fn a_press_ends_what_the_launch_and_an_ended_stream_left_against_hue() {
    let (rig, _ports) = rig_with(json!([]));
    rig.seed(json!({ "lastOutputTargets": ["hue"] }));
    let gave_up = |state: Option<BootHueRetryState>| {
        rig.state()
            .snapshot
            .publish(&rig.handle(), |snapshot| snapshot.boot_hue_retry = state);
    };
    gave_up(Some(BootHueRetryState::GaveUp));
    assert_eq!(hue_says(&rig), "blocked held");
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    assert_eq!(hue_says(&rig), "ready");

    gave_up(Some(BootHueRetryState::Waiting));
    assert_eq!(hue_says(&rig), "opening held");
    gave_up(Some(BootHueRetryState::GaveUp));
    assert_eq!(hue_says(&rig), "blocked held", "it is news again");
    gave_up(None);

    {
        let store = rig.app.state::<HueRuntimeStateStore>();
        let mut owner = acquire_hue_runtime(&store.runtime);
        owner.state = HueRuntimeState::Failed;
        owner.last_status.code = "HUE_AREA_TAKEN_OVER".to_string();
    }
    assert_eq!(hue_says(&rig), "taken otherApp");
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    assert_eq!(hue_says(&rig), "ready");

    // A stream that came up since, with no mode, and was taken over too.
    note_hue_health(
        &rig.handle(),
        &hue_health(false, HueBridgeVerdict::Reachable, true),
    );
    assert_eq!(hue_says(&rig), "taken otherApp");
}

fn streams(rig: &Rig, active: bool) -> String {
    note_hue_health(
        &rig.handle(),
        &hue_health(false, HueBridgeVerdict::Reachable, active),
    );
    hue_says(rig)
}

/// A test opened its stream and ended: whatever kept the area busy is over, and no new outcome says so.
#[test]
fn a_stream_that_came_up_ends_what_kept_hue_out_before_it() {
    let rig = hue_that_another_app_has();
    assert_eq!(streams(&rig, false), "taken otherApp", "nothing streamed");
    streams(&rig, true);
    assert_eq!(streams(&rig, false), "ready");

    in_use_once(&rig);
    choose_hue(&rig);
    assert_eq!(hue_says(&rig), "taken otherApp", "the next start is news");
}

#[test]
fn a_stream_that_came_up_ends_the_wait_the_launch_gave_up() {
    let (rig, _ports) = rig_with(json!([]));
    rig.seed(json!({ "lastOutputTargets": ["hue"] }));
    rig.state().snapshot.publish(&rig.handle(), |snapshot| {
        snapshot.boot_hue_retry = Some(BootHueRetryState::GaveUp);
    });
    assert_eq!(hue_says(&rig), "blocked held");
    streams(&rig, true);
    assert_eq!(streams(&rig, false), "ready");
}

/// It began the wait again from the start, about twice as long.
#[test]
fn a_press_during_a_start_of_hue_does_not_start_it_over() {
    let (rig, _ports) = two_strips();
    rig.seed(json!({ "lastOutputTargets": ["usb", "hue"] }));
    rig.hue.script_starts(&["TRANSIENT_RETRY_EXHAUSTED"]);
    choose(&rig, LightingModeKind::Ambilight);
    let owner_is = |state: HueRuntimeState| {
        let store = rig.app.state::<HueRuntimeStateStore>();
        acquire_hue_runtime(&store.runtime).state = state;
    };
    let phase_is = |phase: LightingPhase| {
        let snapshot = &rig.state().snapshot;
        snapshot.publish(&rig.handle(), |snapshot| snapshot.phase = phase);
    };
    let starts = || {
        rig.wait_for_rest();
        rig.hue.starts_entered()
    };
    let before = starts();
    owner_is(HueRuntimeState::Starting);
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    assert_eq!(starts(), before, "the runtime was starting it");
    owner_is(HueRuntimeState::Idle);
    phase_is(LightingPhase::StartingHue);
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    assert_eq!(starts(), before, "a turn was starting it");

    phase_is(LightingPhase::Idle);
    assert_eq!(retry(&rig, "hue"), "LIGHT_RETRYING");
    wait_until("a press with nothing under way starts it", || {
        rig.hue.starts_entered() == before + 1
    });
}

// ---------------------------------------------------------------------------
// Forget
// ---------------------------------------------------------------------------

#[test]
fn a_forgotten_strip_is_let_go_of_and_the_other_goes_on() {
    let (rig, ports) = two_strips();
    choose(&rig, LightingModeKind::Ambilight);

    assert_eq!(forget(&rig, "desk"), "LIGHT_FORGOTTEN");

    assert_eq!(
        rig.saved("ledStrips").unwrap(),
        json!([strip("shelf", SECOND)])
    );
    let registry = rig.app.state::<LocalOutputRegistry>();
    assert_eq!(registry.connected_serial_ports(), [SECOND]);
    wait_until("the other carries the mode", || {
        says(&rig) == ["shelf: lit"]
    });
    assert!(!ports.lit(TEST_PORT), "it kept its last frame");
    assert!(!rig.state().holds_port(TEST_PORT));

    assert_eq!(forget(&rig, "shelf"), "LIGHT_FORGOTTEN");
    assert_eq!(rig.saved("ledStrips").unwrap(), json!([]));
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert_eq!(forget(&rig, "shelf"), "LIGHT_NOT_FOUND");
}

#[test]
fn a_strip_forgotten_while_it_is_being_opened_does_not_come_back() {
    let (rig, ports) = two_strips();
    let machine = on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.serial_disconnected(SECOND);
    choose(&rig, LightingModeKind::Ambilight);

    let settling = machine.settle.lock().unwrap();
    assert_eq!(retry(&rig, "shelf"), "LIGHT_RETRYING");
    wait_until("the open began", || {
        !machine.opened.lock().unwrap().is_empty()
    });
    assert_eq!(forget(&rig, "shelf"), "LIGHT_FORGOTTEN");
    drop(settling);
    wait_until("the open ended", || registry.facts().connecting.is_empty());
    rig.wait_for_rest();

    assert_eq!(registry.connected_serial_ports(), [TEST_PORT]);
    assert!(ports.taken(SECOND).is_empty(), "a forgotten strip was lit");
    assert_eq!(says(&rig), ["desk: lit"]);
}

/// The forget looked for something to let go of just before the port was recorded as connected.
#[test]
fn a_strip_forgotten_as_its_port_is_recorded_does_not_come_back() {
    let (rig, ports) = two_strips();
    on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.serial_disconnected(SECOND);
    choose(&rig, LightingModeKind::Ambilight);
    let handle = rig.handle();
    let recorded = crate::events::DEVICE_LOCAL_OUTPUTS_CHANGED_EVENT;
    rig.app.listen_any(recorded, move |_| {
        let left = json!({ "ledStrips": [strip("desk", TEST_PORT)] });
        let store = handle.state::<ShellStateStore>();
        let left = left.as_object().cloned().unwrap();
        store.patch(left, Vec::new(), None, |_, _| {}).unwrap();
    });

    assert_eq!(retry(&rig, "shelf"), "LIGHT_RETRYING");
    wait_until("it was recorded", || says(&rig).len() == 1);
    wait_until("it was not let go of", || {
        registry.connected_serial_ports() == [TEST_PORT]
    });
    rig.wait_for_rest();
    assert!(ports.taken(SECOND).is_empty(), "a forgotten strip was lit");
}

/// It used to switch the next one on, for a setting that names no strip.
#[test]
fn a_forgotten_strip_leaves_the_others_off_and_the_strips_out_of_the_outputs() {
    let mut off = strip("shelf", SECOND);
    off["enabled"] = json!(false);
    let (rig, ports) = rig_with(json!([strip("desk", TEST_PORT), off.clone()]));
    let machine = on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.forget_serial_for_tests(SECOND);
    choose(&rig, LightingModeKind::Ambilight);

    assert_eq!(forget(&rig, "desk"), "LIGHT_FORGOTTEN");
    rig.wait_for_rest();
    assert_eq!(rig.saved("ledStrips").unwrap(), json!([off]));
    assert_eq!(rig.saved("lastOutputTargets").unwrap(), json!([]));
    assert_eq!(says(&rig), ["shelf: off"]);
    assert_eq!(rig.running().kind, LightingModeKind::Off);
    assert!(!ports.lit(TEST_PORT) && !ports.lit(SECOND));
    assert!(machine.opened.lock().unwrap().is_empty());
    // And a mode has nothing to run on, rather than a strip that is only not there.
    assert_eq!(choose(&rig, LightingModeKind::Solid), "OUTPUTS_NO_LIGHTS");
    assert!(rig.state().snapshot.read().selected_targets.is_empty());
}

#[test]
fn a_port_two_lights_share_is_kept_for_the_other() {
    let (rig, _ports) = rig_with(json!([strip("desk", TEST_PORT), strip("twin", TEST_PORT)]));
    assert_eq!(forget(&rig, "twin"), "LIGHT_FORGOTTEN");
    let registry = rig.app.state::<LocalOutputRegistry>();
    assert!(registry
        .connected_serial_ports()
        .contains(&TEST_PORT.to_string()));
}

#[test]
fn a_forgotten_wled_device_is_unbound_and_a_launch_that_asks_for_it_is_called_off() {
    let (rig, _ports) = rig_with(json!([wled_strip("panel", "192.168.1.60")]));
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.wled_bound(wled_at("192.168.1.60", 59));
    assert_eq!(forget(&rig, "panel"), "LIGHT_FORGOTTEN");
    assert!(registry.wled_config().is_none());

    rig.seed(json!({ "ledStrips": [wled_strip("panel", "192.168.1.60")] }));
    registry.wled_restore_started("192.168.1.60");
    assert_eq!(forget(&rig, "panel"), "LIGHT_FORGOTTEN");
    assert!(!registry.wled_restore_wanted("192.168.1.60"));
}

/// The launch asked for the first one and that is over: nobody is opening the other.
#[test]
fn a_wled_device_left_behind_by_a_forget_waits_for_a_press() {
    let (rig, _ports) = rig_with(json!([
        wled_strip("panel", "192.168.1.60"),
        wled_strip("other", "192.168.1.61"),
    ]));
    on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    assert_eq!(says(&rig)[0], "panel: opening", "the launch asks yet");
    registry.wled_bound(wled_at("192.168.1.60", 59));
    assert_eq!(forget(&rig, "panel"), "LIGHT_FORGOTTEN");
    assert_eq!(says(&rig), ["other: off"]);

    let answers: Answers = Arc::new(Mutex::new(vec![true]));
    assert_eq!(retry_wled_strip(&rig, "other", &answers), "LIGHT_RETRYING");
    wait_until("it is bound", || says(&rig) == ["other: ready"]);
}

#[test]
fn a_wled_device_left_behind_by_one_the_launch_gave_up_waits_for_a_press() {
    let (rig, _ports) = rig_with(json!([
        wled_strip("panel", "192.168.1.60"),
        wled_strip("other", "192.168.1.61"),
    ]));
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.wled_restore_started("192.168.1.60");
    let refused = CommandStatus::new("WLED_BRIDGE_UNREACHABLE", "nobody there", None);
    registry.wled_restore_failed("192.168.1.60", refused);
    assert_eq!(forget(&rig, "panel"), "LIGHT_FORGOTTEN");
    assert_eq!(says(&rig), ["other: off"]);
}

#[test]
fn hue_is_forgotten_on_its_own_page() {
    let (rig, _ports) = two_strips();
    assert_eq!(forget(&rig, "hue"), "LIGHT_UNSUPPORTED");
    rig.seed(json!({ "lastHueBridge": null }));
    assert_eq!(forget(&rig, "hue"), "LIGHT_NOT_FOUND");
}

/// It answers long before a mode change that holds the lights is over.
#[test]
fn a_change_does_not_wait_for_the_lights() {
    let (rig, _ports) = two_strips();
    let state = rig.state();
    let _turn = state.hold_transition_for_tests();
    let _runtime = state.hold_runtime_for_tests();
    // On a thread of its own: one that waited for the lights would hold this one for good.
    let (send, answered) = std::sync::mpsc::channel();
    let handle = rig.handle();
    std::thread::spawn(move || {
        let change = json!({ "name": "Desk" });
        send.send(said(&block_on(update_light(handle, "desk".into(), change))))
    });
    let answer = answered.recv_timeout(FAR_OFF / 2);
    assert_eq!(answer.as_deref(), Ok("LIGHT_UPDATED"));
}

/// What a strip says when its port went under a press.
#[test]
fn a_port_that_is_gone_reads_unplugged_after_a_try() {
    let (rig, _ports) = two_strips();
    on_a_machine(&rig);
    let registry = rig.app.state::<LocalOutputRegistry>();
    registry.serial_disconnected(SECOND);
    registry.serial_failed(Some(SECOND), answer(SECOND, false, "PORT_NOT_FOUND"));
    registry.ports_listed(&[listed(TEST_PORT, true, None)]);
    registry.ports_listed(&[listed(TEST_PORT, true, None)]);
    assert_eq!(says(&rig)[1], "shelf: unplugged PORT_NOT_FOUND");
}
